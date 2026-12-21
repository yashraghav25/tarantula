/**
 * The Builder: Tirion writes or repairs one target's extractor on a crew branch, and the Builder carries
 * it to main only through a pull request that passes SonarQube Cloud and the tests and touches nothing
 * outside src/extractors/ and test/. Every side effect is a journaled step (src/shift/steps.ts), so a
 * restart never makes a second Tirion call, push, PR or merge for the same build.
 *
 * buildExtractor never throws: every way it can end is a logged BuildOutcome.
 */
import type { JsonValue } from "@future-agi/omega-core";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { CrewModels } from "../crew/models.ts";
import { tail, type Exec } from "../crew/exec.ts";
import type { FetchedPage } from "../extractors/contract.ts";
import { callOutcome } from "../gatekeeper/verdict.ts";
import type { Breakage } from "../keeper/keeper.ts";
import type { RunLog } from "../runlog.ts";
import type { StepRunner } from "../shift/steps.ts";
import type { Target } from "../targets.ts";
import { handToHuman, mergePr, openPr, outsideScope, prFiles, waitForChecks, type GitHub } from "./github.ts";
import { buildPrompt } from "./prompt.ts";
import type { TirionBuilds } from "./tirion-build.ts";
import { commitAll, crewBranch, fastForwardMain, prepareWorktree, pushBranch, removeWorktree, writeFiles } from "./worktree.ts";

export const EXTRACTOR_SCOPE = ["src/extractors/", "test/"] as const;

export interface BuilderDeps {
  repoDir: string;
  stateDir: string;
  exec: Exec;
  github: GitHub;
  tirion: TirionBuilds;
  models: CrewModels;
  steps: StepRunner;
  log: RunLog;
  now: () => Date;
  /** How the worktree's tests are run; `node node_modules/vitest/vitest.mjs run` by default. */
  testCommand?: { command: string; args: readonly string[] };
}

export interface BuildRequest {
  target: Target;
  kind: "new" | "repair";
  pages: readonly FetchedPage[];
  evidence: Breakage | null;
}

export type BuildStatus = "merged" | "needs_human" | "failed" | "budget_reached";

export interface BuildOutcome {
  status: BuildStatus;
  reason: string;
  branch: string | null;
  pr: number | null;
  [key: string]: string | number | boolean | null;
}

type Plan = { branch: string; sessionId: string };
type TirionStep = { kind: "budget_reached" } | { kind: "ran"; exitCode: number; sessionId: string; classification: string | null; error: string | null; route: string };

class BuildStop extends Error {
  readonly outcome: BuildOutcome;
  constructor(outcome: BuildOutcome) {
    super(outcome.reason);
    this.outcome = outcome;
  }
}

const stop = (status: BuildStatus, reason: string, plan: Plan | null, pr: number | null = null): never => {
  throw new BuildStop({ status, reason, branch: plan?.branch ?? null, pr });
};

class Build {
  private readonly deps: BuilderDeps;
  private readonly request: BuildRequest;
  private readonly prefix: string;

  constructor(deps: BuilderDeps, request: BuildRequest) {
    this.deps = deps;
    this.request = request;
    this.prefix = `build:${request.target.id}:${request.kind}`;
  }

  private step<T extends JsonValue>(name: string, work: () => Promise<T>): Promise<T> {
    return this.deps.steps(`${this.prefix}:${name}`, work);
  }

  private async note(step: string, outcome: string, detail: Record<string, string | number | boolean | null>, cost = 0): Promise<void> {
    await this.deps.log({ agent: "builder", step, target: this.request.target.id, outcome, detail: { kind: this.request.kind, ...detail }, cost_usd: cost });
  }

  async run(): Promise<BuildOutcome> {
    const plan = await this.step<Plan>("plan", async () => ({ branch: crewBranch(this.request.target.id, this.deps.now()), sessionId: randomUUID() }));
    const worktree = await this.step<string>("worktree", () => this.prepare(plan));
    await this.tirion(plan, worktree);
    await this.test(plan, worktree);
    const pr = await this.publish(plan, worktree);
    return this.land(plan, worktree, pr);
  }

  private async prepare(plan: Plan): Promise<string> {
    const { target, pages, evidence, kind } = this.request;
    const worktree = await prepareWorktree({ exec: this.deps.exec, repoDir: this.deps.repoDir }, this.deps.stateDir, plan.branch);
    const fixtureFiles = pages.map((_, i) => `test/fixtures/${target.id}/page-${i + 1}.json`);
    const files: Record<string, string> = { [`test/fixtures/${target.id}/urls.json`]: `${JSON.stringify(pages.map((p) => p.url))}\n` };
    pages.forEach((page, i) => {
      files[fixtureFiles[i] ?? ""] = page.body;
    });
    files[".crew/prompt.md"] = buildPrompt({ target, kind, fixtureFiles, pages, evidence });
    await writeFiles(worktree, files);
    await this.note("worktree", "ready", { branch: plan.branch, worktree, fixture_pages: pages.length });
    return worktree;
  }

  private async tirion(plan: Plan, worktree: string): Promise<void> {
    const result = await this.step<TirionStep>("tirion", async () => {
      const marker = join(worktree, ".crew", "tirion-started");
      const continuing = existsSync(marker);
      await writeFiles(worktree, { ".crew/tirion-started": plan.sessionId });
      const guarded = await this.deps.models.call("build", this.request.target.id, async (route) => {
        const call = { worktree, promptFile: join(worktree, ".crew", "prompt.md"), sessionId: plan.sessionId, continuing, routeArgs: route.args, task: `${this.request.kind} extractor for ${this.request.target.id}` };
        const ran = await this.deps.tirion.run(call);
        return { value: ran, outcome: callOutcome(ran.exitCode, ran.result) };
      });
      if (guarded.kind === "budget_reached") return { kind: "budget_reached" };
      const { exitCode, result, sessionArgs } = guarded.value;
      const outcome = callOutcome(exitCode, result);
      const detail = { session_id: result?.session_id ?? plan.sessionId, exit_code: exitCode, exit_classification: result?.exit_classification ?? null, session_args: sessionArgs.join(" "), route: guarded.route };
      await this.note("tirion", exitCode === 0 ? "finished" : "failed", detail, outcome.cost);
      return { kind: "ran", exitCode, sessionId: plan.sessionId, classification: result?.exit_classification ?? null, error: result?.error ?? null, route: guarded.route };
    });
    if (result.kind === "budget_reached") stop("budget_reached", "the shift's model budget is spent", plan);
    else if (result.exitCode !== 0) stop("failed", `Tirion exited ${result.exitCode} (${result.classification ?? "unknown"}): ${result.error ?? "no error text"}`, plan);
  }

  private async test(plan: Plan, worktree: string): Promise<void> {
    const { target } = this.request;
    const tested = await this.step<{ passed: boolean; output: string }>("test", async () => {
      if (!existsSync(join(worktree, "src", "extractors", `${target.id}.ts`))) return { passed: false, output: `Tirion did not write src/extractors/${target.id}.ts` };
      const command = this.deps.testCommand ?? { command: process.execPath, args: ["node_modules/vitest/vitest.mjs", "run"] };
      const run = await this.deps.exec({ command: command.command, args: command.args, cwd: worktree, timeoutMs: 900_000 });
      const output = tail(`${run.stdout}\n${run.stderr}`, 40);
      await this.note("test", run.code === 0 ? "passed" : "failed", { branch: plan.branch, exit_code: run.code, output });
      return { passed: run.code === 0, output };
    });
    if (!tested.passed) stop("failed", `the tests failed in the worktree: ${tail(tested.output, 6)}`, plan);
  }

  private async publish(plan: Plan, worktree: string): Promise<number> {
    const git = { exec: this.deps.exec, repoDir: this.deps.repoDir };
    const { target, kind } = this.request;
    const sha = await this.step<string | null>("commit", () => commitAll(git, worktree, `${kind === "new" ? "Add" : "Repair"} ${target.id} extractor (night crew)`));
    if (sha === null) stop("failed", "Tirion changed nothing", plan);
    await this.step<boolean>("push", async () => {
      await pushBranch(git, worktree, plan.branch);
      return true;
    });
    const pr = await this.step<{ number: number; url: string }>("pr", async () => {
      const body = `${kind === "new" ? "New" : "Repaired"} extractor for \`${target.id}\`, written by Tirion for the night crew.\n\n${this.request.evidence === null ? "" : `Breakage: ${this.request.evidence.kind}: ${this.request.evidence.message}\n`}`;
      const opened = await openPr(this.deps.github, plan.branch, `${kind === "new" ? "Add" : "Repair"} ${target.id} extractor`, body);
      await this.note("pr", "opened", { branch: plan.branch, pr: opened.number, url: opened.url });
      return { number: opened.number, url: opened.url };
    });
    return pr.number;
  }

  private async land(plan: Plan, worktree: string, pr: number): Promise<BuildOutcome> {
    const checks = await this.step<{ kind: string; reason: string }>("checks", async () => {
      const verdict = await waitForChecks(this.deps.github, pr);
      const reason = verdict.kind === "passed" ? "all required checks passed" : verdict.reason;
      await this.note("checks", verdict.kind, { pr, reason });
      return { kind: verdict.kind, reason };
    });
    const outside = await this.step<string[]>("scope", async () => outsideScope(await prFiles(this.deps.github, pr), EXTRACTOR_SCOPE));
    if (checks.kind !== "passed" || outside.length > 0) {
      const reason = checks.kind === "passed" ? `it changes files outside src/extractors/ and test/: ${outside.join(", ")}` : checks.reason;
      await this.step<boolean>("needs-human", async () => {
        await handToHuman(this.deps.github, pr, reason);
        return true;
      });
      return { status: "needs_human", reason, branch: plan.branch, pr };
    }
    await this.step<boolean>("merge", async () => {
      await mergePr(this.deps.github, pr);
      return true;
    });
    const main = await this.step<{ ok: boolean; detail: string }>("main", () => fastForwardMain({ exec: this.deps.exec, repoDir: this.deps.repoDir }));
    await removeWorktree({ exec: this.deps.exec, repoDir: this.deps.repoDir }, worktree);
    const reason = main.ok ? "merged; local main is up to date" : `merged, but local main could not fast-forward: ${main.detail}`;
    return { status: "merged", reason, branch: plan.branch, pr, main_updated: main.ok };
  }
}

/** Writes or repairs one extractor and carries it as far as it may go tonight. Never throws. */
export async function buildExtractor(deps: BuilderDeps, request: BuildRequest): Promise<BuildOutcome> {
  let outcome: BuildOutcome;
  try {
    outcome = await new Build(deps, request).run();
  } catch (error) {
    outcome = error instanceof BuildStop ? error.outcome : { status: "failed", reason: error instanceof Error ? error.message : String(error), branch: null, pr: null };
  }
  await deps.log({ agent: "builder", step: "build", target: request.target.id, outcome: outcome.status, detail: { kind: request.kind, ...outcome }, cost_usd: 0 });
  return outcome;
}
