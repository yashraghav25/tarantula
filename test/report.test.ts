import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lettering } from "../src/report/lettering.ts";
import { readNight, type Night } from "../src/report/night.ts";
import { morningPage, writeMorningPage } from "../src/report/page.ts";
import type { RunLogLine } from "../src/runlog.ts";
import { readLogLines } from "../src/shift/morning-report.ts";

const LOG_DIR = join(import.meta.dirname, "fixtures", "morning-report");
const SHIFT = "20261222-2300";
const PARTS = { style: "", script: "", mark: "<svg></svg>" };

async function fixtureNight(): Promise<Night> {
  const night = readNight(await readLogLines(LOG_DIR), SHIFT);
  if (night === null) throw new Error("the fixture log has no such shift");
  return night;
}

describe("the night behind the report page", () => {
  it("counts what the Markdown report counts", async () => {
    const night = await fixtureNight();

    expect(night.hours).toBeCloseTo(7, 1);
    expect(night.sources).toHaveLength(8);
    expect(night.sources.filter((s) => s.outcome === "cleared")).toHaveLength(5);
    expect(night.sources.filter((s) => s.outcome === "blocked")).toHaveLength(2);
    expect(night.rows).toBe(10);
    expect(night.rounds).toBe(3);
    expect(night.cost).toBeCloseTo(0.404, 5);
    expect(night.resumed).toBe(1);
  });

  it("tells the night in order, from the start to the end of the log", async () => {
    const { events, startedAt, endedAt } = await fixtureNight();

    expect(events[0]).toMatchObject({ kind: "start", at: startedAt, clock: "23:00" });
    expect(events.at(-1)).toMatchObject({ kind: "end", at: endedAt });
    expect(events.map((e) => e.at)).toEqual(events.map((e) => e.at).toSorted((a, b) => a - b));
    expect(events.some((e) => e.text.includes("was killed"))).toBe(true);
  });

  it("names what needs a person and what went wrong", async () => {
    const night = await fixtureNight();

    expect(night.needs.map((n) => n.source)).toEqual(expect.arrayContaining(["epsilon", "kappa", "delta"]));
    expect(night.needs.find((n) => n.source === "epsilon")?.url).toBe("https://github.com/yashraghav25/tarantula/pull/6");
    expect(night.troubles.find((n) => n.source === "kappa")?.text).toContain("HTTP 403");
    expect(night.troubles.some((n) => n.source === "the shift")).toBe(true);
  });

  it("is null for a shift the log does not have", async () => {
    expect(readNight(await readLogLines(LOG_DIR), "20200101-0000")).toBeNull();
  });
});

describe("the report page", () => {
  it("cannot be broken out of by text from the log", async () => {
    const night = await fixtureNight();
    const hostile = `</script><script>alert("x")</script>`;
    const [first, ...rest] = night.sources;
    if (first === undefined) throw new Error("the fixture has no sources");
    const page = morningPage({ ...night, sources: [{ ...first, id: hostile, outcome: "blocked", quote: hostile }, ...rest], needs: [{ source: hostile, text: hostile, url: null }] }, PARTS);

    expect(page).not.toContain(hostile);
    expect(page.match(/<\/script>/g)).toHaveLength(2);
  });

  it("is one file that loads nothing from elsewhere", async () => {
    const dir = await mkdtemp(join(tmpdir(), "report-"));
    const lines = await readLogLines(LOG_DIR);
    await writeFile(join(dir, "2026-12-22.jsonl"), lines.map((l: RunLogLine) => JSON.stringify(l)).join("\n"));
    const path = await writeMorningPage(dir, SHIFT);
    if (path === null) throw new Error("no page was written");
    const page = await readFile(path, "utf8");

    expect(path).toBe(join(dir, `${SHIFT}-morning-report.html`));
    expect(page).not.toMatch(/^import /m);
    expect(page).not.toMatch(/<(script|link|img)[^>]+(src|href)="(https?:|\.|\/)/);
  });

  it("is never written outside the log directory", async () => {
    await expect(writeMorningPage(LOG_DIR, "../../20261222-2300")).rejects.toThrow("invalid shift id");
  });

  it("refuses to letter a character it cannot draw", () => {
    expect(() => lettering("naïve", "x")).toThrow('no lettering for "ï"');
  });
});
