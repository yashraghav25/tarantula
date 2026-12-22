import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { morningReport, morningReportPath, readLogLines, shiftLines, writeMorningReport, type JournalEntry } from "../src/shift/morning-report.ts";
import type { ShiftPlan } from "../src/shift/plan.ts";

const LOG_DIR = join(import.meta.dirname, "fixtures", "morning-report");
const plan: ShiftPlan = { id: "20261222-2300", night: "2026-12-22", startedAt: "2026-12-22T17:30:00.000Z", endsAt: "2026-12-23T00:30:00.000Z", roundIntervalMs: 2_700_000 };
const at = (time: string) => `2026-12-2${time}+05:30`;
const journal: JournalEntry[] = [
  { key: "gatekeeper", status: "succeeded", createdAt: at("2T23:00:02.000"), updatedAt: at("2T23:00:13.000") },
  { key: "build:beta:new:merge", status: "succeeded", createdAt: at("2T23:14:00.000"), updatedAt: at("2T23:14:30.000") },
  { key: "build:gamma:new:fix:tirion", status: "succeeded", createdAt: at("2T23:29:00.000"), updatedAt: at("3T00:13:00.000") },
  { key: "build:gamma:new:fix:test", status: "succeeded", createdAt: at("3T00:13:30.000"), updatedAt: at("3T00:13:40.000") },
];

/** The lines of one `## title` section, without its heading; empty when the section is left out. */
function sectionOf(report: string, title: string): string[] {
  const parts = report.split("\n## ");
  const found = parts.find((part) => part.startsWith(`${title}\n`));
  return found === undefined ? [] : found.split("\n").slice(1).filter((line) => line.trim() !== "");
}

describe("morning report", () => {
  it("opens with plain sentences about the night, from the log only", async () => {
    const report = morningReport(plan, await readLogLines(LOG_DIR), journal);
    const [title, , intro] = report.split("\n");

    expect(title).toBe("# Morning report: shift 20261222-2300");
    expect(intro).toBe(
      [
        "The shift ran 7.0 hours, from 2026-12-22 23:00 to 2026-12-23 06:00 (planned: 7.0 hours).",
        "It checked 8 sources: 5 cleared, 2 refused by robots.txt or their terms, 1 skipped.",
        "1 source refused our requests during the night.",
        "The Builder finished 4 builds and merged 2 (1 after a fix attempt).",
        "The Keeper ran 3 rounds and collected 10 rows from 3 sources.",
        "Model calls cost $0.40.",
        "It was killed and resumed once (see below).",
      ].join(" "),
    );
  });

  it("lists what needs a person once per target, with a waiting PR's link and reason, then what was built and how", async () => {
    const report = morningReport(plan, await readLogLines(LOG_DIR), journal);

    expect(sectionOf(report, "Needs you")).toEqual([
      "- kappa: refused us (https://kappa.example/x refused us: HTTP 403); not fetched again this shift",
      "- beta: repair extractor failed: the tests failed again after the fix attempt: 1 failed",
      '- epsilon: [PR #6](https://github.com/yashraghav25/tarantula/pull/6) is waiting for you: check "tests" did not pass (fail)',
      "- Skipped until a person approves their terms (`npm run inbox`): delta",
    ]);
    expect(report.match(/epsilon/g)).toHaveLength(1);
    expect(sectionOf(report, "Built tonight")).toEqual([
      "- beta: [PR #4](https://github.com/yashraghav25/tarantula/pull/4), first try",
      "- gamma: [PR #5](https://github.com/yashraghav25/tarantula/pull/5), fixed after a failed check",
    ]);
    expect(sectionOf(report, "Refused")).toEqual([]);
    expect(sectionOf(report, "Refused or skipped")).toEqual([
      '- openai-pricing-page: terms forbid it: "You may not automatically or programmatically extract data."',
      "- reddit: robots.txt: robots.txt disallows this URL for our user agent",
      "- delta: skipped: the model found the terms unclear; skipped tonight unless a person approves these terms",
      "- kappa: refused our request (https://kappa.example/x refused us: HTTP 403); not fetched again that shift",
    ]);
  });

  it("shows rows added per source, a price's old and new value, what broke, the resume, and quiet time honestly", async () => {
    const report = morningReport(plan, await readLogLines(LOG_DIR), journal);

    expect(sectionOf(report, "What changed in the data")).toEqual([
      "- alpha: 3 rows added",
      "- kappa: 3 rows added",
      "- gamma: 4 rows added",
      "- alpha: Acme / acme-large: input_usd_per_1m 3 → 2.5",
      "- The day's rows were committed: merged: merged; local main is up to date",
    ]);
    expect(sectionOf(report, "What broke and how it ended")).toEqual([
      "- beta, round 20261222-2300-r001: invalid_rows: 1+ rows failed validation; the repair ended failed: the tests failed again after the fix attempt: 1 failed",
      "- beta: the repair extractor build failed: the tests failed again after the fix attempt: 1 failed",
      "- SonarQube Cloud's check did not appear, so the crew closed and reopened PRs 2 times: gamma (PR #5) 2 times.",
      "- The shift was killed after it was last seen alive at 2026-12-22 23:40 and resumed at 2026-12-23 00:11: 2 finished steps replayed from the journal, not repeated. The step in flight at the kill ran again: build:gamma:new:fix:tirion.",
    ]);
    expect(sectionOf(report, "Quiet time")).toEqual([
      "- 1 of 3 rounds found nothing new.",
      "- At 1 of 2 heartbeats the crew was waiting for the next round with nothing to build.",
    ]);
  });

  it("reads only this shift's lines, and leaves out empty sections", async () => {
    const lines = shiftLines(await readLogLines(LOG_DIR), plan.id);
    expect(lines[0]?.step).toBe("queue");
    expect(lines.at(-1)?.step).toBe("finish");

    const quietNight = lines.filter((l) => l.agent === "shift" && ["queue", "start"].includes(l.step));
    const report = morningReport(plan, quietNight);
    expect(report).not.toContain("## ");
    expect(report).toContain("It checked 0 sources: 0 cleared, 0 refused by robots.txt or their terms, 0 skipped. No extractor was built.");
    expect(report).not.toContain("resumed");
    expect(morningReport({ ...plan, id: "20200101-0000" }, lines)).toContain("The run log has no lines for this shift.");
  });

  it("says when the log shows no finish", async () => {
    const lines = (await readLogLines(LOG_DIR)).filter((l) => l.step !== "finish");
    expect(morningReport(plan, lines)).toContain("The log has no finish line for this shift: it stopped before the end.");
  });

  it("is written to <run log dir>/<shift id>-morning-report.md", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-report-"));
    const path = await writeMorningReport(plan, dir, join(dir, "state"));
    expect(path).toBe(morningReportPath(dir, plan.id));
    expect(path.endsWith(join(dir, "20261222-2300-morning-report.md"))).toBe(true);
    expect(await readFile(path, "utf8")).toContain("The run log has no lines for this shift.");
  });
});
