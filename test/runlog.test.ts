import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunLog, runLogDir } from "../src/runlog.ts";
import { isoWithOffset, localDate } from "../src/time.ts";

describe("run log", () => {
  it("appends one JSON line per step to runs/<date>.jsonl", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-runs-"));
    const at = new Date(2026, 11, 21, 2, 30, 0, 5);
    const log = createRunLog({ dir, now: () => at });

    await log({ agent: "gatekeeper", step: "robots", target: "demo", outcome: "allowed", detail: { reason: "404" }, cost_usd: 0 });
    await log({ agent: "night", step: "finish", target: null, outcome: "succeeded", detail: null, cost_usd: 0 });

    const lines = (await readFile(join(dir, "2026-12-21.jsonl"), "utf8")).trimEnd().split("\n").map((l) => JSON.parse(l) as unknown);
    expect(lines).toEqual([
      { timestamp: isoWithOffset(at), agent: "gatekeeper", step: "robots", target: "demo", outcome: "allowed", detail: { reason: "404" }, cost_usd: 0 },
      { timestamp: isoWithOffset(at), agent: "night", step: "finish", target: null, outcome: "succeeded", detail: null, cost_usd: 0 },
    ]);
  });
});

describe("run log directory", () => {
  it("reads RUN_LOG_DIR and falls back to runs/", () => {
    expect(runLogDir({ RUN_LOG_DIR: "runs-dev" })).toBe("runs-dev");
    expect(runLogDir({ RUN_LOG_DIR: "  " })).toBe("runs");
    expect(runLogDir({})).toBe("runs");
  });

  it("is never runs/ under test", () => {
    expect(runLogDir()).not.toBe("runs");
  });
});

describe("time", () => {
  it("formats a local timestamp with its UTC offset", () => {
    const at = new Date(2026, 0, 2, 3, 4, 5, 6);
    expect(localDate(at)).toBe("2026-01-02");
    expect(isoWithOffset(at)).toMatch(/^2026-01-02T03:04:05\.006[+-]\d{2}:\d{2}$/);
    expect(new Date(isoWithOffset(at)).getTime()).toBe(at.getTime());
  });
});
