/**
 * Omega durability for the night run, in two layers:
 *
 * 1. The night is a durable run in a FileDurableRunStore (state/night/runs.json). A DurableRunWorker
 *    claims it; if the process dies, the run stays `running`, and the next worker recovers it once its
 *    heartbeat is stale (`recoverStaleAfterMs`) and runs it again (Omega cookbook 40).
 * 2. A durable run restarts its agent run from the top, not mid-graph, so the agent's one tool,
 *    run_night_workflow, runs the Gatekeeper graph with AgentWorkflowRunner and saves every workflow
 *    checkpoint onto the durable run record before the next step starts (cookbook 39). On restart it
 *    resumes from the newest checkpoint. Every tool node is journaled in a
 *    FileOmegaDurableTaskJournalStore (state/night/journal.jsonl): a node that finished before a kill
 *    is replayed from the journal and not run again, even when the kill landed before the checkpoint.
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

/** What a workflow checkpoint saved on the durable run record looks like (checked before resuming). */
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
}

export function openNightStores(stateDir: string): NightStores {
  const dir = join(stateDir, "night");
  return {
    runs: new FileDurableRunStore(join(dir, "runs.json")),
    journal: new FileOmegaDurableTaskJournalStore(join(dir, "journal.jsonl")),
  };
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

/** The newest workflow checkpoint saved for this night, across every durable run of it. */
export function latestWorkflowCheckpoint(records: readonly DurableRunRecord[]): SavedWorkflowCheckpoint | null {
  const saved = records
    .flatMap((record) => record.checkpoints)
    .map((checkpoint) => ({ at: checkpoint.createdAt, parsed: SavedCheckpointSchema.safeParse(checkpoint.metadata) }))
    .filter((entry) => entry.parsed.success)
    .sort((a, b) => a.at.localeCompare(b.at))
    .at(-1)?.parsed.data;
  if (saved === undefined) return null;
  return { workflowRunId: saved.workflowRunId, checkpoint: saved.workflowCheckpoint as unknown as AgentWorkflowCheckpoint };
}

async function saveCheckpoint(store: DurableRunStore, recordId: string, night: string, workflowRunId: string, checkpoint: AgentWorkflowCheckpoint): Promise<void> {
  const workflowCheckpoint = JSON.parse(JSON.stringify(checkpoint)) as JsonObject;
  await store.checkpoint(recordId, {
    status: "running",
    reason: `workflow ${checkpoint.phase} at superstep ${checkpoint.superstep}`,
    metadata: { night, workflowRunId, workflowCheckpoint },
  });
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

function createWorkflowRunner(ctx: NightContext, night: string, recordId: string, workflow: AgentWorkflow, seen: FailureSeen): AgentWorkflowRunner {
  const tools = new ToolRegistry();
  for (const definition of createGatekeeperTools({ ...ctx.base, night })) tools.register(definition);
  const { onStepFinished } = ctx;
  return new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools }),
    journal: { store: ctx.stores.journal, runId: workflowJournalRunId(night) },
    durability: "sync",
    maxSupersteps: nightStepLimit(workflow),
    onCheckpoint: (checkpoint, context) => saveCheckpoint(ctx.stores.runs, recordId, night, context.workflowRunId, checkpoint),
    onEvent: async (event) => {
      if ((event.kind === "workflow.failed" || event.kind === "workflow.step.failed") && event.error !== undefined) seen.error = event.error;
      if (event.kind === "workflow.step.finished" && event.nodeId !== undefined) await onStepFinished?.(event.nodeId);
    },
  });
}

async function startOrResume(runner: AgentWorkflowRunner, workflow: AgentWorkflow, saved: SavedWorkflowCheckpoint | null, night: string, log: RunLog) {
  if (saved === null) {
    await log({ agent: "night", step: "start", target: null, outcome: "started", detail: { night }, cost_usd: 0 });
    return { resumed: false, run: await runner.run(workflow, { input: { night } }) };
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
  const saved = latestWorkflowCheckpoint(records);
  const { resumed, run } = await startOrResume(runner, workflow, saved, night, ctx.base.log);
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
