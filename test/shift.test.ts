import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RunLogLine } from "../src/runlog.ts";
import { runShift } from "../src/shift/durable.ts";
import { recorded, shiftWorld } from "./fixtures/shift-world.ts";

const CHILD = join(import.meta.dirname, "fixtures", "shift-child.ts");
/** The real round interval. The shift runs on a simulated clock, so waiting for a round costs nothing. */
const ROUND_INTERVAL_MS = 45 * 60_000;

function logLines(dir: string): RunLogLine[] {
  const runs = join(dir, "runs");
  return readdirSync(runs).flatMap((file) => readFileSync(join(runs, file), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l) as RunLogLine));
}

const steps = (lines: RunLogLine[], agent: string) => lines.filter((l) => l.agent === agent).map((l) => `${l.step}:${l.target ?? "-"}:${l.outcome}`);

describe("the shift", () => {
  it("runs the Gatekeeper, builds the missing extractor, keeps every cleared target each round, and commits the data", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 2, heartbeatMs: 50 }));

    expect(result).toMatchObject({ status: "succeeded", resumed: false });
    expect(result.summary).toMatchObject({ cleared: ["alpha", "beta"], rounds: 2, builds: { "beta:new": "merged" }, morning_report: [] });
    expect(result.summary?.data).toMatch(/^merged/);
    const lines = logLines(dir);
    expect(steps(lines, "keeper").filter((s) => s.startsWith("round:"))).toEqual([
      "round:alpha:changed", "round:beta:changed",
      "round:alpha:quiet", "round:beta:quiet",
    ]);
    expect(steps(lines, "shift").filter((s) => s.startsWith("round:-"))).toEqual(["round:-:done", "round:-:quiet"]);
    expect(lines.some((l) => l.step === "heartbeat" && l.outcome === "alive")).toBe(true);
    // gamma was not cleared: never fetched. One fixture fetch for beta, then two rounds of two targets.
    expect(recorded<string>(dir, "requests.jsonl").filter((u) => u.includes("gamma"))).toEqual([]);
    expect(recorded<string>(dir, "requests.jsonl")).toHaveLength(5);
    expect(recorded<string>(dir, "gh.jsonl")).toEqual(["pr create", "pr merge", "pr create", "pr merge"]);
    const data = readFileSync(join(dir, "state", "data", "alpha", readdirSync(join(dir, "state", "data", "alpha"))[0] ?? ""), "utf8");
    expect(data.trimEnd().split("\n")).toHaveLength(2);
  }, 60_000);

  it("hands a broken extractor to the Builder once, and sends a second breakage to the morning report", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    // Request 1 is beta's fixture, 2-3 round 0; alpha breaks from round 1 on.
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, alphaFrom: { at: 4, kind: "broken" } }));

    expect(result.summary?.builds).toEqual({ "beta:new": "merged", "alpha:repair": "merged" });
    expect(result.summary?.morning_report).toEqual([expect.stringMatching(/^alpha: broke again after tonight's repair attempt \(extractor_exception/)]);
    const lines = logLines(dir);
    expect(steps(lines, "keeper").filter((s) => s.startsWith("round:alpha"))).toEqual(["round:alpha:changed", "round:alpha:breakage", "round:alpha:breakage"]);
    expect(recorded<string>(dir, "tirion.jsonl")).toHaveLength(2);
    expect(steps(lines, "shift")).toContain("report:alpha:for_morning_report");
  }, 60_000);

  it("stops a target that refuses us, without a repair or another request", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, alphaFrom: { at: 4, kind: "refused" } }));

    expect(result.summary?.builds).toEqual({ "beta:new": "merged" });
    expect(result.summary?.morning_report).toEqual([expect.stringMatching(/^alpha: refused us \(.*403.*\); not fetched again this shift$/)]);
    expect(recorded<string>(dir, "requests.jsonl").filter((u) => u.includes("alpha"))).toHaveLength(2);
  }, 60_000);

  it("does nothing when tonight's shift already finished", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const world = await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 1 });
    await runShift(world);
    const before = recorded<string>(dir, "requests.jsonl").length;
    expect((await runShift(world)).status).toBe("already_finished");
    expect(recorded<string>(dir, "requests.jsonl")).toHaveLength(before);
  }, 60_000);

  it("resumes mid-shift after a kill without repeating a fetch, a Tirion call, a PR or a merge", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    // The child and the resumed shift each start their own simulated clock at the real time.
    const interval = ROUND_INTERVAL_MS;
    // Requests: 1 beta fixture, 2-3 round 0, 4 = alpha in round 1 (hangs).
    const child = spawn(process.execPath, [CHILD, dir, String(interval), "3", "4"], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    for (const started = Date.now(); !existsSync(join(dir, "hung")); ) {
      if (child.exitCode !== null || Date.now() - started > 40_000) throw new Error(`the shift never reached round 1: ${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    child.kill("SIGKILL");
    await exited;
    const stepsBefore = recorded<string>(dir, "steps.jsonl");

    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: interval, rounds: 3 }));

    expect(result).toMatchObject({ status: "succeeded", resumed: true });
    expect(result.summary).toMatchObject({ rounds: 3, builds: { "beta:new": "merged" } });
    const urls = recorded<string>(dir, "requests.jsonl");
    // Each finished fetch happened once; only the one in flight at the kill was made again.
    expect(urls).toEqual([
      "https://beta.example/prices",
      "https://alpha.example/prices", "https://beta.example/prices",
      "https://alpha.example/prices",
      "https://alpha.example/prices", "https://beta.example/prices",
      "https://alpha.example/prices", "https://beta.example/prices",
    ]);
    expect(recorded<string>(dir, "tirion.jsonl")).toHaveLength(1);
    expect(recorded<string>(dir, "gh.jsonl")).toEqual(["pr create", "pr merge", "pr create", "pr merge"]);
    // No journaled step that finished before the kill ran again after it.
    const stepsAfter = recorded<string>(dir, "steps.jsonl").slice(stepsBefore.length);
    const rerun = stepsAfter.filter((key) => stepsBefore.includes(key));
    expect(rerun).toEqual([expect.stringMatching(/^keeper:\d{8}-\d{4}-r001:alpha:fetch$/)]);
    const lines = logLines(dir);
    expect(lines.map((l) => l.step)).toEqual(expect.arrayContaining(["recover", "resume"]));
  }, 90_000);
});
