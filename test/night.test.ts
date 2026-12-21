import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeIds, runNight, type NightOptions } from "../src/night.ts";
import { createRunLog, type RunLogLine } from "../src/runlog.ts";
import { localDate } from "../src/time.ts";
import { TARGETS, fakeWeb } from "./fixtures/fake-web.ts";

const AT = new Date(2026, 11, 21, 2, 0, 0);
const CHILD = join(import.meta.dirname, "fixtures", "night-child.ts");

function options(dir: string, get: NightOptions["get"]): NightOptions {
  const now = () => AT;
  return { targets: TARGETS, stateDir: join(dir, "state"), approvalsDir: join(dir, "approvals"), log: createRunLog({ dir: join(dir, "runs"), now }), get, now };
}

async function logLines(dir: string): Promise<RunLogLine[]> {
  const text = await readFile(join(dir, "runs", `${localDate(AT)}.jsonl`), "utf8");
  return text.trimEnd().split("\n").map((line) => JSON.parse(line) as RunLogLine);
}

const steps = (lines: RunLogLine[]) => lines.map((l) => `${l.step}:${l.target ?? "-"}`);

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
      "start:-",
      ...TARGETS.flatMap((t) => [`robots:${t.id}`, `terms:${t.id}`, `decide:${t.id}`]),
      "finish:-",
    ]);
    for (const line of lines) expect(line).toMatchObject({ cost_usd: 0, timestamp: expect.stringMatching(/[+-]\d{2}:\d{2}$/) });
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

  it("resumes after the process is killed, without repeating finished steps", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-night-"));
    const child = spawn(process.execPath, [CHILD, dir, AT.toISOString()], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    for (const started = Date.now(); !existsSync(join(dir, "hung")); ) {
      if (child.exitCode !== null || Date.now() - started > 20_000) throw new Error(`child never reached beta's terms: ${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    child.kill("SIGKILL");
    await exited;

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
      "start:-",
      "robots:alpha", "terms:alpha", "decide:alpha", "robots:beta",
      "resume:-",
      "terms:beta", "decide:beta", "robots:gamma", "terms:gamma", "decide:gamma",
      "finish:-",
    ]);
    const resume = lines.find((l) => l.step === "resume");
    expect(resume?.detail).toMatchObject({
      completed: expect.arrayContaining([nodeIds("alpha").decide, nodeIds("beta").robots]),
      next: [nodeIds("beta").terms],
    });
  }, 30_000);
});
