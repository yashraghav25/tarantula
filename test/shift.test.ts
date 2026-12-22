import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeLastDecision } from "../src/gatekeeper/decisions.ts";
import { nodeIds, runNight } from "../src/night.ts";
import type { RunLogLine } from "../src/runlog.ts";
import { isoWithOffset } from "../src/time.ts";
import { runShift } from "../src/shift/durable.ts";
import { NO_NEW_BUILD_MS } from "../src/shift/run.ts";
import { fakeVerdicts, fakeWeb } from "./fixtures/fake-web.ts";
import { recorded, shiftWorld, type BuildRecord, type WorldOptions } from "./fixtures/shift-world.ts";

const CHILD = join(import.meta.dirname, "fixtures", "shift-child.ts");
const MIN = 60_000;
/** The real round interval. The shift runs on a simulated clock, so waiting for a round costs nothing. */
const ROUND_INTERVAL_MS = 45 * MIN;

function logLines(dir: string): RunLogLine[] {
  const runs = join(dir, "runs");
  return readdirSync(runs).filter((file) => file.endsWith(".jsonl")).flatMap((file) => readFileSync(join(runs, file), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l) as RunLogLine));
}

const steps = (lines: RunLogLine[], agent: string) => lines.filter((l) => l.agent === agent).map((l) => `${l.step}:${l.target ?? "-"}:${l.outcome}`);
const missed = (lines: RunLogLine[]) => lines.filter((l) => l.step === "round" && l.outcome === "missed");
const prices = (...ids: string[]) => ids.map((id) => `https://${id}.example/prices`);

/**
 * The real Gatekeeper pass (runNight) on a fake web and fake verdicts: alpha and beta allowed, gamma refused by
 * robots.txt. `fails(nodeId, calls)` makes the step that just finished fail the pass (calls counts that node's finishes).
 */
function realGate(dir: string, fails: (nodeId: string, calls: number) => boolean) {
  const web = fakeWeb({ robots: { "gamma.example": "User-agent: *\nDisallow: /\n" } });
  const quote = "Prices may be read by machines.";
  const allowed = (id: string) => ({ verdict: "allowed" as const, quote, terms_url: `https://${id}.example/terms` });
  const { verdicts } = fakeVerdicts({ alpha: allowed("alpha"), beta: allowed("beta") });
  const finished = new Map<string, number>();
  const onStepFinished = async (nodeId: string) => {
    finished.set(nodeId, (finished.get(nodeId) ?? 0) + 1);
    if (fails(nodeId, finished.get(nodeId) ?? 0)) throw new Error("the step broke");
  };
  const run: NonNullable<WorldOptions["gatekeeper"]> = async ({ plan, targets, stateDir, log }) => {
    const night = await runNight({ targets, stateDir, approvalsDir: join(dir, "approvals"), log, get: web.get, verdicts, now: () => new Date(plan.startedAt), onStepFinished });
    return night.status;
  };
  return { run, urls: () => web.requests.map((r) => r.url) };
}

/** Runs a shift in a child process until it hangs where the options say, then kills it. */
async function killChildWhenHung(dir: string, options: Omit<WorldOptions, "onHang">): Promise<void> {
  const child = spawn(process.execPath, [CHILD, dir, JSON.stringify(options)], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  for (const started = Date.now(); !existsSync(join(dir, "hung")); ) {
    if (child.exitCode !== null || Date.now() - started > 60_000) throw new Error(`the shift never reached the hang: ${stderr}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  child.kill("SIGKILL");
  await exited;
}

describe("the shift", () => {
  it("runs round 0 at once, builds the missing extractor before the next round, keeps every cleared target each round, and commits the data", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, heartbeatMs: 50 }));

    expect(result).toMatchObject({ status: "succeeded", resumed: false });
    expect(result.summary).toMatchObject({ cleared: ["alpha", "beta"], rounds: 3, builds: { "beta:new": "merged" }, morning_report: [] });
    expect(result.summary?.data).toMatch(/^merged/);
    const lines = logLines(dir);
    expect(steps(lines, "keeper").filter((s) => s.startsWith("round:"))).toEqual([
      "round:alpha:changed",
      "round:alpha:quiet", "round:beta:changed",
      "round:alpha:quiet", "round:beta:quiet",
    ]);
    expect(steps(lines, "shift").filter((s) => s.startsWith("round:-"))).toEqual(["round:-:done", "round:-:done", "round:-:quiet"]);
    expect(lines.some((l) => l.step === "heartbeat" && l.outcome === "alive")).toBe(true);
    // gamma was not cleared: never fetched. Round 0 (alpha only), beta's fixture, then two rounds of two targets.
    expect(recorded<string>(dir, "requests.jsonl")).toEqual(prices("alpha", "beta", "alpha", "beta", "alpha", "beta"));
    expect(recorded<string>(dir, "gh.jsonl")).toEqual(["pr create", "pr merge", "pr create", "pr merge"]);
    const data = readFileSync(join(dir, "state", "data", "alpha", readdirSync(join(dir, "state", "data", "alpha"))[0] ?? ""), "utf8");
    expect(data.trimEnd().split("\n")).toHaveLength(2);
    // After the data PR, the morning report is written next to the run log.
    const report = readFileSync(join(dir, "runs", `${result.plan?.id ?? ""}-morning-report.md`), "utf8");
    expect(report).toContain("It checked 3 sources: 2 cleared, 1 refused by robots.txt or their terms, 0 skipped.");
    expect(report).toContain("The Builder finished 1 build and merged 1.");
    expect(report).toContain("## Built tonight\n\n- beta: [PR #1](https://github.example/pr/1), first try");
    expect(lines.at(-1)).toMatchObject({ step: "morning_report", outcome: "written" });
  }, 60_000);

  it("hands a broken extractor to the Builder once, and sends a second breakage to the morning report", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    // Request 1 is alpha in round 0, 2 beta's fixture; alpha breaks from round 1 on.
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, alphaFrom: { at: 3, kind: "broken" } }));

    expect(result.summary?.builds).toEqual({ "beta:new": "merged", "alpha:repair": "merged" });
    expect(result.summary?.morning_report).toEqual([expect.stringMatching(/^alpha: broke again after tonight's repair attempt \(extractor_exception/)]);
    const lines = logLines(dir);
    expect(steps(lines, "keeper").filter((s) => s.startsWith("round:alpha"))).toEqual(["round:alpha:changed", "round:alpha:breakage", "round:alpha:breakage"]);
    expect(recorded<string>(dir, "tirion.jsonl")).toHaveLength(2);
    expect(steps(lines, "shift")).toContain("report:alpha:for_morning_report");
  }, 60_000);

  it.each([
    ["never returns", "export function extract() { for (;;) { /* never returns */ } }\n", /TimeoutError: extract did not finish/],
    ["throws on import", 'throw new RangeError("broken at import");\nexport const extract = () => [];\n', /RangeError: broken at import/],
  ])("goes on after an extractor that %s: a breakage, repaired, and the next round collects", async (_label, code, message) => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, alphaExtractor: code, extractTimeoutMs: 1_000 }));

    expect(result.status).toBe("succeeded");
    expect(result.summary).toMatchObject({ rounds: 3, builds: { "beta:new": "merged", "alpha:repair": "merged" }, morning_report: [] });
    const alpha = logLines(dir).filter((l) => l.agent === "keeper" && l.step === "round" && l.target === "alpha");
    expect(alpha.map((l) => l.outcome)).toEqual(["breakage", "changed", "quiet"]);
    expect(alpha[0]?.detail).toMatchObject({ breakage: "extractor_exception", message: expect.stringMatching(message) });
  }, 60_000);

  it("builds nothing more once a build ends with budget_reached, reports the targets not built in one line, and keeps collecting", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    // $0.20 is less than one build's $0.25 cap: beta's build is refused. Request 3 is alpha in round 1, broken.
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, targetsToBuild: 3, budgetUsd: 0.2, alphaFrom: { at: 3, kind: "broken" } }));

    expect(result.status).toBe("succeeded");
    expect(result.summary).toMatchObject({ rounds: 3, builds: { "beta:new": "budget_reached" } });
    expect(result.summary?.morning_report).toEqual([
      expect.stringMatching(/^beta: new extractor budget_reached/),
      "builder: the shift's model budget is spent, so no more extractors are built this shift (first try or repair); not built: t02, t03",
      expect.stringMatching(/^alpha: broke \(extractor_exception: .*\); no repair: the shift's model budget is spent; not kept again this shift$/),
    ]);
    // No fixture for t02 or t03, no Tirion call, no worktree; alpha's rounds went on until it broke.
    expect(recorded<string>(dir, "requests.jsonl")).toEqual(prices("alpha", "beta", "alpha"));
    expect(recorded<string>(dir, "tirion.jsonl")).toEqual([]);
    expect(steps(logLines(dir), "shift").filter((s) => s.startsWith("round:-"))).toEqual(["round:-:done", "round:-:done", "round:-:done"]);
  }, 60_000);

  it("replays the end of building after a kill: the same targets reported once, and still no build", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    // Requests: 1 alpha in round 0, 2 beta's fixture (its build is refused), 3 alpha in round 1 (hangs).
    const world = { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, targetsToBuild: 3, budgetUsd: 0.2 };
    await killChildWhenHung(dir, { ...world, hangOnRequest: 3 });

    const result = await runShift(await shiftWorld(dir, world));

    expect(result).toMatchObject({ status: "succeeded", resumed: true, summary: { rounds: 3, builds: { "beta:new": "budget_reached" } } });
    expect(recorded<string>(dir, "requests.jsonl")).toEqual(prices("alpha", "beta", "alpha", "alpha", "alpha"));
    expect(recorded<string>(dir, "tirion.jsonl")).toEqual([]);
    const budgetLines = logLines(dir).filter((l) => l.outcome === "for_morning_report" && l.target === "builder");
    expect(budgetLines.map((l) => l.detail)).toEqual([{ why: expect.stringMatching(/not built: t02, t03$/) }]);
  }, 120_000);

  it("runs a failed Gatekeeper pass once more, resuming it without fetching anything twice", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const gate = realGate(dir, (nodeId, calls) => nodeId === nodeIds("beta").terms && calls === 1);
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 1, gatekeeper: gate.run }));

    expect(result.status).toBe("succeeded");
    expect(result.summary).toMatchObject({ cleared: ["alpha", "beta"], builds: { "beta:new": "merged" }, morning_report: [] });
    const lines = logLines(dir);
    expect(steps(lines, "shift").filter((s) => s.startsWith("gatekeeper:"))).toEqual(["gatekeeper:-:retry", "gatekeeper:-:succeeded"]);
    const finishes = lines.filter((l) => l.agent === "night" && l.step === "finish");
    expect(finishes.map((l) => [l.outcome, (l.detail as { reason: string | null }).reason])).toEqual([["failed", "the step broke"], ["succeeded", null]]);
    expect(gate.urls()).toHaveLength(new Set(gate.urls()).size);
    expect(gate.urls()).toContain("https://gamma.example/terms");
  }, 60_000);

  it("goes on with the targets cleared so far when the Gatekeeper pass fails twice, and names the targets with no decision tonight", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    // gamma was cleared on an older night: that decision must not count tonight.
    await writeLastDecision(join(dir, "state"), { target_id: "gamma", night: "2026-01-01", decided_at: "2026-01-01T02:00:00+05:30", outcome: "cleared", reason: "old", terms_url: "https://gamma.example/terms", terms_sha256: "b".repeat(64), verdict: null, effective_verdict: null, quote_verified: null });
    const gate = realGate(dir, (nodeId) => nodeId === nodeIds("beta").verdict);
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 2, gatekeeper: gate.run }));

    expect(result.status).toBe("succeeded");
    expect(result.summary).toMatchObject({ cleared: ["alpha"], rounds: 2, builds: {} });
    expect(result.summary?.morning_report).toEqual(["gatekeeper: the Gatekeeper pass failed twice, so these targets have no decision tonight and are not collected: beta, gamma"]);
    const lines = logLines(dir);
    expect(steps(lines, "shift").filter((s) => s.startsWith("gatekeeper:"))).toEqual(["gatekeeper:-:retry", "gatekeeper:-:failed"]);
    expect(lines.filter((l) => l.agent === "night" && l.step === "finish").map((l) => l.outcome)).toEqual(["failed", "failed"]);
    expect(steps(lines, "keeper").filter((s) => s.startsWith("round:"))).toEqual(["round:alpha:changed", "round:alpha:quiet"]);
    expect(gate.urls()).toHaveLength(new Set(gate.urls()).size);
    expect(gate.urls().some((u) => u.includes("gamma"))).toBe(false);
  }, 60_000);

  it("treats a package missing from node_modules as the crew's setup: no repair, tried again each round, one report line", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const alphaExtractor = 'import { z } from "tarantula-no-such-package";\nexport const extract = () => [z];\n';
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, alphaExtractor }));

    expect(result.status).toBe("succeeded");
    expect(result.summary).toMatchObject({ rounds: 3, builds: { "beta:new": "merged" } });
    expect(result.summary?.morning_report).toEqual([
      expect.stringMatching(/^setup: extractors could not run because of the crew's setup, not a broken extractor \(first seen for alpha\): Cannot find package 'tarantula-no-such-package'.*; no repair was started$/),
    ]);
    const lines = logLines(dir);
    expect(steps(lines, "keeper").filter((s) => s.startsWith("round:alpha"))).toEqual(["round:alpha:setup_error", "round:alpha:setup_error", "round:alpha:setup_error"]);
    expect(recorded<string>(dir, "requests.jsonl").filter((u) => u.includes("alpha"))).toHaveLength(3);
    expect(recorded<string>(dir, "tirion.jsonl")).toHaveLength(1);
    expect(lines.filter((l) => l.outcome === "for_morning_report")).toHaveLength(1);
  }, 60_000);

  it("skips builds while the checkout lacks zod or vitest, with one report line, and keeps collecting", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, packagesReady: false, alphaFrom: { at: 2, kind: "broken" } }));

    expect(result.status).toBe("succeeded");
    expect(result.summary).toMatchObject({ rounds: 3, builds: {} });
    const setupLine = "setup: builds skipped: the checkout's node_modules lacks zod, vitest (run npm install)";
    expect(result.summary?.morning_report).toEqual([setupLine, "beta: no extractor: builds were skipped because of the crew's setup"]);
    const lines = logLines(dir);
    // No fixture for beta, no Tirion call, no repair of the broken alpha; every round still fetched alpha.
    expect(recorded<string>(dir, "requests.jsonl")).toEqual(prices("alpha", "alpha", "alpha"));
    expect(recorded<string>(dir, "tirion.jsonl")).toEqual([]);
    expect(steps(lines, "shift").filter((s) => s.startsWith("setup:"))).toEqual(expect.arrayContaining(["setup:-:builds_skipped", "setup:alpha:repair_skipped"]));
    expect(lines.filter((l) => l.outcome === "for_morning_report" && l.target === "setup")).toHaveLength(1);
  }, 60_000);

  it("fast-forwards main again before the next round when it failed after a merge, so the merged extractor is collected", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, fetchFailures: 1 }));

    expect(result.status).toBe("succeeded");
    expect(result.summary).toMatchObject({ rounds: 3, builds: { "beta:new": "merged" }, morning_report: [] });
    const lines = logLines(dir);
    expect(lines.find((l) => l.agent === "builder" && l.step === "build")?.detail).toMatchObject({ main_updated: false });
    expect(steps(lines, "shift").filter((s) => s.startsWith("main:"))).toEqual(["main:-:updated"]);
    // Round 0 (alpha), beta's fixture, then beta in both later rounds.
    expect(recorded<string>(dir, "requests.jsonl")).toEqual(prices("alpha", "beta", "alpha", "beta", "alpha", "beta"));
    expect(recorded<boolean>(dir, "fetches.jsonl")).toEqual([false, true, true]);
  }, 60_000);

  it("tries again before every round while main stays behind, and reports it once", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, fetchFailures: 99 }));

    expect(result.status).toBe("succeeded");
    expect(result.summary?.morning_report).toEqual(["main: local main never caught up with GitHub after a merge, so extractors merged tonight were not collected; run git pull"]);
    expect(steps(logLines(dir), "shift").filter((s) => s.startsWith("main:"))).toEqual(["main:-:behind", "main:-:behind"]);
    expect(recorded<string>(dir, "requests.jsonl")).toEqual(prices("alpha", "beta", "alpha", "alpha"));
  }, 60_000);

  it("replays the fast-forward of main after a kill instead of running it again", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    // Requests: 1 alpha in round 0, 2 beta's fixture (its merge's fetch fails), 3 alpha in round 1 (hangs), after main caught up.
    const world = { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, fetchFailures: 1 };
    await killChildWhenHung(dir, { ...world, hangOnRequest: 3 });
    const stepsBefore = recorded<string>(dir, "steps.jsonl");
    expect(recorded<boolean>(dir, "fetches.jsonl")).toEqual([false, true]);

    const result = await runShift(await shiftWorld(dir, world));

    expect(result).toMatchObject({ status: "succeeded", resumed: true, summary: { rounds: 3, builds: { "beta:new": "merged" } } });
    // The one more fetch is the data PR's, at the end.
    expect(recorded<boolean>(dir, "fetches.jsonl")).toEqual([false, true, true]);
    expect(recorded<string>(dir, "requests.jsonl")).toEqual(prices("alpha", "beta", "alpha", "alpha", "beta", "alpha", "beta"));
    const stepsAfter = recorded<string>(dir, "steps.jsonl").slice(stepsBefore.length);
    expect(stepsBefore.filter((key) => key.startsWith("main:"))).toHaveLength(1);
    expect(stepsAfter.filter((key) => stepsBefore.includes(key))).toEqual([expect.stringMatching(/^keeper:\d{8}-\d{4}-r001:alpha:fetch$/)]);
  }, 120_000);

  it("reports a build that failed before a kill once, and the kill and the resume in local time", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    // Requests: 1 alpha in round 0, 2 beta's fixture (its build fails), 3 alpha in round 1 (hangs).
    const world = { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, failBuilds: true };
    await killChildWhenHung(dir, { ...world, hangOnRequest: 3 });

    const result = await runShift(await shiftWorld(dir, world));

    expect(result).toMatchObject({ status: "succeeded", resumed: true, summary: { builds: { "beta:new": "failed" } } });
    const lines = logLines(dir);
    expect(lines.filter((l) => l.agent === "builder" && l.step === "build")).toHaveLength(1);
    const report = readFileSync(join(dir, "runs", `${result.plan?.id ?? ""}-morning-report.md`), "utf8");
    expect(report).toContain("The Builder finished 1 build and merged 0.");
    expect(report.match(/^- beta: the new extractor build failed/gm)).toHaveLength(1);
    const recover = lines.find((l) => l.agent === "shift" && l.step === "recover");
    const resume = lines.find((l) => l.agent === "shift" && l.step === "resume");
    const lastSeen = isoWithOffset(new Date((recover?.detail as { last_heartbeat: string }).last_heartbeat));
    const clock = (stamp: string) => `${stamp.slice(0, 10)} ${stamp.slice(11, 16)}`;
    expect(report).toContain(`killed after it was last seen alive at ${clock(lastSeen)} and resumed at ${clock(resume?.timestamp ?? "")}:`);
  }, 120_000);

  it("stops a target that refuses us, without a repair or another request", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, alphaFrom: { at: 3, kind: "refused" } }));

    expect(result.summary?.builds).toEqual({ "beta:new": "merged" });
    expect(result.summary?.morning_report).toEqual([expect.stringMatching(/^alpha: refused us \(.*403.*\); not fetched again this shift$/)]);
    expect(recorded<string>(dir, "requests.jsonl").filter((u) => u.includes("alpha"))).toHaveLength(2);
  }, 60_000);

  it("collects a daily target in the first round after its extractor is on main, and not again that shift", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, daily: ["beta"] }));

    expect(result.summary).toMatchObject({ rounds: 3, builds: { "beta:new": "merged" }, morning_report: [] });
    const lines = logLines(dir);
    expect(steps(lines, "keeper").filter((s) => s.startsWith("round:beta"))).toEqual(["round:beta:changed"]);
    // Round 0 (alpha), beta's fixture, round 1 (alpha, beta), round 2 (alpha only).
    expect(recorded<string>(dir, "requests.jsonl")).toEqual(prices("alpha", "beta", "alpha", "beta", "alpha"));
    const rounds = lines.filter((l) => l.agent === "shift" && l.step === "round");
    expect(rounds.map((l) => l.outcome)).toEqual(["done", "done", "quiet"]);
    expect(rounds[2]?.detail).toMatchObject({ targets: { alpha: "quiet", beta: "daily_done" } });
  }, 60_000);

  it("does nothing when tonight's shift already finished", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const world = await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 1 });
    await runShift(world);
    const before = recorded<string>(dir, "requests.jsonl").length;
    expect((await runShift(world)).status).toBe("already_finished");
    expect(recorded<string>(dir, "requests.jsonl")).toHaveLength(before);
  }, 60_000);

  it("shares the night between 12 six-minute builds and the rounds, and misses no round", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 4, targetsToBuild: 12, buildMs: 6 * MIN }));

    expect(result.status).toBe("succeeded");
    expect(result.summary?.rounds).toBe(4);
    expect(Object.values(result.summary?.builds ?? {})).toEqual(Array.from({ length: 12 }, () => "merged"));
    expect(result.summary?.morning_report).toEqual([]);
    const lines = logLines(dir);
    expect(missed(lines)).toEqual([]);
    expect(steps(lines, "shift").filter((s) => s.startsWith("round:-"))).toHaveLength(4);
    // Builds run back to back in targets.yaml order; rounds take no simulated time and never cut a build short.
    const builds = recorded<BuildRecord>(dir, "builds.jsonl");
    const start = Date.parse(result.plan?.startedAt ?? "");
    expect(builds.map((b) => b.target)).toEqual(["beta", "t02", "t03", "t04", "t05", "t06", "t07", "t08", "t09", "t10", "t11", "t12"]);
    expect(builds.map((b) => (b.at - start) / MIN)).toEqual([0, 6, 12, 18, 24, 30, 36, 42, 48, 54, 60, 66]);
    // Round 1, due at 45 min while t08 was building, ran when it ended at 48 with the 9 targets built by then.
    const rounds = steps(lines, "keeper").filter((s) => s.startsWith("round:"));
    expect(rounds).toHaveLength(1 + 9 + 13 + 13);
  }, 240_000);

  it("starts no build, first try or repair, in the last 40 minutes, and reports each target it did not reach once", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    // 90 minutes: builds from 0 to 42, round 1 at 48, one more build at 48; none may start from 50 on.
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 2, targetsToBuild: 12, buildMs: 6 * MIN }));

    const builds = recorded<BuildRecord>(dir, "builds.jsonl");
    const cutoff = Date.parse(result.plan?.endsAt ?? "") - NO_NEW_BUILD_MS;
    expect(builds).toHaveLength(9);
    for (const build of builds) expect(build.at).toBeLessThan(cutoff);
    const unreached = ["t10", "t11", "t12"];
    expect(result.summary?.morning_report).toEqual(unreached.map((id) => `${id}: no extractor: the shift had no time left to build one (no build starts in the last 40 minutes)`));
    const reports = logLines(dir).filter((l) => l.outcome === "for_morning_report").map((l) => l.target);
    expect(reports).toEqual(unreached);
    expect(missed(logLines(dir))).toEqual([]);
  }, 240_000);

  it("starts no repair in the last 40 minutes, and stops the broken target instead", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    // 75 minutes: round 1 at 45 is within the last 40 minutes. Request 3 is alpha in round 1.
    const result = await runShift(await shiftWorld(dir, { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 2, hours: 1.25, alphaFrom: { at: 3, kind: "broken" } }));

    expect(result.summary?.builds).toEqual({ "beta:new": "merged" });
    expect(result.summary?.morning_report).toEqual([expect.stringMatching(/^alpha: broke in the last 40 minutes \(extractor_exception: .*\); no repair started, not kept again this shift$/)]);
    expect(recorded<string>(dir, "tirion.jsonl")).toHaveLength(1);
  }, 60_000);

  it("resumes after a kill between a build and a round without repeating a fetch, a Tirion call, a PR or a merge", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    // The child and the resumed shift each start their own simulated clock at the real time.
    // Requests: 1 alpha in round 0, 2 beta's fixture; beta's 50-minute build ends after round 1 came due,
    // and round 1 starts at once: 3 = alpha in round 1 (hangs).
    const world = { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, buildMs: 50 * MIN };
    await killChildWhenHung(dir, { ...world, hangOnRequest: 3 });
    const stepsBefore = recorded<string>(dir, "steps.jsonl");

    const result = await runShift(await shiftWorld(dir, world));

    expect(result).toMatchObject({ status: "succeeded", resumed: true });
    expect(result.summary).toMatchObject({ rounds: 3, builds: { "beta:new": "merged" } });
    // Each finished fetch happened once; only the one in flight at the kill was made again.
    expect(recorded<string>(dir, "requests.jsonl")).toEqual(prices("alpha", "beta", "alpha", "alpha", "beta", "alpha", "beta"));
    expect(recorded<string>(dir, "tirion.jsonl")).toHaveLength(1);
    expect(recorded<string>(dir, "gh.jsonl")).toEqual(["pr create", "pr merge", "pr create", "pr merge"]);
    // No journaled step that finished before the kill ran again after it.
    const stepsAfter = recorded<string>(dir, "steps.jsonl").slice(stepsBefore.length);
    expect(stepsAfter.filter((key) => stepsBefore.includes(key))).toEqual([expect.stringMatching(/^keeper:\d{8}-\d{4}-r001:alpha:fetch$/)]);
    const lines = logLines(dir);
    expect(missed(lines)).toEqual([]);
    expect(lines.map((l) => l.step)).toEqual(expect.arrayContaining(["recover", "resume"]));
  }, 120_000);

  it("resumes after a kill in the middle of a build, continuing that build's session and repeating nothing else", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-shift-"));
    // Requests: 1 alpha in round 0, 2 beta's fixture, 3 t02's fixture; Tirion call 2 (t02) hangs.
    const world = { roundIntervalMs: ROUND_INTERVAL_MS, rounds: 3, targetsToBuild: 3, buildMs: 6 * MIN };
    await killChildWhenHung(dir, { ...world, hangOnBuild: 2 });
    const stepsBefore = recorded<string>(dir, "steps.jsonl");

    const result = await runShift(await shiftWorld(dir, world));

    expect(result).toMatchObject({ status: "succeeded", resumed: true });
    expect(result.summary).toMatchObject({ rounds: 3, builds: { "beta:new": "merged", "t02:new": "merged", "t03:new": "merged" } });
    const each = ["alpha", "beta", "t02", "t03"];
    expect(recorded<string>(dir, "requests.jsonl")).toEqual(prices("alpha", "beta", "t02", "t03", ...each, ...each));
    const builds = recorded<BuildRecord>(dir, "builds.jsonl");
    expect(builds.map((b) => [b.target, b.continuing])).toEqual([["beta", false], ["t02", false], ["t02", true], ["t03", false]]);
    expect(builds[2]?.session).toBe(builds[1]?.session);
    expect(recorded<string>(dir, "gh.jsonl")).toEqual(["pr create", "pr merge", "pr create", "pr merge", "pr create", "pr merge", "pr create", "pr merge"]);
    // Only the Tirion call in flight at the kill ran again.
    const stepsAfter = recorded<string>(dir, "steps.jsonl").slice(stepsBefore.length);
    expect(stepsAfter.filter((key) => stepsBefore.includes(key))).toEqual(["build:t02:new:tirion"]);
    expect(missed(logLines(dir))).toEqual([]);
  }, 120_000);
});
