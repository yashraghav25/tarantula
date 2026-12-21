/**
 * Journaled steps for the shift: each side effect (a fetch, a Tirion call, a push, a PR, a merge) is one
 * Omega durable-task activity (`runOmegaDurableTaskEpoch`) under a stable key in a
 * FileOmegaDurableTaskJournalStore. A step that succeeded is replayed from the journal on a restart, never
 * run again. A step that started and never finished belonged to a process that is gone (the shift's durable
 * run is only recovered once its heartbeat is stale), so it is taken over and run again: every such step
 * is written to be safe to repeat.
 *
 * A step whose work throws is journaled as failed for good: replaying its key rethrows the same error and
 * runs nothing. A caller that wants another try uses another key (as the Builder's one repair per night does).
 */
import { runOmegaDurableTaskEpoch, type JsonValue, type OmegaDurableTaskJournalStore } from "@future-agi/omega-core";

const STEP_ID = "run";

export type StepRunner = <T extends JsonValue>(key: string, work: () => Promise<T>) => Promise<T>;

export class StepFailedError extends Error {
  readonly key: string;
  constructor(key: string, message: string) {
    super(`step ${key} failed: ${message}`);
    this.name = "StepFailedError";
    this.key = key;
  }
}

/** Steps journaled under `taskId`. `onRun` hears about steps that ran (not replayed), for tests and logs. */
export function journaledSteps(journal: OmegaDurableTaskJournalStore, taskId: string, onRun?: (key: string) => void): StepRunner {
  return async <T extends JsonValue>(key: string, work: () => Promise<T>): Promise<T> => {
    const receipt = await runOmegaDurableTaskEpoch({
      taskId,
      epochId: key,
      journal,
      takeOverStepIds: [STEP_ID],
      steps: [
        {
          stepId: STEP_ID,
          stepKind: "activity",
          handler: async () => {
            onRun?.(key);
            try {
              // Round-trip so the journaled result and the value returned now are the same JSON.
              return { result: { ok: JSON.parse(JSON.stringify(await work())) as JsonValue } };
            } catch (error) {
              return { result: { error: error instanceof Error ? error.message : String(error) } };
            }
          },
        },
      ],
    });
    const [step] = receipt.steps;
    if (receipt.status !== "succeeded" || step === undefined) throw new StepFailedError(key, step?.error ?? receipt.summary);
    const outcome = step.result as { ok?: JsonValue; error?: string } | undefined;
    if (outcome?.error !== undefined) throw new StepFailedError(key, outcome.error);
    return outcome?.ok as T;
  };
}
