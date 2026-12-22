/**
 * The night run: one Omega durable run per night that checks every target's robots.txt and terms, asks
 * Tirion for a verdict on the terms, and decides whether the target may be fetched. Every step is logged.
 * See src/night/durable.ts for how a killed run is recovered and resumed.
 */
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { DurableRunWorker, type DurableRunController, type DurableRunRecord } from "@future-agi/omega-core";
import { politeGet, type PoliteGet } from "./fetch/polite.ts";
import { createVerdictService, type VerdictService } from "./gatekeeper/verdict.ts";
import { createRunLog, type RunLog } from "./runlog.ts";
import { loadTargets, type Target } from "./targets.ts";
import { stateDir } from "./state-dir.ts";
import { localDate } from "./time.ts";
import {
  NIGHT_FAILED,
  NightSummarySchema,
  createNightController,
  nightAgent,
  nightRunInput,
  openNightStores,
  recordsFor,
  type NightContext,
  type NightSummary,
} from "./night/durable.ts";
import type { DecisionSummary } from "./night/workflow.ts";

export { nodeIds } from "./night/workflow.ts";

/** How long a `running` night must go without a heartbeat before a new process takes it over. */
export const DEFAULT_STALE_AFTER_MS = 60_000;

export interface NightOptions {
  targets: readonly Target[];
  stateDir: string;
  approvalsDir: string;
  log: RunLog;
  get: PoliteGet;
  verdicts: VerdictService;
  now: () => Date;
  staleAfterMs?: number;
  /** Test hook: awaited after each workflow step finishes, before its checkpoint is saved. */
  onStepFinished?: (nodeId: string) => Promise<void>;
}

export type NightResult = {
  night: string;
  status: "succeeded" | "failed" | "already_finished";
  resumed: boolean;
  decisions: Record<string, DecisionSummary>;
  /** Why the pass failed (the step limit, say), when it did. */
  reason?: string;
};

/**
 * The real reason a failed night gives: the workflow's own error from inside the durable run's error, which
 * wraps the night tool's answer as JSON; else the durable run's error as it is.
 */
export function nightFailureReason(record: DurableRunRecord | undefined): string {
  if (record === undefined) return "no durable run was recorded for the night";
  const error = record.error ?? `the durable run ended ${record.status} without an error`;
  const json = error.indexOf("{");
  let inner = error;
  if (json !== -1) {
    try {
      const answer = JSON.parse(error.slice(json)) as { error?: unknown };
      if (typeof answer.error === "string") inner = answer.error;
    } catch {
      // not the tool's JSON answer: keep the error as it is
    }
  }
  const prefix = new RegExp(`^${NIGHT_FAILED} \\w+: `);
  return inner.replace(prefix, "");
}

const INACTIVE = new Set(["failed", "cancelled"]);

/** Waits until a run left `running` by a dead process counts as stale, so the worker recovers it. */
async function waitUntilStale(record: DurableRunRecord, staleAfterMs: number): Promise<void> {
  const wait = Date.parse(record.updatedAt) + staleAfterMs + 100 - Date.now();
  if (wait > 0) await sleep(wait);
}

async function enqueueOrRecover(controller: DurableRunController, records: DurableRunRecord[], night: string, options: NightOptions, staleAfterMs: number) {
  const orphan = records.find((record) => record.status === "running");
  if (orphan !== undefined) {
    const detail = { run: orphan.id, last_heartbeat: orphan.updatedAt, stale_after_ms: staleAfterMs };
    await options.log({ agent: "night", step: "recover", target: null, outcome: "stale_run", detail, cost_usd: 0 });
    await waitUntilStale(orphan, staleAfterMs);
    return;
  }
  const isDuplicate = (all: readonly DurableRunRecord[]) => all.some((r) => r.metadata?.night === night && !INACTIVE.has(r.status));
  const queued = await controller.submitIfAbsent(nightAgent, nightRunInput(night), isDuplicate, { metadata: { night }, reason: `night ${night}` });
  if (queued !== undefined) {
    await options.log({ agent: "night", step: "queue", target: null, outcome: "queued", detail: { night, run: queued.id }, cost_usd: 0 });
  }
}

function summaryOf(record: DurableRunRecord | undefined): NightSummary | null {
  const content = record?.output?.content;
  if (record?.status !== "succeeded" || typeof content !== "string") return null;
  try {
    const parsed = NightSummarySchema.safeParse(JSON.parse(content));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function finish(context: NightContext, night: string, log: RunLog): Promise<NightResult> {
  const record = (await recordsFor(context.stores.runs, night)).at(-1);
  const summary = summaryOf(record);
  const status = summary === null ? "failed" : "succeeded";
  const reason = summary === null ? nightFailureReason(record) : null;
  const detail = { night, run: record?.id ?? null, durable_status: record?.status ?? null, reason, error: record?.error ?? null, decisions: summary?.decisions ?? {} };
  await log({ agent: "night", step: "finish", target: null, outcome: status, detail, cost_usd: 0 });
  const result: NightResult = { night, status, resumed: summary?.resumed ?? false, decisions: summary?.decisions ?? {} };
  return reason === null ? result : { ...result, reason };
}

/** Runs tonight's Gatekeeper pass, or picks up the one a killed process left behind. */
export async function runNight(options: NightOptions): Promise<NightResult> {
  const night = localDate(options.now());
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  await mkdir(join(options.stateDir, "night"), { recursive: true });
  const { now: _now, staleAfterMs: _stale, onStepFinished, ...base } = options;
  const context: NightContext = { base, stores: openNightStores(options.stateDir), ...(onStepFinished ? { onStepFinished } : {}) };
  const records = await recordsFor(context.stores.runs, night);
  const done = records.find((record) => record.status === "succeeded");
  if (done !== undefined) {
    await options.log({ agent: "night", step: "skip", target: null, outcome: "already_finished", detail: { night, run: done.id }, cost_usd: 0 });
    return { night, status: "already_finished", resumed: false, decisions: {} };
  }
  const controller = createNightController(context);
  await enqueueOrRecover(controller, records, night, options, staleAfterMs);
  const worker = new DurableRunWorker({ controller, workerId: `night-${process.pid}`, idleTimeoutMs: 0, pollIntervalMs: 50, recoverStaleAfterMs: staleAfterMs });
  await worker.run();
  return finish(context, night, options.log);
}

/** The crew's Tirion settings: config/tirion-crew.toml when you made one, else the committed example. */
function crewSettingsPath(): string {
  return resolve(existsSync("config/tirion-crew.toml") ? "config/tirion-crew.toml" : "config/tirion-crew.example.toml");
}

async function main(): Promise<void> {
  const log = createRunLog();
  const state = stateDir();
  const tirionHome = resolve(state, "tirion-home");
  await mkdir(tirionHome, { recursive: true });
  const verdicts = await createVerdictService({
    command: "tirion",
    commandPrefix: [],
    settingsPath: crewSettingsPath(),
    tirionHome,
    stateDir: resolve(state),
    workDir: process.cwd(),
    retryDelayMs: 30_000,
    log,
  });
  try {
    const result = await runNight({ targets: await loadTargets(), stateDir: state, approvalsDir: "approvals", log, get: politeGet, verdicts, now: () => new Date() });
    console.log(JSON.stringify(result, null, 2));
    if (result.status === "failed") process.exitCode = 1;
  } finally {
    verdicts.dispose();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
