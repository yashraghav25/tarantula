import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { execCommand } from "../src/crew/exec.ts";
import { createRunLog } from "../src/runlog.ts";
import { publishData } from "../src/shift/data.ts";
import { newShiftPlan } from "../src/shift/plan.ts";
import { journaledSteps } from "../src/shift/steps.ts";
import type { Target } from "../src/targets.ts";
import { fakeGh, tempRepo } from "./fixtures/fake-github.ts";

const target: Target = { id: "alpha", kind: "api", url: "https://alpha.example/prices", terms_url: "https://alpha.example/terms", fields: ["model"], min_delay_seconds: 0 };
const FIRST = new Date(2026, 11, 22, 1, 30, 0);
const SECOND = new Date(2026, 11, 22, 3, 0, 0);
const DATE = "2026-12-22";
const row = (model: string) => `${JSON.stringify({ model, source_url: target.url, seen_date: DATE })}\n`;

async function setup() {
  const { root, repo } = await tempRepo();
  const gh = fakeGh(repo);
  const stateDir = join(root, "state");
  const deps = {
    repoDir: repo,
    stateDir,
    exec: gh.exec,
    github: { exec: gh.exec, repoDir: repo, pollMs: 1, checksTimeoutMs: 2_000, retryWaitMs: 1 },
    log: createRunLog({ dir: join(root, "runs") }),
    steps: journaledSteps(new FileOmegaDurableTaskJournalStore(join(stateDir, "journal.jsonl")), "shift"),
  };
  /** The day's data file as the Keeper leaves it in <state>/data/. */
  const saveRows = async (text: string) => {
    await mkdir(join(stateDir, "data", "alpha"), { recursive: true });
    await writeFile(join(stateDir, "data", "alpha", `${DATE}.jsonl`), text);
  };
  const onMain = async () => (await execCommand({ command: "git", args: ["show", `main:data/alpha/${DATE}.jsonl`], cwd: repo })).stdout;
  return { gh, deps, saveRows, onMain };
}

describe("data PR", () => {
  it("lands the rows of two shifts on one date, each on its own branch", async () => {
    const { gh, deps, saveRows, onMain } = await setup();

    await saveRows(row("m1"));
    const first = await publishData(deps, newShiftPlan(FIRST, 1), [target]);
    expect(first).toMatchObject({ status: "merged", branch: "crew/data-20261222-0130", pr: 1 });
    expect(await onMain()).toBe(row("m1"));

    await saveRows(row("m1") + row("m2"));
    const second = await publishData(deps, newShiftPlan(SECOND, 1), [target]);
    expect(second).toMatchObject({ status: "merged", branch: "crew/data-20261222-0300", pr: 2 });
    expect(await onMain()).toBe(row("m1") + row("m2"));
    expect(gh.prs.map((p) => [p.head, p.state])).toEqual([
      ["crew/data-20261222-0130", "MERGED"],
      ["crew/data-20261222-0300", "MERGED"],
    ]);
  }, 30_000);

  it("skips, and opens no PR, when main already has exactly these rows", async () => {
    const { gh, deps, saveRows } = await setup();
    await saveRows(row("m1"));
    await publishData(deps, newShiftPlan(FIRST, 1), [target]);

    const second = await publishData(deps, newShiftPlan(SECOND, 1), [target]);

    expect(second).toEqual({ status: "skipped", reason: "main already has exactly these rows", branch: "crew/data-20261222-0300", pr: null });
    expect(gh.counts.create).toBe(1);
  }, 30_000);
});
