/**
 * The shift as one Omega durable run (cookbook 40): a FileDurableRunStore under <state>/shift/, submitted
 * once with `submitIfAbsent`, claimed by a DurableRunWorker that recovers it (`recoverStaleAfterMs`) when a
 * killed process left it `running`. The run's agent is driven by a few lines of code, not a model: it calls
 * the one tool, run_shift, which drives the shift (src/shift/run.ts) on journaled steps in a
 * FileOmegaDurableTaskJournalStore, so a recovered shift resumes mid-shift without repeating a side effect.
 *
 * While it runs, a heartbeat line goes to the run log every `heartbeatMs` (10 minutes by default), whatever
 * the shift is doing, so a quiet shift still shows it was alive.
 */
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  DurableRunController,
  DurableRunWorker,
  FileDurableRunStore,
  FileOmegaDurableTaskJournalStore,
  InMemoryTraceSink,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  messageToText,
  tool,
  type AgentSpec,
  type DurableRunRecord,
  type JsonObject,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from "@future-agi/omega-core";
import { z } from "zod";
import { writeMorningPage } from "../report/page.ts";
import type { RunLog } from "../runlog.ts";
import { DEFAULT_HEARTBEAT_MS, ShiftPlanSchema, type ShiftPlan } from "./plan.ts";
import { driveShift, type ShiftDeps, type ShiftSummary } from "./run.ts";
import { writeMorningReport } from "./morning-report.ts";
import { journaledSteps } from "./steps.ts";

const MODEL_ID = "tarantula-shift-dispatcher";
const RUN_TOOL = "run_shift";
export const DEFAULT_SHIFT_STALE_AFTER_MS = 60_000;

const ShiftSummarySchema = z.object({
  shift: z.string(),
  cleared: z.array(z.string()),
  rounds: z.number(),
  builds: z.record(z.string(), z.string()),
  morning_report: z.array(z.string()),
  data: z.string(),
});

const agent: AgentSpec = { id: "shift-crew", name: "Shift crew", instructions: "Run the night shift once and report its summary.", model: MODEL_ID, tools: [RUN_TOOL] };

/** What the shift needs besides its plan, its steps and its heartbeat, built once the plan is known. */
export type ShiftServices = Omit<ShiftDeps, "plan" | "steps" | "onPhase"> & { dispose: () => void };

export interface RunShiftOptions {
  stateDir: string;
  log: RunLog;
  now: () => Date;
  /** The plan for a new shift, used when no shift is left running. */
  newPlan: () => ShiftPlan;
  services: (plan: ShiftPlan) => Promise<ShiftServices>;
  staleAfterMs?: number;
  heartbeatMs?: number;
  /** Test hook: told of every journaled step that runs (not replayed). */
  onStepRun?: (key: string) => void;
  /** The run log's directory: when given, the morning report is written there once the shift ends. */
  logDir?: string;
}

export type ShiftResult = { status: "succeeded" | "failed" | "already_finished"; plan: ShiftPlan | null; resumed: boolean; summary: ShiftSummary | null };

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function dispatch(request: ModelRequest): ModelResponse {
  const last = request.messages.at(-1);
  if (last?.role === "tool") {
    const summary = ShiftSummarySchema.safeParse(parseJson(messageToText(last)));
    if (!summary.success) throw new Error(`the shift did not finish: ${messageToText(last).slice(0, 500)}`);
    return { content: JSON.stringify(summary.data) };
  }
  const { shift } = z.object({ shift: z.string() }).parse(parseJson(messageToText(request.messages.findLast((m) => m.role === "user"))));
  return { content: "", toolCalls: [{ id: `run-shift-${shift}`, name: RUN_TOOL, arguments: { shift } }] };
}

const dispatcher: ModelProvider = { id: MODEL_ID, supports: ["text"], generate: async (request) => dispatch(request) };

const planOf = (record: DurableRunRecord): ShiftPlan | null => {
  const parsed = ShiftPlanSchema.safeParse(record.metadata?.plan);
  return parsed.success ? parsed.data : null;
};

class Heartbeat {
  private phase = "starting";
  private timer: NodeJS.Timeout | undefined;
  private readonly log: RunLog;
  private readonly shift: string;
  private readonly everyMs: number;

  constructor(log: RunLog, shift: string, everyMs: number) {
    this.log = log;
    this.shift = shift;
    this.everyMs = everyMs;
  }

  set(phase: string): void {
    this.phase = phase;
  }

  start(): void {
    this.timer = setInterval(() => {
      this.log({ agent: "shift", step: "heartbeat", target: null, outcome: "alive", detail: { shift: this.shift, phase: this.phase }, cost_usd: 0 }).catch(() => undefined);
    }, this.everyMs);
  }

  stop(): void {
    clearInterval(this.timer);
  }
}

async function recoverOrQueue(options: RunShiftOptions, controller: DurableRunController, runs: FileDurableRunStore): Promise<{ plan: ShiftPlan | null; resumed: boolean; done?: ShiftPlan }> {
  const records = await runs.list();
  const orphan = records.find((r) => r.status === "running" || r.status === "queued");
  const orphanPlan = orphan === undefined ? null : planOf(orphan);
  if (orphan !== undefined && orphanPlan !== null) {
    const staleAfterMs = options.staleAfterMs ?? DEFAULT_SHIFT_STALE_AFTER_MS;
    await options.log({ agent: "shift", step: "recover", target: null, outcome: orphan.status, detail: { shift: orphanPlan.id, run: orphan.id, last_heartbeat: orphan.updatedAt }, cost_usd: 0 });
    if (orphan.status === "running") {
      const wait = Date.parse(orphan.updatedAt) + staleAfterMs + 100 - Date.now();
      if (wait > 0) await sleep(wait);
    }
    return { plan: orphanPlan, resumed: true };
  }
  const now = options.now().getTime();
  const finished = records.map(planOf).find((p, i) => p !== null && records[i]?.status === "succeeded" && Date.parse(p.endsAt) > now);
  if (finished !== undefined && finished !== null) return { plan: null, resumed: false, done: finished };
  const plan = options.newPlan();
  const isDuplicate = (all: readonly DurableRunRecord[]) => all.some((r) => r.status === "running" || r.status === "queued");
  const queued = await controller.submitIfAbsent(agent, { input: JSON.stringify({ shift: plan.id }) }, isDuplicate, { metadata: { plan }, reason: `shift ${plan.id}` });
  await options.log({ agent: "shift", step: "queue", target: null, outcome: queued === undefined ? "already_queued" : "queued", detail: { ...plan, run: queued?.id ?? null }, cost_usd: 0 });
  return { plan, resumed: false };
}

/** Runs tonight's shift, or resumes the one a killed process left behind. Ends in a logged outcome. */
export async function runShift(options: RunShiftOptions): Promise<ShiftResult> {
  const dir = join(options.stateDir, "shift");
  const runs = new FileDurableRunStore(join(dir, "runs.json"));
  const journal = new FileOmegaDurableTaskJournalStore(join(dir, "journal.jsonl"));
  let services: ShiftServices | undefined;
  let heartbeat: Heartbeat | undefined;
  const tools = new ToolRegistry();
  tools.register(
    tool({
      name: RUN_TOOL,
      description: "Run or resume one night shift and return its summary.",
      inputSchema: { shift: "string" },
      annotations: { idempotent: true },
      execute: async (input: JsonObject) => {
        const record = (await runs.list()).find((r) => r.status === "running" && planOf(r)?.id === input.shift);
        const plan = record === undefined ? null : planOf(record);
        if (plan === null || services === undefined) throw new Error(`no running shift ${String(input.shift)}`);
        const steps = journaledSteps(journal, `shift-${plan.id}`, options.onStepRun);
        return driveShift({ ...services, plan, steps, onPhase: (phase) => heartbeat?.set(phase) });
      },
    }),
  );
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(dispatcher), journal: false });
  const controller = new DurableRunController({ runtime, store: runs, trace: new InMemoryTraceSink() });

  const { plan, resumed, done } = await recoverOrQueue(options, controller, runs);
  if (plan === null) {
    await options.log({ agent: "shift", step: "skip", target: null, outcome: "already_finished", detail: { shift: done?.id ?? null }, cost_usd: 0 });
    return { status: "already_finished", plan: done ?? null, resumed: false, summary: null };
  }
  services = await options.services(plan);
  heartbeat = new Heartbeat(options.log, plan.id, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  heartbeat.start();
  await options.log({ agent: "shift", step: resumed ? "resume" : "start", target: null, outcome: "running", detail: { ...plan }, cost_usd: 0 });
  try {
    const worker = new DurableRunWorker({ controller, workerId: `shift-${process.pid}`, idleTimeoutMs: 0, pollIntervalMs: 50, recoverStaleAfterMs: options.staleAfterMs ?? DEFAULT_SHIFT_STALE_AFTER_MS });
    await worker.run();
  } finally {
    heartbeat.stop();
    services.dispose();
  }
  const result = await finish(options.log, runs, plan, resumed);
  if (options.logDir !== undefined) await morningReport(options, plan);
  return result;
}

/** Writes the morning report after the data PR and the finish line; a failure to write it is logged, never thrown. */
async function morningReport(options: RunShiftOptions & { logDir?: string }, plan: ShiftPlan): Promise<void> {
  try {
    const path = await writeMorningReport(plan, options.logDir ?? "", options.stateDir);
    const page = await writeMorningPage(options.logDir ?? "", plan.id);
    await options.log({ agent: "shift", step: "morning_report", target: null, outcome: "written", detail: { shift: plan.id, path, page }, cost_usd: 0 });
  } catch (error) {
    await options.log({ agent: "shift", step: "morning_report", target: null, outcome: "failed", detail: { shift: plan.id, error: error instanceof Error ? error.message : String(error) }, cost_usd: 0 });
  }
}

async function finish(log: RunLog, runs: FileDurableRunStore, plan: ShiftPlan, resumed: boolean): Promise<ShiftResult> {
  const record = (await runs.list()).filter((r) => planOf(r)?.id === plan.id).at(-1);
  const content = record?.output?.content;
  const parsed = record?.status === "succeeded" && typeof content === "string" ? ShiftSummarySchema.safeParse(parseJson(content)) : null;
  const summary = parsed?.success === true ? parsed.data : null;
  const status = summary === null ? "failed" : "succeeded";
  const detail = { shift: plan.id, run: record?.id ?? null, durable_status: record?.status ?? null, error: record?.error ?? null, summary };
  await log({ agent: "shift", step: "finish", target: null, outcome: status, detail, cost_usd: 0 });
  return { status, plan, resumed, summary };
}
