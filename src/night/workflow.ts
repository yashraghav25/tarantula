/**
 * The night's Gatekeeper graph: for each target, robots.txt, then the terms, then Tirion's verdict,
 * then the decision.
 * Each step is an Omega tool node, so the tool journal records it (see durable.ts).
 */
import {
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentWorkflow,
  type AgentWorkflowRunOutput,
  type JsonObject,
  type ToolDefinition,
} from "@future-agi/omega-core";
import { z } from "zod";
import type { PoliteGet } from "../fetch/polite.ts";
import { decide } from "../gatekeeper/decide.ts";
import { writeLastDecision } from "../gatekeeper/decisions.ts";
import { isoWithOffset } from "../time.ts";
import { createRobotsChecker } from "../gatekeeper/robots.ts";
import { fetchTerms, readApproval, readTermsText, termsState } from "../gatekeeper/terms.ts";
import { ApprovalRecordSchema, RobotsAnswerSchema, TermsStateSchema, VerdictSchema } from "../gatekeeper/types.ts";
import type { VerdictService } from "../gatekeeper/verdict.ts";
import type { RunLog } from "../runlog.ts";
import type { Target } from "../targets.ts";

const AGENT = "gatekeeper";

export interface GatekeeperDeps {
  targets: readonly Target[];
  stateDir: string;
  approvalsDir: string;
  log: RunLog;
  get: PoliteGet;
  verdicts: VerdictService;
  night: string;
}

export const DecisionSummarySchema = z.object({
  outcome: z.enum(["blocked", "needs_approval", "paused", "cleared"]),
  reason: z.string(),
});
export type DecisionSummary = z.infer<typeof DecisionSummarySchema>;

const TermsStepSchema = z.object({ terms: TermsStateSchema, approval: ApprovalRecordSchema.nullable() });
const VerdictArgsSchema = z.object({ target_id: z.string(), robots: RobotsAnswerSchema, terms: TermsStepSchema });
const VerdictStepSchema = z.object({ verdict: VerdictSchema.nullable() });
const DecideArgsSchema = VerdictArgsSchema.extend({ verdict: VerdictStepSchema });
/** A tool node's output, as kept in the step record and the checkpoint: the tool result. */
const ToolOutputSchema = z.object({ content: z.unknown() });

const nodeKey = (targetId: string): string => targetId.replaceAll(/[^a-zA-Z0-9]/g, "_");
export const nodeIds = (targetId: string) => ({
  robots: `robots_${nodeKey(targetId)}`,
  terms: `terms_${nodeKey(targetId)}`,
  verdict: `verdict_${nodeKey(targetId)}`,
  decide: `decide_${nodeKey(targetId)}`,
});

const targetIdSchema = {
  type: "object",
  properties: { target_id: { type: "string" } },
  required: ["target_id"],
  additionalProperties: false,
};

function findTarget(targets: readonly Target[], id: unknown): Target {
  const target = targets.find((t) => t.id === id);
  if (target === undefined) throw new Error(`unknown target ${String(id)}`);
  return target;
}

function robotsTool({ targets, log, get }: GatekeeperDeps): ToolDefinition {
  const mayFetch = createRobotsChecker(get);
  return tool({
    name: "gatekeeper_robots",
    description: "Check robots.txt for one target's URL.",
    inputSchema: targetIdSchema,
    annotations: { readOnly: true, idempotent: true },
    execute: async (input: JsonObject) => {
      const target = findTarget(targets, input.target_id);
      const answer = await mayFetch(target.url, target.min_delay_seconds);
      await log({ agent: AGENT, step: "robots", target: target.id, outcome: answer.allowed ? "allowed" : "disallowed", detail: answer, cost_usd: 0 });
      return answer;
    },
  });
}

function termsTool({ targets, stateDir, approvalsDir, log, get, night }: GatekeeperDeps): ToolDefinition {
  return tool({
    name: "gatekeeper_terms",
    description: "Fetch one target's terms page once per night and compare its hash with the approved one.",
    inputSchema: targetIdSchema,
    // Safe to repeat: the terms are fetched at most once per target and night (terms.ts).
    annotations: { idempotent: true },
    execute: async (input: JsonObject) => {
      const target = findTarget(targets, input.target_id);
      const fetched = await fetchTerms(target, stateDir, night, get);
      const approval = await readApproval(approvalsDir, target.id);
      const state = termsState(target.terms_url, fetched, approval.record);
      const detail = { ...state, reused_snapshot: fetched.kind === "ok" && fetched.reused, approval_problem: approval.problem };
      await log({ agent: AGENT, step: "terms", target: target.id, outcome: state.status, detail, cost_usd: 0 });
      return { terms: state, approval: approval.record };
    },
  });
}

const stepArgsSchema = (extra: Record<string, { type: string }> = {}) => ({
  type: "object",
  properties: { target_id: { type: "string" }, robots: { type: "object" }, terms: { type: "object" }, ...extra },
  required: ["target_id", "robots", "terms", ...Object.keys(extra)],
});

function verdictTool({ targets, stateDir, verdicts }: GatekeeperDeps): ToolDefinition {
  return tool({
    name: "gatekeeper_verdict",
    description: "Ask Tirion (read-only) whether the stored terms allow fetching one target.",
    inputSchema: stepArgsSchema(),
    // Safe to repeat: a completed answer is cached by terms hash, so a repeat sends nothing to the model.
    annotations: { idempotent: true },
    execute: async (input: JsonObject) => {
      const args = VerdictArgsSchema.parse(input);
      const state = args.terms.terms;
      // Robots or unreadable terms decide these without the model: do not pay for a verdict. Terms that
      // changed since an approval are judged afresh, so they get a verdict too.
      if (!args.robots.allowed || state.status === "unavailable") {
        return { verdict: null, skipped: "decided without the model" };
      }
      const termsText = await readTermsText(stateDir, args.target_id, state.sha256);
      if (termsText === null) return { verdict: null, skipped: "no stored terms text" };
      const target = findTarget(targets, args.target_id);
      const outcome = await verdicts.verdictFor({ target, termsSha256: state.sha256, termsText });
      return { verdict: outcome.verdict, cached: outcome.cached, reason: outcome.reason };
    },
  });
}

function decideTool({ targets, stateDir, log, night }: GatekeeperDeps): ToolDefinition {
  return tool({
    name: "gatekeeper_decide",
    description: "Decide whether one target may be fetched.",
    inputSchema: stepArgsSchema({ verdict: { type: "object" } }),
    annotations: { idempotent: true },
    execute: async (input: JsonObject) => {
      const args = DecideArgsSchema.parse(input);
      const { terms: state, approval } = args.terms;
      const termsText = "sha256" in state ? await readTermsText(stateDir, args.target_id, state.sha256) : null;
      const verdict = args.verdict.verdict;
      const result = decide({ robots: args.robots, terms: state, termsText, approval, ...(verdict === null ? {} : { verdict }) });
      await writeLastDecision(stateDir, {
        target_id: args.target_id,
        night,
        decided_at: isoWithOffset(new Date()),
        outcome: result.outcome,
        reason: result.reason,
        terms_url: findTarget(targets, args.target_id).terms_url,
        terms_sha256: "sha256" in state ? state.sha256 : null,
        verdict,
        effective_verdict: result.effective_verdict,
        quote_verified: result.quote_verified ?? null,
      });
      await log({ agent: AGENT, step: "decide", target: args.target_id, outcome: result.outcome, detail: result, cost_usd: 0 });
      return result;
    },
  });
}

export function createGatekeeperTools(deps: GatekeeperDeps): ToolDefinition[] {
  return [robotsTool(deps), termsTool(deps), verdictTool(deps), decideTool(deps)];
}

export function nightWorkflow(targets: readonly Target[]): AgentWorkflow {
  const steps = targets.flatMap((target) => {
    const ids = nodeIds(target.id);
    const checks = { target_id: target.id, robots: `{{nodes.${ids.robots}.content}}`, terms: `{{nodes.${ids.terms}.content}}` };
    return [
      toolStep(ids.robots, "gatekeeper_robots", { arguments: { target_id: target.id } }),
      toolStep(ids.terms, "gatekeeper_terms", { arguments: { target_id: target.id } }),
      toolStep(ids.verdict, "gatekeeper_verdict", { arguments: checks }),
      toolStep(ids.decide, "gatekeeper_decide", { arguments: { ...checks, verdict: `{{nodes.${ids.verdict}.content}}` } }),
    ];
  });
  return defineWorkflow({ id: "tarantula-night", name: "Tarantula night run", steps: [inputStep(), ...steps, outputStep("final")] }).workflow;
}

export function decisionsOf(run: AgentWorkflowRunOutput, targets: readonly Target[]): Record<string, DecisionSummary> {
  const decisions: Record<string, DecisionSummary> = {};
  for (const target of targets) {
    const step = run.steps.findLast((s) => s.nodeId === nodeIds(target.id).decide && s.status === "succeeded");
    const fromOutput = ToolOutputSchema.safeParse(step?.output);
    const parsed = DecisionSummarySchema.safeParse(fromOutput.success ? fromOutput.data.content : step?.toolResult?.content);
    if (parsed.success) decisions[target.id] = parsed.data;
  }
  return decisions;
}
