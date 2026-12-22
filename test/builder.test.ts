import { existsSync, readFileSync } from "node:fs";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { buildExtractor, type BuilderDeps, type BuildRequest } from "../src/builder/builder.ts";
import { gateUrl, issuesUrl } from "../src/builder/sonar.ts";
import type { TirionBuilds } from "../src/builder/tirion-build.ts";
import type { PoliteGet } from "../src/fetch/polite.ts";
import { crewBranch } from "../src/builder/worktree.ts";
import { execCommand, type Exec } from "../src/crew/exec.ts";
import { CrewModels } from "../src/crew/models.ts";
import { createRunLog, type RunLogLine } from "../src/runlog.ts";
import { journaledSteps } from "../src/shift/steps.ts";
import type { Target } from "../src/targets.ts";
import { fakeGh, fakeTirion, tempRepo } from "./fixtures/fake-github.ts";

const AT = new Date(2026, 11, 22, 1, 30, 0);
const target: Target = { id: "demo", kind: "api", url: "https://a.example/prices", terms_url: "https://a.example/terms", fields: ["model"], min_delay_seconds: 0 };
const request: BuildRequest = { target, kind: "new", pages: [{ url: target.url, contentType: "application/json", body: '{"items":[]}' }], evidence: null };
const GOOD = { "src/extractors/demo.ts": "export const extract = () => [];\n", "test/extractors/demo.test.ts": "// test\n" };
const PASS = { command: process.execPath, args: ["-e", "require('fs').accessSync('src/extractors/demo.ts')"] };

async function setup(files: Readonly<Record<string, string>> = GOOD) {
  const { root, repo } = await tempRepo();
  const gh = fakeGh(repo);
  const { tirion, calls, prompts } = fakeTirion(files);
  const stateDir = join(root, "state");
  const log = createRunLog({ dir: join(root, "runs"), now: () => AT });
  const models = await CrewModels.open({ stateFile: join(stateDir, "models.json"), budgetUsd: 2, perCallCapUsd: 0.25, ollamaModel: null, log });
  const journal = new FileOmegaDurableTaskJournalStore(join(stateDir, "journal.jsonl"));
  const deps: BuilderDeps = {
    repoDir: repo,
    stateDir,
    exec: gh.exec,
    github: { exec: gh.exec, repoDir: repo, pollMs: 1, checksTimeoutMs: 2_000, retryWaitMs: 1 },
    tirion,
    models,
    steps: journaledSteps(journal, "shift-1"),
    log,
    now: () => AT,
    testCommand: PASS,
  };
  const lines = (): RunLogLine[] => readFileSync(join(root, "runs", "2026-12-22.jsonl"), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l) as RunLogLine);
  return { root, repo, gh, calls, prompts, deps, journal, lines };
}

const SONAR_FAIL = [{ name: "SonarCloud Code Analysis", bucket: "fail" }, { name: "tests", bucket: "pass" }];
const FIXED = "export const extract = () => []; // fixed\n";

/** A Tirion that writes GOOD on its first call and the fixed extractor on its second. */
function twoTries() {
  const first = fakeTirion(GOOD);
  const second = fakeTirion({ ...GOOD, "src/extractors/demo.ts": FIXED });
  const tirion: TirionBuilds = { run: (call) => (first.calls.length === 0 ? first.tirion : second.tirion).run(call), dispose: () => undefined };
  return { tirion, calls: () => [...first.calls, ...second.calls], prompts: () => [...first.prompts, ...second.prompts] };
}

/** SonarQube Cloud's public API for PR 1: a failed duplication condition and one open issue. */
const sonarWeb = () => {
  const asked: string[] = [];
  const bodies: Record<string, unknown> = {
    [gateUrl(1)]: { projectStatus: { status: "ERROR", conditions: [{ status: "ERROR", metricKey: "new_duplicated_lines_density", comparator: "GT", errorThreshold: "3", actualValue: "12.5" }, { status: "OK", metricKey: "new_coverage" }] } },
    [issuesUrl(1)]: { total: 1, issues: [{ component: "yashraghav25_tarantula:src/extractors/demo.ts", line: 3, message: "Remove this duplicated block.", rule: "common-ts:DuplicatedBlocks" }] },
  };
  const get: PoliteGet = async ({ url }) => {
    asked.push(url);
    const body = bodies[url];
    return body === undefined ? { kind: "http_error", url, status: 404 } : { kind: "ok", url, status: 200, contentType: "application/json", body: JSON.stringify(body) };
  };
  return { get, asked };
};

const mainShows = async (repo: string, path: string) => (await execCommand({ command: "git", args: ["show", `refs/origin/main:${path}`], cwd: repo })).stdout;

const BRANCH = "crew/demo-20261222-0130";
const worktreeOf = (root: string) => join(root, "state", "worktrees", "demo-20261222-0130");
const refExists = async (repo: string, ref: string) => (await execCommand({ command: "git", args: ["rev-parse", "--verify", "--quiet", ref], cwd: repo })).code === 0;

/** Packages in the checkout's (ignored) node_modules, which each worktree links to, as in a real shift. */
async function withPackages(repo: string): Promise<string> {
  const pkg = join(repo, "node_modules", "zod", "package.json");
  await mkdir(dirname(pkg), { recursive: true });
  await writeFile(pkg, '{"name":"zod"}\n');
  await writeFile(join(repo, ".git", "info", "exclude"), "node_modules\n");
  return pkg;
}

/** An exec that stops for good at the first call starting with `match`, before or after running it: the process was killed there. */
function killedAt(exec: Exec, match: string, after: boolean) {
  let hung = false;
  const killed: Exec = async (req) => {
    if (hung || !`${req.command} ${req.args.join(" ")}`.startsWith(match)) return exec(req);
    if (after) await exec(req);
    hung = true;
    return new Promise<never>(() => undefined);
  };
  return { exec: killed, hung: () => hung };
}

const mainHas = async (repo: string, path: string) => (await execCommand({ command: "git", args: ["cat-file", "-e", `main:${path}`], cwd: repo })).code === 0;

describe("Builder", () => {
  it("has Tirion write the extractor on a crew branch, opens a labelled PR, and squash-merges it when checks pass", async () => {
    const { repo, gh, calls, prompts, deps, lines } = await setup();

    const outcome = await buildExtractor(deps, request);

    expect(outcome).toMatchObject({ status: "merged", branch: "crew/demo-20261222-0130", pr: 1, main_updated: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ continuing: false, routeArgs: [] });
    expect(prompts[0]).toContain("Change only these two files:\n- `src/extractors/demo.ts`\n- `test/extractors/demo.test.ts`");
    expect(prompts[0]).toContain("`test/fixtures/demo/page-1.json` from https://a.example/prices");
    expect(prompts[0]).toContain("`npx vitest run --configLoader native test/extractors/demo.test.ts` passes");
    expect(prompts[0]).toContain("Work inside the shell sandbox. Never ask to run a command outside it.");
    expect(prompts[0]).toContain("Run only that command: never `npm test` or the whole suite. The crew and GitHub run the rest.");
    expect(prompts[0]).toContain("Look in `src/extractors/shared/` and at the existing extractors in `src/extractors/` first.");
    expect(prompts[0]).toContain("Use a shared helper instead of copying code.");
    expect(prompts[0]).toContain("may also add or extend a file in `src/extractors/shared/`");
    expect(prompts[0]).toContain("as long as every existing test still passes");
    expect(prompts[0]).toContain("Your test must not copy blocks from other tests either");
    expect(prompts[0]).toContain("A record with no value for one of the fields is left out. Never invent a value");
    expect(gh.prs[0]).toMatchObject({ head: "crew/demo-20261222-0130", labels: ["night-crew"], state: "MERGED" });
    expect(await mainHas(repo, "src/extractors/demo.ts")).toBe(true);
    expect(await mainHas(repo, "test/fixtures/demo/page-1.json")).toBe(true);
    expect(await mainHas(repo, ".crew/prompt.md")).toBe(false);
    expect(lines().map((l) => l.step)).toEqual(["worktree", "tirion", "test", "pr", "checks", "build"]);
    expect(lines().find((l) => l.step === "tirion")?.cost_usd).toBe(0.01);
  });

  it("repeats no Tirion call, PR or merge when the same build runs again after a restart", async () => {
    const { gh, calls, deps } = await setup();
    await buildExtractor(deps, request);
    const again = await buildExtractor(deps, request);
    expect(again.status).toBe("merged");
    expect(calls).toHaveLength(1);
    expect(gh.counts).toEqual({ create: 1, merge: 1 });
  });

  it("finds the branch's existing PR instead of opening a second one", async () => {
    const { gh, deps, root } = await setup();
    gh.prs.push({ number: 7, url: "https://github.example/pr/7", state: "OPEN", head: crewBranch("demo", AT), labels: [], comments: [] });
    const fresh = { ...deps, steps: journaledSteps(new FileOmegaDurableTaskJournalStore(join(root, "other.jsonl")), "shift-1") };
    const outcome = await buildExtractor(fresh, request);
    expect(outcome).toMatchObject({ status: "merged", pr: 7 });
    expect(gh.counts.create).toBe(0);
  });

  it("retries a push that could not reach GitHub", async () => {
    const { gh, deps } = await setup();
    gh.drop("git push", 2);
    expect(await buildExtractor(deps, request)).toMatchObject({ status: "merged" });
    // Three for the branch, then one that deletes it on GitHub after the merge.
    expect(gh.calls["git push"]).toBe(4);
  });

  it("stops after ten pushes that could not reach GitHub, and opens no PR", async () => {
    const { gh, deps } = await setup();
    gh.drop("git push", 10);
    expect(await buildExtractor(deps, request)).toMatchObject({ status: "failed", reason: expect.stringMatching(/Failed to connect to github\.com/) });
    expect(gh.calls["git push"]).toBe(10);
    expect(gh.prs).toEqual([]);
  });

  it("opens and merges the PR on the tenth attempt, looking each time before it repeats the change", async () => {
    const { gh, deps } = await setup();
    gh.drop("pr create", 9);
    gh.drop("pr merge", 9);
    expect(await buildExtractor(deps, request)).toMatchObject({ status: "merged", pr: 1 });
    expect([gh.calls["pr create"], gh.calls["pr merge"]]).toEqual([10, 10]);
    expect(gh.counts).toEqual({ create: 1, merge: 1 });
    expect(gh.prs).toHaveLength(1);
  });

  it("opens the PR again when the first try never reached GitHub", async () => {
    const { gh, deps } = await setup();
    gh.drop("pr create", 1);
    expect(await buildExtractor(deps, request)).toMatchObject({ status: "merged", pr: 1 });
    expect(gh.calls["pr create"]).toBe(2);
    expect(gh.prs).toHaveLength(1);
  });

  it("finds the PR instead of opening a second one when the answer to opening it was lost", async () => {
    const { gh, deps } = await setup();
    gh.drop("pr create", 1, "after");
    expect(await buildExtractor(deps, request)).toMatchObject({ status: "merged", pr: 1 });
    expect(gh.calls["pr create"]).toBe(1);
    expect(gh.prs).toHaveLength(1);
  });

  it("does not merge again when the answer to the merge was lost", async () => {
    const { gh, deps } = await setup();
    gh.drop("pr merge", 1, "after");
    expect(await buildExtractor(deps, request)).toMatchObject({ status: "merged" });
    expect(gh.counts.merge).toBe(1);
    expect(gh.calls["pr merge"]).toBe(1);
  });

  it("merges again when the first merge never reached GitHub", async () => {
    const { gh, deps } = await setup();
    gh.drop("pr merge", 1);
    expect(await buildExtractor(deps, request)).toMatchObject({ status: "merged" });
    expect(gh.counts.merge).toBe(1);
    expect(gh.calls["pr merge"]).toBe(2);
  });

  it("treats a check poll that cannot reach GitHub as no answer, not a failed check", async () => {
    const { gh, deps } = await setup();
    gh.drop("pr checks", 4);
    expect(await buildExtractor(deps, request)).toMatchObject({ status: "merged" });
    expect(gh.calls["pr checks"]).toBe(5);
  });

  it("retries the fetch of main after a merge", async () => {
    const { gh, deps } = await setup();
    gh.drop("git fetch", 1);
    expect(await buildExtractor(deps, request)).toMatchObject({ status: "merged", main_updated: true });
    expect(gh.calls["git fetch"]).toBe(2);
  });

  it("does not retry a gh call GitHub answered with an error", async () => {
    const { gh, deps } = await setup();
    const answered = deps.github.exec;
    let creates = 0;
    const github = {
      ...deps.github,
      exec: async (req: Parameters<typeof answered>[0]) => {
        if (req.args[0] === "pr" && req.args[1] === "create") {
          creates++;
          return { code: 1, stdout: "", stderr: "GraphQL: No commits between main and the branch (createPullRequest)" };
        }
        return answered(req);
      },
    };
    expect(await buildExtractor({ ...deps, github }, request)).toMatchObject({ status: "failed", reason: expect.stringMatching(/No commits between/) });
    expect(creates).toBe(1);
    expect(gh.prs).toEqual([]);
  });

  it("leaves the PR open for a person when a required check fails", async () => {
    const { gh, deps } = await setup();
    gh.checks = [{ name: "SonarCloud Code Analysis", bucket: "fail" }, { name: "tests", bucket: "pass" }];
    const outcome = await buildExtractor(deps, request);
    expect(outcome).toMatchObject({ status: "needs_human", reason: expect.stringMatching(/SonarCloud Code Analysis/) });
    expect(gh.prs[0]?.labels).toContain("needs-human");
    expect(gh.prs[0]?.comments[0]).toMatch(/SonarCloud/);
    expect(gh.counts.merge).toBe(0);
  });

  it("gives up on checks that never finish, and hands the PR to a person without a fix attempt", async () => {
    const { gh, calls, deps } = await setup();
    gh.checks = [{ name: "SonarCloud Code Analysis", bucket: "pending" }];
    expect(await buildExtractor({ ...deps, github: { ...deps.github, checksTimeoutMs: 50 } }, request)).toMatchObject({ status: "needs_human", reason: expect.stringMatching(/not finished/), fix_attempt: null });
    expect(calls).toHaveLength(1);
  });

  it("fixes a red quality gate on the second try with SonarQube's evidence, and merges it", async () => {
    const { repo, gh, deps, lines } = await setup();
    const two = twoTries();
    const sonar = sonarWeb();
    gh.checksByHead = [SONAR_FAIL];

    const outcome = await buildExtractor({ ...deps, tirion: two.tirion, get: sonar.get }, request);

    expect(outcome).toMatchObject({ status: "merged", pr: 1, fix_attempt: "checks" });
    expect(two.calls().map((c) => [c.promptFile.split(/[\\/]/).at(-1), c.continuing])).toEqual([["prompt.md", false], ["fix-prompt.md", false]]);
    expect(two.calls()[1]?.sessionId).not.toBe(two.calls()[0]?.sessionId);
    const fix = two.prompts()[1] ?? "";
    expect(fix).toContain("## Your first attempt failed: fix it");
    expect(fix).toContain('these required checks did not pass: "SonarCloud Code Analysis"');
    expect(fix).toContain("- failed condition new_duplicated_lines_density: 12.5 (must be at most 3)");
    expect(fix).toContain("- src/extractors/demo.ts:3: Remove this duplicated block. (common-ts:DuplicatedBlocks)");
    expect(sonar.asked.sort()).toEqual([gateUrl(1), issuesUrl(1)].sort());
    expect(gh.counts).toEqual({ create: 1, merge: 1 });
    expect(gh.calls["git push"]).toBe(3);
    expect(gh.prs[0]?.labels).not.toContain("needs-human");
    expect(await mainShows(repo, "src/extractors/demo.ts")).toBe(FIXED);
    expect(lines().map((l) => l.step)).toEqual(["worktree", "tirion", "test", "pr", "checks", "fix_evidence", "fix", "tirion", "test", "checks", "build"]);
  });

  it("uses the check's name as the evidence when SonarQube's results cannot be read", async () => {
    const { gh, deps } = await setup();
    const two = twoTries();
    gh.checksByHead = [SONAR_FAIL];
    const unreadable: PoliteGet = async ({ url }) => ({ kind: "network_error", url, message: "offline" });

    expect(await buildExtractor({ ...deps, tirion: two.tirion, get: unreadable }, request)).toMatchObject({ status: "merged", fix_attempt: "checks" });
    expect(two.prompts()[1]).toContain('these required checks did not pass: "SonarCloud Code Analysis"');
    expect(two.prompts()[1]).toContain("SonarQube Cloud's results could not be read.");
  });

  it("leaves the PR for a person when the gate is red after the fix attempt too", async () => {
    const { gh, deps } = await setup();
    const two = twoTries();
    gh.checksByHead = [SONAR_FAIL, SONAR_FAIL];

    const outcome = await buildExtractor({ ...deps, tirion: two.tirion, get: sonarWeb().get }, request);

    expect(outcome).toMatchObject({ status: "needs_human", reason: expect.stringMatching(/SonarCloud Code Analysis/), fix_attempt: "checks" });
    expect(two.calls()).toHaveLength(2);
    expect(gh.calls["git push"]).toBe(2);
    expect(gh.prs[0]?.labels).toContain("needs-human");
    expect(gh.counts.merge).toBe(0);
  });

  it("never judges the old commit's checks after the fix is pushed", async () => {
    const { gh, deps } = await setup();
    const two = twoTries();
    gh.checksByHead = [SONAR_FAIL, [{ name: "SonarCloud Code Analysis", bucket: "pass" }, { name: "tests", bucket: "pass" }]];
    gh.staleViews = 3;

    expect(await buildExtractor({ ...deps, tirion: two.tirion }, request)).toMatchObject({ status: "merged", fix_attempt: "checks" });
    // Three polls still showed the old, red commit; only the fourth, showing the new head, was judged.
    expect(gh.headPolls).toBe(4);
    expect(gh.counts.merge).toBe(1);
  });

  it("resumes after a kill between the second push and its checks, repeating no Tirion call, push or PR", async () => {
    const { root, gh, deps } = await setup();
    const two = twoTries();
    gh.checksByHead = [SONAR_FAIL];
    let hung = false;
    const hanging = {
      ...deps.github,
      exec: async (req: Parameters<typeof gh.exec>[0]) => {
        if (!hung && req.args.includes("headRefOid,statusCheckRollup")) {
          hung = true;
          return new Promise<never>(() => undefined);
        }
        return gh.exec(req);
      },
    };
    void buildExtractor({ ...deps, tirion: two.tirion, github: hanging }, request);
    for (const started = Date.now(); !hung; ) {
      if (Date.now() - started > 30_000) throw new Error("the build never reached the second checks");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const pushes = gh.calls["git push"];

    const resumed = { ...deps, tirion: two.tirion, steps: journaledSteps(new FileOmegaDurableTaskJournalStore(join(root, "state", "journal.jsonl")), "shift-1") };
    const outcome = await buildExtractor(resumed, request);

    expect(pushes).toBe(2);
    expect(outcome).toMatchObject({ status: "merged", fix_attempt: "checks" });
    expect(two.calls()).toHaveLength(2);
    expect(gh.calls["git push"]).toBe(3);
    expect(gh.counts).toEqual({ create: 1, merge: 1 });
  });

  it("starts no fix attempt in the last 40 minutes, or when Tirion itself failed", async () => {
    const late = await setup();
    late.gh.checksByHead = [SONAR_FAIL];
    const outcome = await buildExtractor({ ...late.deps, fixDeadline: AT.getTime() }, request);
    expect(outcome).toMatchObject({ status: "needs_human", reason: expect.stringMatching(/no fix attempt: the shift ends within 40 minutes/), fix_attempt: null });
    expect(late.calls).toHaveLength(1);

    const broken = await setup();
    const { tirion, calls } = fakeTirion(GOOD, 1);
    expect(await buildExtractor({ ...broken.deps, tirion }, request)).toMatchObject({ status: "failed", reason: expect.stringMatching(/Tirion exited 1/), fix_attempt: null });
    expect(calls).toHaveLength(1);
  });

  it("fixes tests that failed in the worktree on the second try, then ships", async () => {
    const { gh, deps } = await setup();
    const two = twoTries();
    const fixedOnly = { command: process.execPath, args: ["-e", "process.exit(require('fs').readFileSync('src/extractors/demo.ts','utf8').includes('fixed') ? 0 : 1)"] };

    const outcome = await buildExtractor({ ...deps, tirion: two.tirion, testCommand: fixedOnly }, request);

    expect(outcome).toMatchObject({ status: "merged", fix_attempt: "tests" });
    expect(two.prompts()[1]).toContain("The tests failed in the worktree. The end of their output:");
    expect(gh.calls["git push"]).toBe(2);
  });

  it("makes no fix attempt once the budget is spent", async () => {
    const { gh, deps, root } = await setup();
    const two = twoTries();
    gh.checksByHead = [SONAR_FAIL];
    // Room for exactly one call: the first build call reserves the whole budget.
    const one = await CrewModels.open({ stateFile: join(root, "one.json"), budgetUsd: 0.255, perCallCapUsd: 0.25, ollamaModel: null, log: deps.log });
    const outcome = await buildExtractor({ ...deps, tirion: two.tirion, models: one }, request);
    expect(outcome).toMatchObject({ status: "needs_human", reason: expect.stringMatching(/no fix attempt: the shift's model budget is spent/) });
    expect(two.calls()).toHaveLength(1);
  });

  it("does not merge a PR that touches files outside src/extractors/ and test/", async () => {
    const { gh, deps } = await setup({ ...GOOD, "package.json": "{}\n" });
    const outcome = await buildExtractor(deps, request);
    expect(outcome).toMatchObject({ status: "needs_human", reason: expect.stringMatching(/package\.json/) });
    expect(gh.counts.merge).toBe(0);
  });

  it("runs only test/extractors in the worktree, on the first try and the fix attempt; the whole suite is left to the required check", async () => {
    const { gh, deps } = await setup();
    const two = twoTries();
    const rest: BuilderDeps = { ...deps };
    delete rest.testCommand;
    const vitestRuns: { args: readonly string[]; cwd: string }[] = [];
    const exec: typeof deps.exec = async (request) => {
      if (!request.args.includes("node_modules/vitest/vitest.mjs")) return deps.exec(request);
      vitestRuns.push({ args: request.args, cwd: request.cwd });
      return { code: vitestRuns.length === 1 ? 1 : 0, stdout: vitestRuns.length === 1 ? "1 failed" : "passed", stderr: "" };
    };

    const outcome = await buildExtractor({ ...rest, exec, tirion: two.tirion }, request);

    expect(outcome).toMatchObject({ status: "merged", fix_attempt: "tests" });
    expect(vitestRuns.map((r) => [r.args.join(" "), r.cwd.split(/[\\/]/).at(-1)])).toEqual([
      ["node_modules/vitest/vitest.mjs run test/extractors", "demo-20261222-0130"],
      ["node_modules/vitest/vitest.mjs run test/extractors", "demo-20261222-0130"],
    ]);
    expect(gh.counts.merge).toBe(1);
  });

  it("pushes nothing when the tests fail in the worktree", async () => {
    const { gh, deps } = await setup();
    const outcome = await buildExtractor({ ...deps, testCommand: { command: process.execPath, args: ["-e", "process.exit(1)"] } }, request);
    expect(outcome).toMatchObject({ status: "failed", reason: expect.stringMatching(/tests failed/) });
    expect(gh.prs).toEqual([]);
  });

  it("calls no model and opens nothing once the shift's budget is spent", async () => {
    const { gh, calls, deps, root } = await setup();
    const spent = await CrewModels.open({ stateFile: join(root, "spent.json"), budgetUsd: 0.1, perCallCapUsd: 0.25, ollamaModel: null, log: deps.log });
    const outcome = await buildExtractor({ ...deps, models: spent }, request);
    expect(outcome.status).toBe("budget_reached");
    expect(calls).toEqual([]);
    expect(gh.prs).toEqual([]);
    expect(existsSync(join(root, "state", "worktrees", "demo-20261222-0130"))).toBe(true);
  });
});

describe("Builder when SonarQube's check does not appear", () => {
  const REOPEN = { firstAfterMs: 50, pauseMs: 1, againAfterMs: 50 };
  const BOTH_PASS = [{ name: "SonarCloud Code Analysis", bucket: "pass" }, { name: "tests", bucket: "pass" }];

  it("closes and reopens the PR when the check is missing on the fix attempt's commit, and merges once it passes", async () => {
    const { gh, deps, lines } = await setup();
    const two = twoTries();
    gh.checksByHead = [SONAR_FAIL, [{ name: "tests", bucket: "pass" }]];
    gh.checksAfterReopens = [BOTH_PASS];

    const outcome = await buildExtractor({ ...deps, tirion: two.tirion, github: { ...deps.github, reopenTiming: REOPEN } }, request);

    expect(outcome).toMatchObject({ status: "merged", pr: 1, fix_attempt: "checks" });
    expect([gh.calls["pr close"], gh.calls["pr reopen"]]).toEqual([1, 1]);
    expect(lines().filter((l) => l.outcome === "reopened")).toEqual([
      expect.objectContaining({ agent: "builder", step: "checks", detail: expect.objectContaining({ pr: 1, reason: expect.stringMatching(/had not appeared on the head commit/) }) }),
    ]);
  });

  it("reopens a PR it closed before a kill before it waits again, and merges", async () => {
    const { root, gh, deps, lines } = await setup();
    gh.checks = [{ name: "tests", bucket: "pass" }];
    gh.checksAfterReopens = [BOTH_PASS];
    const killed = killedAt(gh.exec, "gh pr reopen", false);
    void buildExtractor({ ...deps, github: { ...deps.github, exec: killed.exec, reopenTiming: REOPEN } }, request);
    for (const started = Date.now(); !killed.hung(); ) {
      if (Date.now() - started > 30_000) throw new Error("the build never reached gh pr reopen");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(gh.prs[0]?.state).toBe("CLOSED");

    const steps = journaledSteps(new FileOmegaDurableTaskJournalStore(join(root, "state", "journal.jsonl")), "shift-1");
    const outcome = await buildExtractor({ ...deps, steps, github: { ...deps.github, reopenTiming: REOPEN } }, request);

    expect(outcome).toMatchObject({ status: "merged", pr: 1 });
    expect([gh.calls["pr close"], gh.calls["pr reopen"]]).toEqual([1, 1]);
    expect(gh.counts.merge).toBe(1);
    expect(lines().filter((l) => l.outcome === "reopened").map((l) => (l.detail as { reason: string }).reason)).toEqual([expect.stringMatching(/stopped after closing PR #1/)]);
  });
});

describe("Builder after Tirion ends a run incomplete", () => {
  it("goes on to its own tests when both files are written, and logs the Tirion step as incomplete", async () => {
    const { gh, deps, lines } = await setup();
    const { tirion } = fakeTirion(GOOD, 1, "incomplete");

    expect(await buildExtractor({ ...deps, tirion }, request)).toMatchObject({ status: "merged", fix_attempt: null });
    expect(lines().filter((l) => l.step === "tirion" || l.step === "test").map((l) => [l.step, l.outcome])).toEqual([["tirion", "incomplete"], ["test", "passed"]]);
    expect(gh.counts.merge).toBe(1);
  });

  it("goes on after an incomplete fix attempt too", async () => {
    const { deps, lines } = await setup();
    const first = fakeTirion(GOOD);
    const second = fakeTirion({ ...GOOD, "src/extractors/demo.ts": FIXED }, 1, "incomplete");
    const tirion: TirionBuilds = { run: (call) => (first.calls.length === 0 ? first.tirion : second.tirion).run(call), dispose: () => undefined };
    const fixedOnly = { command: process.execPath, args: ["-e", "process.exit(require('fs').readFileSync('src/extractors/demo.ts','utf8').includes('fixed') ? 0 : 1)"] };

    expect(await buildExtractor({ ...deps, tirion, testCommand: fixedOnly }, request)).toMatchObject({ status: "merged", fix_attempt: "tests" });
    expect(lines().filter((l) => l.step === "tirion").map((l) => l.outcome)).toEqual(["finished", "incomplete"]);
  });

  it.each([
    ["the test file is missing", { "src/extractors/demo.ts": GOOD["src/extractors/demo.ts"] }, "incomplete"],
    ["the extractor is missing", { "test/extractors/demo.test.ts": GOOD["test/extractors/demo.test.ts"] }, "incomplete"],
    ["another classification ends the run", GOOD, "recovery_exhausted"],
  ])("fails the build without its tests when %s", async (_label, files, classification) => {
    const { gh, deps, lines } = await setup();
    const { tirion } = fakeTirion(files, 1, classification);

    expect(await buildExtractor({ ...deps, tirion }, request)).toMatchObject({ status: "failed", reason: `Tirion exited 1 (${classification}): no error text` });
    expect(lines().filter((l) => l.step === "tirion" || l.step === "test").map((l) => [l.step, l.outcome])).toEqual([["tirion", "failed"]]);
    expect(gh.prs).toEqual([]);
  });
});

describe("Builder cleanup after a merge", () => {
  it("merges with --squash only, then unlinks node_modules, removes the worktree, and deletes the branch here and on GitHub", async () => {
    const { root, repo, gh, deps } = await setup();
    const pkg = await withPackages(repo);
    const link = join(worktreeOf(root), "node_modules");
    const linkState = () => lstat(link).then(() => "linked", () => "unlinked");
    const order: string[] = [];
    const exec: Exec = async (req) => {
      const line = `${req.command} ${req.args.join(" ")}`;
      if (line.startsWith("gh pr merge")) order.push(`${line} (node_modules ${await linkState()})`);
      if (line.startsWith("git worktree remove")) order.push(`git worktree remove (node_modules ${await linkState()})`);
      if (line.startsWith("git branch -D") || line.startsWith("git push origin --delete")) order.push(line);
      return gh.exec(req);
    };

    const outcome = await buildExtractor({ ...deps, exec, github: { ...deps.github, exec } }, request);

    expect(outcome).toMatchObject({ status: "merged", pr: 1 });
    expect(order).toEqual([
      "gh pr merge 1 --squash (node_modules linked)",
      "git worktree remove (node_modules unlinked)",
      `git branch -D ${BRANCH}`,
      `git push origin --delete ${BRANCH}`,
    ]);
    expect(readFileSync(pkg, "utf8")).toBe('{"name":"zod"}\n');
    expect(existsSync(worktreeOf(root))).toBe(false);
    expect(await refExists(repo, `refs/heads/${BRANCH}`)).toBe(false);
    expect(await refExists(repo, `refs/origin/${BRANCH}`)).toBe(false);
  });

  it.each([
    ["between the merge and the cleanup", "git fetch origin main", false],
    ["between unlinking node_modules and removing the worktree", "git worktree remove", false],
    ["after git removed the worktree, before that step was saved", "git worktree remove", true],
    ["after the local branch was deleted, before that step was saved", "git branch -D", true],
    ["after the branch on GitHub was deleted, before that step was saved", "git push origin --delete", true],
  ])("resumes after a kill %s: one merge, and everything cleaned up", async (_label, match, after) => {
    const { root, repo, gh, deps, lines } = await setup();
    const pkg = await withPackages(repo);
    const killed = killedAt(gh.exec, match, after);
    void buildExtractor({ ...deps, exec: killed.exec, github: { ...deps.github, exec: killed.exec } }, request);
    for (const started = Date.now(); !killed.hung(); ) {
      if (Date.now() - started > 30_000) throw new Error(`the build never reached ${match}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const resumed = { ...deps, steps: journaledSteps(new FileOmegaDurableTaskJournalStore(join(root, "state", "journal.jsonl")), "shift-1") };
    const outcome = await buildExtractor(resumed, request);

    expect(outcome).toMatchObject({ status: "merged", pr: 1 });
    expect(gh.counts).toEqual({ create: 1, merge: 1 });
    expect(readFileSync(pkg, "utf8")).toBe('{"name":"zod"}\n');
    expect(existsSync(worktreeOf(root))).toBe(false);
    expect(await refExists(repo, `refs/heads/${BRANCH}`)).toBe(false);
    expect(await refExists(repo, `refs/origin/${BRANCH}`)).toBe(false);
    expect(lines().filter((l) => l.step === "worktree" || l.step === "branch").map((l) => l.outcome)).toEqual(["ready"]);
  });

  it("counts a branch on GitHub that is already gone as deleted", async () => {
    const { repo, gh, deps, lines } = await setup();
    const exec: Exec = async (req) => {
      const result = await gh.exec(req);
      if (req.args.join(" ").startsWith("pr merge")) await execCommand({ command: "git", args: ["update-ref", "-d", `refs/origin/${BRANCH}`], cwd: repo });
      return result;
    };

    expect(await buildExtractor({ ...deps, exec, github: { ...deps.github, exec } }, request)).toMatchObject({ status: "merged" });
    expect(await refExists(repo, `refs/heads/${BRANCH}`)).toBe(false);
    expect(lines().filter((l) => l.step === "branch")).toEqual([]);
  });

  it("logs a branch that cannot be deleted, and the build is still merged", async () => {
    const { repo, gh, deps, lines } = await setup();
    const exec: Exec = async (req) =>
      req.args.join(" ").startsWith("push origin --delete") ? { code: 1, stdout: "", stderr: "remote: Permission to yashraghav25/tarantula.git denied to crew." } : gh.exec(req);

    const outcome = await buildExtractor({ ...deps, exec, github: { ...deps.github, exec } }, request);

    expect(outcome).toMatchObject({ status: "merged", reason: "merged; local main is up to date" });
    expect(await refExists(repo, `refs/heads/${BRANCH}`)).toBe(false);
    expect(await refExists(repo, `refs/origin/${BRANCH}`)).toBe(true);
    expect(lines().filter((l) => l.step === "branch")).toEqual([
      expect.objectContaining({ outcome: "kept", detail: expect.objectContaining({ where: "GitHub", reason: expect.stringMatching(/Permission .* denied/) }) }),
    ]);
  });

  it("leaves the branch here and on GitHub when the worktree was left in place", async () => {
    const { repo, deps, lines } = await setup({ ...GOOD, "node_modules/x.txt": "a real folder, not a link\n" });
    await writeFile(join(repo, ".git", "info", "exclude"), "node_modules\n");

    expect(await buildExtractor(deps, request)).toMatchObject({ status: "merged" });
    expect(lines().filter((l) => l.step === "worktree").map((l) => l.outcome)).toEqual(["ready", "left"]);
    expect(await refExists(repo, `refs/heads/${BRANCH}`)).toBe(true);
    expect(await refExists(repo, `refs/origin/${BRANCH}`)).toBe(true);
  });
});
