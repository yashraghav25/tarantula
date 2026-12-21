/** A shift's fixed facts, chosen once when it is queued and kept on its durable run record. */
import { z } from "zod";
import { localDate } from "../time.ts";

export const ShiftPlanSchema = z.object({
  /** e.g. `20261222-0130`: the local start time; also names the shift's journal task. */
  id: z.string().regex(/^\d{8}-\d{4}$/),
  /** The Gatekeeper's night (local date of the start); the data files are dated by the day a round ran. */
  night: z.iso.date(),
  startedAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
  roundIntervalMs: z.number().int().positive(),
});
export type ShiftPlan = z.infer<typeof ShiftPlanSchema>;

export const DEFAULT_ROUND_INTERVAL_MS = 45 * 60_000;
export const DEFAULT_HEARTBEAT_MS = 10 * 60_000;

export interface ShiftSettings {
  hours: number;
  budgetUsd: number;
  ollamaModel: string | null;
}

function positive(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${name} must be a positive number, not ${JSON.stringify(value)}`);
  return parsed;
}

/** SHIFT_HOURS (default 7), SHIFT_BUDGET_USD (default 2) and OLLAMA_MODEL (no fallback when unset). */
export function shiftSettings(env: NodeJS.ProcessEnv = process.env): ShiftSettings {
  const ollama = env.OLLAMA_MODEL?.trim();
  return {
    hours: positive(env.SHIFT_HOURS, 7, "SHIFT_HOURS"),
    budgetUsd: positive(env.SHIFT_BUDGET_USD, 2, "SHIFT_BUDGET_USD"),
    ollamaModel: ollama === undefined || ollama === "" ? null : ollama,
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

export function newShiftPlan(at: Date, hours: number, roundIntervalMs = DEFAULT_ROUND_INTERVAL_MS): ShiftPlan {
  const id = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
  return {
    id,
    night: localDate(at),
    startedAt: at.toISOString(),
    endsAt: new Date(at.getTime() + hours * 3_600_000).toISOString(),
    roundIntervalMs,
  };
}

/** When round `n` is due, or null when it would start at or after the end of the shift. */
export function roundDueAt(plan: ShiftPlan, n: number): number | null {
  const at = Date.parse(plan.startedAt) + n * plan.roundIntervalMs;
  return at < Date.parse(plan.endsAt) ? at : null;
}

export const roundId = (plan: ShiftPlan, n: number): string => `${plan.id}-r${String(n).padStart(3, "0")}`;
