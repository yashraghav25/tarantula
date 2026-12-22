/**
 * Omega durability for the night run, in two layers:
 *
 * 1. The night is a durable run in a FileDurableRunStore (state/night/runs.json). A DurableRunWorker
 *    claims it; if the process dies, the run stays `running`, and the next worker recovers it once its
 *    heartbeat is stale (`recoverStaleAfterMs`) and runs it again (Omega cookbook 40).
 * 2. A durable run restarts its agent run from the top, not mid-graph, so the agent's one tool,
 *    run_night_workflow, runs the Gatekeeper graph with AgentWorkflowRunner and saves each workflow
 *    checkpoint before the next step starts (cookbook 39). Only the newest is kept, in a file of its own
 *    (state/night/checkpoint-<night>.json, replaced atomically); the durable run record holds a small entry
 *    (night, workflow run id, superstep), never the checkpoint itself, so neither file grows with the square
 *    of the number of targets. On restart the graph resumes from that checkpoint; when the file is missing or
 *    unreadable it starts again. Every tool node is journaled in a FileOmegaDurableTaskJournalStore
 *    (state/night/journal.jsonl): a node that finished before a kill is replayed from the journal and not
 *    run again, even when the kill landed before the checkpoint or the checkpoint was lost.
 *
 * The durable run's agent is driven by a small deterministic provider, not a language model: it calls
 * run_night_workflow once and returns the tool's summary. No model call is made or paid for here.
 */
import {
  AgentWorkflowRunner,
  DurableRunController,
  FileDurableRunStore,
  FileOmegaDurableTaskJournalStore,
  InMemoryTraceSink,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  messageToText,
  tool,
  type AgentSpec,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowRunOutput,
  type DurableRunRecord,
  type DurableRunStore,
  type JsonObject,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ToolDefinition,
} from "@future-agi/omega-core";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { RunLog } from "../runlog.ts";
import { DecisionSummarySchema, createGatekeeperTools, decisionsOf, nightWorkflow, type GatekeeperDeps } from "./workflow.ts";

export const NIGHT_MODEL_ID = "tarantula-night-dispatcher";
const RUN_TOOL = "run_night_workflow";
/** How the error of a night workflow that did not succeed begins; the night's finish line reads the reason after it. */
export const NIGHT_FAILED = "night workflow";
/** Journal run id of the workflow's tool nodes; one per night, the same across restarts. */
export const workflowJournalRunId = (night: string): string => `night-${night}`;

export const NightSummarySchema = z.object({
  night: z.string(),
  workflow_run_id: z.string(),
  resumed: z.boolean(),
  decisions: z.record(z.string(), DecisionSummarySchema),
});
export type NightSummary = z.infer<typeof NightSummarySchema>;

const NightInputSchema = z.object({ night: z.string() });

/** What the night's checkpoint file holds (checked before resuming). */
const SavedCheckpointSchema = z.object({
  night: z.string(),
  workflowRunId: z.string(),
  workflowCheckpoint: z.looseObject({
    phase: z.string(),
    superstep: z.number(),
    completedNodeIds: z.array(z.string()),
    nextNodeIds: z.array(z.string()),
    state: z.record(z.string(), z.unknown()),
  }),
});

export type SavedWorkflowCheckpoint = { workflowRunId: string; checkpoint: AgentWorkflowCheckpoint };

export interface NightStores {
  runs: FileDurableRunStore;
  journal: FileOmegaDurableTaskJournalStore;
  /** state/night/, which also holds each night's newest workflow checkpoint (checkpointPath). */
  dir: string;
}

export function openNightStores(stateDir: string): NightStores {
  const dir = join(stateDir, "night");
  return {
    runs: new FileDurableRunStore(join(dir, "runs.json")),
    journal: new FileOmegaDurableTaskJournalStore(join(dir, "journal.jsonl")),
    dir,
  };
}

const NIGHT_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** state/night/checkpoint-<night>.json: the night's newest workflow checkpoint, and nothing older. */
export function checkpointPath(nightDir: string, night: string): string {
  if (!NIGHT_PATTERN.test(night)) throw new Error(`invalid night ${JSON.stringify(night)}`);
  return join(nightDir, `checkpoint-${night}.json`);
}

/** Everything the night needs except the night itself, which comes from the durable run's input. */
export type NightBase = Omit<GatekeeperDeps, "night">;

export interface NightContext {
  base: NightBase;
  stores: NightStores;
  /** Test hook: awaited after each workflow step finishes, before its checkpoint is saved. */
  onStepFinished?: (nodeId: string) => Promise<void>;
}

export const nightAgent: AgentSpec = {
  id: "night-crew",
  name: "Night crew",
  instructions: "Run tonight's Gatekeeper workflow once and report its summary.",
  model: NIGHT_MODEL_ID,
  tools: [RUN_TOOL],
};

export const nightRunInput = (night: string) => ({ input: JSON.stringify({ night }) });

export async function recordsFor(store: DurableRunStore, night: string): Promise<DurableRunRecord[]> {
  return (await store.list()).filter((record) => record.metadata?.night === night);
}

function parseSummary(text: string): NightSummary | null {
  try {
    const parsed = NightSummarySchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The durable run's "model": call run_night_workflow once, then return its summary. Code, not an LLM. */
function dispatch(request: ModelRequest): ModelResponse {
  const last = request.messages.at(-1);
  if (last?.role === "tool") {
    const text = messageToText(last);
    const summary = parseSummary(text);
    if (summary === null) throw new Error(`night workflow did not finish: ${text.slice(0, 500)}`);
    return { content: JSON.stringify(summary) };
  }
  const { night } = NightInputSchema.parse(JSON.parse(messageToText(request.messages.findLast((m) => m.role === "user"))));
  return { content: "", toolCalls: [{ id: `run-night-${night}`, name: RUN_TOOL, arguments: { night } }] };
}

export function nightDispatcher(): ModelProvider {
  return { id: NIGHT_MODEL_ID, supports: ["text"], generate: async (request) => dispatch(request) };
}

/** The night's newest workflow checkpoint, or none; `problem` says why a file that is there could not be used. */
export type CheckpointRead = { saved: SavedWorkflowCheckpoint | null; problem: string | null };

/** Reads the night's checkpoint file. A missing file is no checkpoint; an unreadable one is no checkpoint plus the reason. */
export async function readWorkflowCheckpoint(nightDir: string, night: string): Promise<CheckpointRead> {
  let text: string;
  try {
    text = await readFile(checkpointPath(nightDir, night), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { saved: null, problem: null };
    return { saved: null, problem: error instanceof Error ? error.message : String(error) };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    return { saved: null, problem: `not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  const parsed = SavedCheckpointSchema.safeParse(json);
  if (!parsed.success) return { saved: null, problem: `not a workflow checkpoint: ${parsed.error.issues[0]?.message ?? "unknown"}` };
  if (parsed.data.night !== night) return { saved: null, problem: `it is the checkpoint of night ${parsed.data.night}` };
  return { saved: { workflowRunId: parsed.data.workflowRunId, checkpoint: parsed.data.workflowCheckpoint as unknown as AgentWorkflowCheckpoint }, problem: null };
}

/**
 * How often, at most, the durable run record's small entry follows the checkpoints. It is a note of progress;
 * the checkpoint file is what a resume reads. Rewriting the (encrypted) run store after every one of a fast
 * pass's 170 steps cost seconds, so between checkpoints less than this apart only the file is written. A
 * checkpoint that ends the run (finished, failed or waiting) is always noted.
 */
export const RECORD_ENTRY_EVERY_MS = 1_000;

/**
 * Saves each workflow checkpoint: the file is written beside the old one and renamed over it, so a kill at any
 * moment leaves the last complete checkpoint. The durable run record gets only a small entry.
 */
function checkpointSaver(stores: NightStores, recordId: string, night: string) {
  const path = checkpointPath(stores.dir, night);
  let notedAt = Number.NEGATIVE_INFINITY;
  return async (workflowRunId: string, checkpoint: AgentWorkflowCheckpoint): Promise<void> => {
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify({ night, workflowRunId, workflowCheckpoint: checkpoint }), "utf8");
    await rename(temporary, path);
    const ends = checkpoint.phase !== "after_superstep";
    if (!ends && Date.now() - notedAt < RECORD_ENTRY_EVERY_MS) return;
    notedAt = Date.now();
    const workflow = { night, workflowRunId, superstep: checkpoint.superstep, phase: checkpoint.phase };
    await stores.runs.update(recordId, { metadata: { workflow } });
  };
}

/** Room above the graph's own steps (4 per target, plus its input and output) before the run fails. */
export const STEP_LIMIT_MARGIN = 8;

/**
 * The night's step limit: every node of the sequential graph runs in a superstep of its own, so the limit
 * follows the number of nodes and grows with targets.yaml. Omega's default of 64 stopped a pass at 15 targets.
 */
export const nightStepLimit = (workflow: AgentWorkflow): number => workflow.nodes.length + STEP_LIMIT_MARGIN;

/**
 * Why a workflow run did not succeed, in Omega's own words: the step limit, a failed step's error, the
 * error of the run's last failure event, or its status reason.
 */
export function workflowFailure(run: AgentWorkflowRunOutput, eventError?: string): string {
  const failedStep = run.steps.findLast((step) => step.status === "failed" && step.error !== undefined);
  return run.stopReason?.message ?? failedStep?.error ?? eventError ?? run.statusReason ?? `the workflow ended ${run.status} without a reason`;
}

/** The error of the last `workflow.failed` or `workflow.step.failed` event of a run. */
type FailureSeen = { error?: string };

/**
 * The tool journal's lineage for a night's graph. Omega keys each journaled tool step by the lineage a run keeps
 * in its checkpoints (with the node and superstep), and gives every fresh run a new one. The night's graph always
 * starts from a checkpoint carrying this lineage instead, so a start without a usable checkpoint file replays
 * from the journal every step that finished before, rather than fetching or asking again.
 */
export const nightJournalLineage = (night: string): string => `workflow_lineage_night_${night}`;

function gatekeeperRuntime(ctx: NightContext, night: string): OmegaRuntime {
  const tools = new ToolRegistry();
  for (const definition of createGatekeeperTools({ ...ctx.base, night })) tools.register(definition);
  return new OmegaRuntime({ tools });
}

/**
 * The checkpoint a night's graph starts from: Omega's own initial checkpoint (an entry breakpoint: input applied,
 * no node run, superstep -1), with the night's journal lineage. Resuming it runs the graph from its first step.
 */
async function startCheckpoint(ctx: NightContext, night: string, workflow: AgentWorkflow): Promise<AgentWorkflowCheckpoint> {
  const entry = workflow.entryNodeIds?.[0] ?? workflow.nodes[0]?.id;
  if (entry === undefined) throw new Error("the night's graph has no entry node");
  const runner = new AgentWorkflowRunner({
    runtime: gatekeeperRuntime(ctx, night),
    journal: { store: ctx.stores.journal, runId: workflowJournalRunId(night) },
    breakpoints: { before: [entry] },
  });
  const paused = await runner.run(workflow, { input: { night } });
  const checkpoint = paused.checkpoints.at(-1);
  if (paused.status !== "waiting" || checkpoint === undefined) throw new Error(`the night's graph did not pause at its entry (${paused.status})`);
  return { ...checkpoint, state: { ...checkpoint.state, toolJournalRunId: nightJournalLineage(night) } };
}

function createWorkflowRunner(ctx: NightContext, night: string, recordId: string, workflow: AgentWorkflow, seen: FailureSeen): AgentWorkflowRunner {
  const { onStepFinished } = ctx;
  const save = checkpointSaver(ctx.stores, recordId, night);
  return new AgentWorkflowRunner({
    runtime: gatekeeperRuntime(ctx, night),
    journal: { store: ctx.stores.journal, runId: workflowJournalRunId(night) },
    durability: "sync",
    maxSupersteps: nightStepLimit(workflow),
    onCheckpoint: (checkpoint, context) => save(context.workflowRunId, checkpoint),
    onEvent: async (event) => {
      if ((event.kind === "workflow.failed" || event.kind === "workflow.step.failed") && event.error !== undefined) seen.error = event.error;
      if (event.kind === "workflow.step.finished" && event.nodeId !== undefined) await onStepFinished?.(event.nodeId);
    },
  });
}

async function startOrResume(ctx: NightContext, runner: AgentWorkflowRunner, workflow: AgentWorkflow, read: CheckpointRead, night: string) {
  const { log } = ctx.base;
  const { saved, problem } = read;
  if (saved === null) {
    if (problem !== null) {
      const detail = { night, problem, next_step: "the graph starts again; the tool journal replays every step that finished" };
      await log({ agent: "night", step: "checkpoint", target: null, outcome: "unreadable", detail, cost_usd: 0 });
    }
    await log({ agent: "night", step: "start", target: null, outcome: "started", detail: { night }, cost_usd: 0 });
    const checkpoint = await startCheckpoint(ctx, night, workflow);
    return { resumed: false, run: await runner.resume(workflow, { input: { night } }, { checkpoint }) };
  }
  const { checkpoint, workflowRunId } = saved;
  await log({
    agent: "night",
    step: "resume",
    target: null,
    outcome: checkpoint.phase,
    detail: { from_run: workflowRunId, superstep: checkpoint.superstep, completed: [...checkpoint.completedNodeIds], next: [...checkpoint.nextNodeIds] },
    cost_usd: 0,
  });
  const input = checkpoint.state.input ?? { night };
  return { resumed: true, run: await runner.resume(workflow, { input }, { checkpoint, runId: workflowRunId }) };
}

function summarize(night: string, resumed: boolean, run: AgentWorkflowRunOutput, ctx: NightContext): NightSummary {
  return { night, workflow_run_id: run.id, resumed, decisions: decisionsOf(run, ctx.base.targets) };
}

/** Runs tonight's graph, or resumes it from its newest checkpoint. Throws unless the graph succeeded. */
async function driveNight(ctx: NightContext, night: string): Promise<NightSummary> {
  const records = await recordsFor(ctx.stores.runs, night);
  const active = records.findLast((record) => record.status === "running");
  if (active === undefined) throw new Error(`no running durable run for night ${night}`);
  const workflow = nightWorkflow(ctx.base.targets);
  const seen: FailureSeen = {};
  const runner = createWorkflowRunner(ctx, night, active.id, workflow, seen);
  const read = await readWorkflowCheckpoint(ctx.stores.dir, night);
  const { resumed, run } = await startOrResume(ctx, runner, workflow, read, night);
  if (run.status !== "succeeded") throw new Error(`${NIGHT_FAILED} ${run.status}: ${workflowFailure(run, seen.error)}`);
  return summarize(night, resumed, run, ctx);
}

function runWorkflowTool(ctx: NightContext): ToolDefinition {
  return tool({
    name: RUN_TOOL,
    description: "Run or resume one night's Gatekeeper workflow and return its summary.",
    inputSchema: { night: "string" },
    // Safe to repeat: a second call resumes from the saved checkpoint and the tool-node journal.
    annotations: { idempotent: true },
    execute: async (input: JsonObject) => {
      const { night } = NightInputSchema.parse(input);
      return driveNight(ctx, night);
    },
  });
}

export function createNightController(ctx: NightContext): DurableRunController {
  const tools = new ToolRegistry();
  tools.register(runWorkflowTool(ctx));
  const runtime = new OmegaRuntime({
    tools,
    providers: new ProviderRegistry().register(nightDispatcher()),
    // The tool journal is on for every Gatekeeper node inside the workflow (createWorkflowRunner), where the
    // side effects are. It is off for this outer call only: run_night_workflow has no effect of its own and
    // must run again after a kill so it can resume the workflow, which a `started` journal entry would refuse.
    journal: false,
  });
  return new DurableRunController({ runtime, store: ctx.stores.runs, trace: new InMemoryTraceSink() });
}
