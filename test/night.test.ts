import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileDurableRunStore, FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { nodeIds, runNight, type NightOptions } from "../src/night.ts";
import { createRunLog, type RunLogLine } from "../src/runlog.ts";
import { localDate } from "../src/time.ts";
import { TARGETS, fakeVerdicts, fakeWeb } from "./fixtures/fake-web.ts";

const AT = new Date(2026, 11, 21, 2, 0, 0);
const CHILD = join(import.meta.dirname, "fixtures", "night-child.ts");
const STALE_AFTER_MS = 300;

function options(dir: string, get: NightOptions["get"], verdicts = fakeVerdicts().verdicts): NightOptions {
  const now = () => AT;
  return {
    targets: TARGETS,
    stateDir: join(dir, "state"),
    approvalsDir: join(dir, "approvals"),
    log: createRunLog({ dir: join(dir, "runs"), now }),
    get,
    verdicts,
    now,
    staleAfterMs: STALE_AFTER_MS,
  };
}

async function logLines(dir: string): Promise<RunLogLine[]> {
  const text = await readFile(join(dir, "runs", `${localDate(AT)}.jsonl`), "utf8");
  return text.trimEnd().split("\n").map((line) => JSON.parse(line) as RunLogLine);
}

const steps = (lines: RunLogLine[]) => lines.map((l) => `${l.step}:${l.target ?? "-"}`);
const toolSteps = (lines: RunLogLine[]) => steps(lines).filter((s) => /^(robots|terms|decide):/.test(s));
const allNodes = TARGETS.flatMap((t) => Object.values(nodeIds(t.id)));

const ToolNodeJournalInput = z.object({ protocol: z.literal("omega-workflow-tool-node-journal-step/v1"), nodeId: z.string() });

/** Journal records of the workflow's tool nodes: node id and status. */
async function journalOf(dir: string): Promise<{ nodeId: string; status: string }[]> {
  const records = await new FileOmegaDurableTaskJournalStore(join(dir, "state", "night", "journal.jsonl")).list();
  return records.flatMap((record) => {
    const input = ToolNodeJournalInput.safeParse(record.input);
    return input.success ? [{ nodeId: input.data.nodeId, status: record.status }] : [];
  });
}

async function killChildAt(dir: string, hangPoint: "in-terms" | "after-terms"): Promise<void> {
  const child = spawn(process.execPath, [CHILD, dir, AT.toISOString(), hangPoint], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  for (const started = Date.now(); !existsSync(join(dir, "hung")); ) {
    if (child.exitCode !== null || Date.now() - started > 20_000) throw new Error(`child never reached ${hangPoint}: ${stderr}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  child.kill("SIGKILL");
  await exited;
}

/**
 * Every finished tool call ran exactly once: one journal record per node, and one log line per step.
 * A node killed mid-call (`interrupted`) keeps its `started` record: Omega runs an idempotent tool
 * again in that case and writes nothing more. Every other node's record is `succeeded`.
 */
async function expectNoToolCallRanTwice(dir: string, interrupted?: string): Promise<void> {
  const journal = await journalOf(dir);
  expect(journal.map((r) => r.nodeId).sort()).toEqual([...allNodes].sort());
  for (const record of journal) expect(record.status).toBe(record.nodeId === interrupted ? "started" : "succeeded");
  const ran = toolSteps(await logLines(dir));
  expect(ran).toHaveLength(new Set(ran).size);
  // The verdict node logs through the verdict service, which these tests replace with a stub.
  expect(ran).toHaveLength(TARGETS.length * 3);
}

async function expectOneDurableRun(dir: string): Promise<void> {
  const runs = await new FileDurableRunStore(join(dir, "state", "night", "runs.json")).list();
  expect(runs.map((r) => [r.metadata?.night, r.status])).toEqual([[localDate(AT), "succeeded"]]);
}

describe("night run", () => {
  it("checks robots, fetches terms and decides for every target, logging each step", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-night-"));
    const { get } = fakeWeb({ robots: { "gamma.example": "User-agent: tarantula\nDisallow: /prices\n" } });

    const result = await runNight(options(dir, get));

    expect(result).toMatchObject({ status: "succeeded", resumed: false });
    expect(result.decisions).toMatchObject({
      alpha: { outcome: "needs_approval" },
      beta: { outcome: "needs_approval" },
      gamma: { outcome: "blocked" },
    });
    const lines = await logLines(dir);
    expect(steps(lines)).toEqual([
      "queue:-",
      "start:-",
      ...TARGETS.flatMap((t) => [`robots:${t.id}`, `terms:${t.id}`, `decide:${t.id}`]),
      "finish:-",
    ]);
    for (const line of lines) expect(line).toMatchObject({ cost_usd: 0, timestamp: expect.stringMatching(/[+-]\d{2}:\d{2}$/) });
    await expectOneDurableRun(dir);
    await expectNoToolCallRanTwice(dir);
  });

  it("asks for a verdict between the terms and the decision, but not for a target robots.txt blocks", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-night-"));
    const { get } = fakeWeb({ robots: { "gamma.example": "User-agent: tarantula\nDisallow: /prices\n" } });
    const quote = "Prices may be read by machines.";
    const { verdicts, asked } = fakeVerdicts({
      alpha: { verdict: "forbidden", quote, terms_url: "https://alpha.example/terms" },
      beta: { verdict: "allowed", quote, terms_url: "https://beta.example/terms" },
    });

    const result = await runNight(options(dir, get, verdicts));

    expect(asked).toEqual(["alpha", "beta"]);
    expect(result.decisions).toEqual({
      alpha: { outcome: "blocked", reason: `terms forbid it: "${quote}"` },
      beta: { outcome: "cleared", reason: `the terms allow it: "${quote}" (found word for word in tonight's terms)` },
      gamma: { outcome: "blocked", reason: "robots.txt: robots.txt disallows this URL for our user agent" },
    });
  });

  it("asks for a verdict on terms that changed since an approval, and judges them afresh", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-night-"));
    const quote = "Prices may be read by machines.";
    await mkdir(join(dir, "approvals"), { recursive: true });
    const old = { target_id: "beta", terms_sha256: "c".repeat(64), approved_by: "yash", approved_at: "2026-12-01T09:00:00+05:30" };
    await writeFile(join(dir, "approvals", "beta.json"), JSON.stringify(old));
    const { verdicts, asked } = fakeVerdicts({ beta: { verdict: "allowed", quote, terms_url: "https://beta.example/terms" } });

    const result = await runNight(options(dir, fakeWeb().get, verdicts));

    expect(asked).toEqual(["alpha", "beta", "gamma"]);
    expect(result.decisions.beta).toEqual({ outcome: "cleared", reason: `the terms allow it: "${quote}" (found word for word in tonight's terms)` });
    expect((await logLines(dir)).find((l) => l.step === "terms" && l.target === "beta")?.outcome).toBe("changed");
  });

  it("does nothing the second time the same night", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-night-"));
    await runNight(options(dir, fakeWeb().get));
    const again = fakeWeb();

    const result = await runNight(options(dir, again.get));

    expect(result.status).toBe("already_finished");
    expect(again.requests).toEqual([]);
    expect(steps(await logLines(dir)).at(-1)).toBe("skip:-");
  });

  it("recovers a run killed inside a step and resumes it, without repeating finished steps", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-night-"));
    await killChildAt(dir, "in-terms");

    const resumedWeb = fakeWeb();
    const result = await runNight(options(dir, resumedWeb.get));

    expect(result).toMatchObject({ status: "succeeded", resumed: true });
    expect(Object.keys(result.decisions).sort()).toEqual(["alpha", "beta", "gamma"]);
    expect(resumedWeb.requests.map((r) => r.url)).toEqual([
      "https://beta.example/terms",
      "https://gamma.example/robots.txt",
      "https://gamma.example/terms",
    ]);
    const lines = await logLines(dir);
    expect(steps(lines)).toEqual([
      "queue:-", "start:-",
      "robots:alpha", "terms:alpha", "decide:alpha", "robots:beta",
      "recover:-", "resume:-",
      "terms:beta", "decide:beta", "robots:gamma", "terms:gamma", "decide:gamma",
      "finish:-",
    ]);
    expect(lines.find((l) => l.step === "resume")?.detail).toMatchObject({
      completed: expect.arrayContaining([nodeIds("alpha").decide, nodeIds("beta").robots]),
      next: [nodeIds("beta").terms],
    });
    await expectOneDurableRun(dir);
    await expectNoToolCallRanTwice(dir, nodeIds("beta").terms);
  }, 30_000);

  it("replays a step that finished just before the kill from the journal instead of running it again", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-night-"));
    await killChildAt(dir, "after-terms");
    expect(await journalOf(dir)).toContainEqual({ nodeId: nodeIds("beta").terms, status: "succeeded" });

    const resumedWeb = fakeWeb();
    const result = await runNight(options(dir, resumedWeb.get));

    expect(result).toMatchObject({ status: "succeeded", resumed: true });
    expect(resumedWeb.requests.map((r) => r.url)).toEqual(["https://gamma.example/robots.txt", "https://gamma.example/terms"]);
    const lines = await logLines(dir);
    expect(steps(lines)).toEqual([
      "queue:-", "start:-",
      "robots:alpha", "terms:alpha", "decide:alpha", "robots:beta", "terms:beta",
      "recover:-", "resume:-",
      "decide:beta", "robots:gamma", "terms:gamma", "decide:gamma",
      "finish:-",
    ]);
    // The checkpoint still said beta's terms were next: only the journal kept them from running again.
    expect(lines.find((l) => l.step === "resume")?.detail).toMatchObject({ next: [nodeIds("beta").terms] });
    await expectOneDurableRun(dir);
    await expectNoToolCallRanTwice(dir);
  }, 30_000);
});
