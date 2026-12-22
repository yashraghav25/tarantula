import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSubagentSessionStore, type SubagentSessionRecord } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SUPERVISOR_ID, callCost, costFromUsage, createVerdictService, parseVerdict, type VerdictService } from "../src/gatekeeper/verdict.ts";
import { CrewModels } from "../src/crew/models.ts";
import { createRunLog, type RunLogLine } from "../src/runlog.ts";
import type { Target } from "../src/targets.ts";

const FAKE_TIRION = join(import.meta.dirname, "fixtures", "fake-tirion.mjs");
const AT = new Date(2026, 11, 21, 2, 0, 0);
const SHA = "c".repeat(64);
const TERMS = "Terms of Use\nYou may not automatically or programmatically extract data from the Services.";

const target: Target = {
  id: "demo",
  kind: "page",
  url: "https://a.example/pricing",
  terms_url: "https://a.example/terms",
  fields: ["model"],
  min_delay_seconds: 10,
};

const forbidden = { verdict: "forbidden", quote: "You may not automatically or programmatically extract data from the Services.", terms_url: target.terms_url };
const answered = (finalText: string) => ({
  exit: 0,
  result: { schema_version: 1, session_id: "sess-1", final_text: finalText, exit_code: 0, exit_classification: "success", usage: { session: { cost_usd: 0.0042 } } },
});
const dropped = { exit: 75, result: { schema_version: 1, exit_code: 75, exit_classification: "connection_lost", error: "provider dropped", usage: { session: { cost_usd: 0.5 } }, model_steps: 0 } };
const refused = { exit: 1, result: { schema_version: 1, exit_code: 1, exit_classification: "failure", error: "no key", usage: {} } };

type Call = { args: string[]; prompt: string; env: Record<string, string | null> };

let dir: string;
let service: VerdictService | undefined;
const hostLocalAppData = process.env.LOCALAPPDATA;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tarantula-verdict-"));
  process.env.DEEPSEEK_API_KEY = "test-deepseek-key";
  process.env.PARENT_ONLY_SECRET = "must-not-leak";
  process.env.LOCALAPPDATA = join(dir, "localappdata");
});

afterEach(() => {
  service?.dispose();
  service = undefined;
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.PARENT_ONLY_SECRET;
  if (hostLocalAppData === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = hostLocalAppData;
});

async function start(responses: object[], models?: CrewModels): Promise<VerdictService> {
  const control = join(dir, "control.json");
  await writeFile(control, JSON.stringify({ responses }));
  service = await createVerdictService({
    ...(models === undefined ? {} : { models }),
    command: process.execPath,
    commandPrefix: [FAKE_TIRION, control],
    settingsPath: join(dir, "crew.toml"),
    tirionHome: join(dir, "state", "tirion-home"),
    stateDir: join(dir, "state"),
    workDir: dir,
    retryDelayMs: 0,
    log: createRunLog({ dir: join(dir, "runs"), now: () => AT }),
  });
  return service;
}

const calls = (): Call[] => {
  const file = join(dir, "control.json.calls.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l) as Call) : [];
};

const logLines = (): RunLogLine[] =>
  readFileSync(join(dir, "runs", "2026-12-21.jsonl"), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l) as RunLogLine);

const ask = (s: VerdictService) => s.verdictFor({ target, termsSha256: SHA, termsText: TERMS });

describe("Tirion terms verdict", () => {
  it("runs Tirion headless in ask mode on a prompt file holding the terms, and parses its verdict", async () => {
    const result = await ask(await start([answered(JSON.stringify(forbidden))]));

    expect(result).toEqual({ verdict: forbidden, cached: false, reason: "the model answered" });
    const [call] = calls();
    expect(call?.args).toEqual([
      "--prompt", `@${join(dir, "state", "verdicts", "prompts", `${SHA}.md`)}`,
      "--mode", "ask", "--format", "result-json", "--prompt-permission-mode", "fail-on-ask", "--timeout", "300",
    ]);
    expect(call?.prompt).toContain(TERMS);
    expect(call?.prompt).toContain(target.url);
  });

  it("gives the crew's Tirion only the crew settings, its own home, the DeepSeek key and LOCALAPPDATA for the sandbox", async () => {
    await ask(await start([answered(JSON.stringify(forbidden))]));

    expect(calls()[0]?.env).toEqual({
      TIRION_SETTINGS_PATH: join(dir, "crew.toml"),
      TIRION_HOME: join(dir, "state", "tirion-home"),
      DEEPSEEK_API_KEY: "test-deepseek-key",
      LOCALAPPDATA: join(dir, "localappdata"),
      PARENT_ONLY_SECRET: null,
    });
  });

  it("logs the call with its session id, outcome and cost", async () => {
    await ask(await start([answered(JSON.stringify(forbidden))]));

    expect(logLines()).toEqual([
      expect.objectContaining({ step: "verdict", target: "demo", outcome: "forbidden", cost_usd: 0.0042, detail: expect.objectContaining({ session_id: "sess-1", attempt: 1 }) }),
    ]);
  });

  it("never sends the same terms text twice", async () => {
    const s = await start([answered(JSON.stringify(forbidden))]);
    await ask(s);
    const second = await ask(s);

    expect(second).toMatchObject({ verdict: forbidden, cached: true });
    expect(calls()).toHaveLength(1);
    expect(logLines()[1]).toMatchObject({ outcome: "forbidden", cost_usd: 0, detail: expect.objectContaining({ cached: true }) });
  });

  it("retries once when the provider dropped (exit 75)", async () => {
    const result = await ask(await start([dropped, answered(JSON.stringify(forbidden))]));

    expect(result.verdict).toEqual(forbidden);
    expect(calls()).toHaveLength(2);
    expect(logLines().map((l) => [l.outcome, l.cost_usd])).toEqual([["provider_dropped", 0], ["forbidden", 0.0042]]);
  });

  it("gives no verdict after a second drop, and tries again another night", async () => {
    const s = await start([dropped]);
    expect((await ask(s)).verdict).toBeNull();
    expect(calls()).toHaveLength(2);
    await ask(s);
    expect(calls()).toHaveLength(4);
  });

  it("gives no verdict on any other failure, without retrying", async () => {
    const result = await ask(await start([refused]));
    expect(result).toMatchObject({ verdict: null, reason: expect.stringMatching(/exited 1 \(failure\): no key/) });
    expect(calls()).toHaveLength(1);
  });

  it.each([
    ["prose", "The terms forbid scraping."],
    ["a fenced object", `\`\`\`json\n${JSON.stringify(forbidden)}\n\`\`\``],
    ["a wrong verdict", JSON.stringify({ ...forbidden, verdict: "maybe" })],
    ["a missing quote", JSON.stringify({ verdict: "allowed", terms_url: target.terms_url })],
  ])("treats %s as no verdict, and does not ask again", async (_label, finalText) => {
    const s = await start([answered(finalText)]);
    expect((await ask(s)).verdict).toBeNull();
    await ask(s);
    expect(calls()).toHaveLength(1);
  });

  it("asks nothing once the shift's model budget is spent", async () => {
    const log = createRunLog({ dir: join(dir, "runs"), now: () => AT });
    const models = await CrewModels.open({ stateFile: join(dir, "models.json"), budgetUsd: 0.006, perCallCapUsd: 0.003, ollamaModel: null, log });
    const s = await start([answered(JSON.stringify(forbidden))], models);
    await ask(s);
    expect(calls()).toHaveLength(1);

    const result = await s.verdictFor({ target, termsSha256: "d".repeat(64), termsText: TERMS });

    expect(result).toMatchObject({ verdict: null, reason: expect.stringMatching(/budget/) });
    expect(calls()).toHaveLength(1);
    expect(logLines().at(-1)).toMatchObject({ step: "verdict", outcome: "budget_reached" });
  });

  it("retries on Ollama after DeepSeek dropped twice in a row", async () => {
    const log = createRunLog({ dir: join(dir, "runs"), now: () => AT });
    const models = await CrewModels.open({ stateFile: join(dir, "models.json"), budgetUsd: 2, perCallCapUsd: 0.25, ollamaModel: "qwen2.5-coder:7b", log });
    const s = await start([dropped, dropped, answered(JSON.stringify(forbidden))], models);
    await ask(s);
    await s.verdictFor({ target, termsSha256: "d".repeat(64), termsText: TERMS });

    expect(calls().map((c) => c.args.slice(10))).toEqual([[], [], ["--build-provider-profile", "crew_ollama", "--build-base-model", "qwen2.5-coder:7b"]]);
    expect(logLines().map((l) => l.step)).toContain("model_switch");
  });

  it("marks sessions a dead crew process left running when it starts", async () => {
    const store = new FileSubagentSessionStore(join(dir, "state", "subagents", "sessions.json"));
    const orphan: SubagentSessionRecord = {
      id: "subagent_session_orphan",
      supervisorId: SUPERVISOR_ID,
      supervisorProcessId: 2_147_483_000,
      task: "Terms verdict for demo",
      profileId: "tirion-terms-verdict",
      profileName: "Tirion terms verdict",
      runtime: "code-agent",
      status: "running",
      createdAt: AT.toISOString(),
      updatedAt: AT.toISOString(),
      startedAt: AT.toISOString(),
      budget: { maxDurationMs: 330_000 },
    };
    await store.save(orphan);

    await start([answered(JSON.stringify(forbidden))]);

    expect((await store.get(orphan.id))?.status).not.toBe("running");
    expect(logLines()[0]).toMatchObject({ step: "sweep_subagents", outcome: "swept" });
  });
});

describe("verdict parsing", () => {
  it("accepts exactly one verdict object", () => {
    expect(parseVerdict(` ${JSON.stringify(forbidden)}\n`)).toEqual(forbidden);
    expect(parseVerdict("{}")).toBeNull();
  });

  it("records 0 when the call failed before the provider answered", () => {
    const usage = { session: { cost_usd: 0.01 } };
    expect(callCost(75, { usage, model_steps: 0 })).toBe(0);
    expect(callCost(1, { usage })).toBe(0);
    expect(callCost(-1, null)).toBe(0);
    expect(callCost(1, { usage, model_steps: 2 })).toBe(0.01);
    expect(callCost(0, { usage })).toBe(0.01);
  });

  it("reads the session cost from Tirion's usage record", () => {
    expect(costFromUsage({ session: { cost_usd: 0.01 }, turn: { cost_usd: 0.002 } })).toBe(0.01);
    expect(costFromUsage({ session: { cost: { total_usd_micros: 2500 } } })).toBe(0.0025);
    expect(costFromUsage({})).toBe(0);
    expect(costFromUsage(undefined)).toBe(0);
  });
});
