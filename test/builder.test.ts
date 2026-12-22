import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { buildExtractor, type BuilderDeps, type BuildRequest } from "../src/builder/builder.ts";
import { crewBranch } from "../src/builder/worktree.ts";
import { execCommand } from "../src/crew/exec.ts";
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
    expect(gh.calls["git push"]).toBe(3);
  });

  it("stops after three pushes that could not reach GitHub, and opens no PR", async () => {
    const { gh, deps } = await setup();
    gh.drop("git push", 3);
    expect(await buildExtractor(deps, request)).toMatchObject({ status: "failed", reason: expect.stringMatching(/Failed to connect to github\.com/) });
    expect(gh.calls["git push"]).toBe(3);
    expect(gh.prs).toEqual([]);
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

  it("gives up on checks that never finish, and hands the PR to a person", async () => {
    const { gh, deps } = await setup();
    gh.checks = [{ name: "SonarCloud Code Analysis", bucket: "pending" }];
    expect(await buildExtractor({ ...deps, github: { ...deps.github, checksTimeoutMs: 50 } }, request)).toMatchObject({ status: "needs_human", reason: expect.stringMatching(/not finished/) });
  });

  it("does not merge a PR that touches files outside src/extractors/ and test/", async () => {
    const { gh, deps } = await setup({ ...GOOD, "package.json": "{}\n" });
    const outcome = await buildExtractor(deps, request);
    expect(outcome).toMatchObject({ status: "needs_human", reason: expect.stringMatching(/package\.json/) });
    expect(gh.counts.merge).toBe(0);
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
