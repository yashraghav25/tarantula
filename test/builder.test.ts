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
    github: { exec: gh.exec, repoDir: repo, pollMs: 1, checksTimeoutMs: 50 },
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
    expect(await buildExtractor(deps, request)).toMatchObject({ status: "needs_human", reason: expect.stringMatching(/not finished/) });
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
