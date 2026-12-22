/**
 * The crew's one path to main, shared by extractor builds and the end-of-shift data commit: commit the
 * worktree, push the branch, find or open its PR (labelled night-crew), wait for the required checks, and
 * squash-merge only when they pass and the PR touches nothing outside its allowed folders. Otherwise the PR
 * stays open with the needs-human label and the reason. Every side effect is a journaled step.
 */
import type { JsonValue } from "@future-agi/omega-core";
import type { Exec } from "../crew/exec.ts";
import type { RunLog } from "../runlog.ts";
import type { StepRunner } from "../shift/steps.ts";
import { handToHuman, mergePr, openPr, outsideScope, prFiles, waitForChecks, type GitHub } from "./github.ts";
import { commitAll, fastForwardMain, pushBranch, removeWorktree } from "./worktree.ts";

export type ShipStatus = "merged" | "needs_human" | "failed" | "budget_reached" | "skipped";

export interface ShipOutcome {
  status: ShipStatus;
  reason: string;
  branch: string | null;
  pr: number | null;
  [key: string]: string | number | boolean | null;
}

export interface ShipDeps {
  repoDir: string;
  exec: Exec;
  github: GitHub;
  steps: StepRunner;
  log: RunLog;
}

export interface ShipRequest {
  /** Journal key prefix, unique per branch and attempt. */
  keyPrefix: string;
  agent: string;
  target: string | null;
  branch: string;
  worktree: string;
  message: string;
  title: string;
  body: string;
  /** Folders the PR may touch, e.g. ["src/extractors/", "test/"]. */
  scope: readonly string[];
  /**
   * When the worktree matches main: a skip with this reason (the worktree is removed). Without it, a
   * worktree that changed nothing is a failure.
   */
  skipWhenUnchanged?: string;
}

export async function shipBranch(deps: ShipDeps, req: ShipRequest): Promise<ShipOutcome> {
  const step = <T extends JsonValue>(name: string, work: () => Promise<T>) => deps.steps(`${req.keyPrefix}:${name}`, work);
  const note = (name: string, outcome: string, detail: Record<string, string | number | boolean | null>) =>
    deps.log({ agent: req.agent, step: name, target: req.target, outcome, detail: { branch: req.branch, ...detail }, cost_usd: 0 });
  const git = { exec: deps.exec, repoDir: deps.repoDir, retryWaitMs: deps.github.retryWaitMs };

  const sha = await step<string | null>("commit", () => commitAll(git, req.worktree, req.message));
  if (sha === null && req.skipWhenUnchanged !== undefined) {
    await removeWorktree(git, req.worktree);
    return { status: "skipped", reason: req.skipWhenUnchanged, branch: req.branch, pr: null };
  }
  if (sha === null) return { status: "failed", reason: "nothing changed in the worktree", branch: req.branch, pr: null };
  await step<boolean>("push", async () => {
    await pushBranch(git, req.worktree, req.branch);
    return true;
  });
  const pr = await step<number>("pr", async () => {
    const opened = await openPr(deps.github, req.branch, req.title, req.body);
    await note("pr", "opened", { pr: opened.number, url: opened.url });
    return opened.number;
  });
  const checks = await step<{ kind: string; reason: string }>("checks", async () => {
    const verdict = await waitForChecks(deps.github, pr);
    const reason = verdict.kind === "passed" ? "all required checks passed" : verdict.reason;
    await note("checks", verdict.kind, { pr, reason });
    return { kind: verdict.kind, reason };
  });
  const outside = await step<string[]>("scope", async () => outsideScope(await prFiles(deps.github, pr), req.scope));
  if (checks.kind !== "passed" || outside.length > 0) {
    const reason = checks.kind === "passed" ? `it changes files outside ${req.scope.join(" and ")}: ${outside.join(", ")}` : checks.reason;
    await step<boolean>("needs-human", async () => {
      await handToHuman(deps.github, pr, reason);
      return true;
    });
    return { status: "needs_human", reason, branch: req.branch, pr };
  }
  await step<boolean>("merge", async () => {
    await mergePr(deps.github, pr);
    return true;
  });
  const main = await step<{ ok: boolean; detail: string }>("main", () => fastForwardMain(git));
  await removeWorktree(git, req.worktree);
  const reason = main.ok ? "merged; local main is up to date" : `merged, but local main could not fast-forward: ${main.detail}`;
  return { status: "merged", reason, branch: req.branch, pr, main_updated: main.ok };
}
