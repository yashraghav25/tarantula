/** Each target's last Gatekeeper decision, kept in state/decisions/<target id>.json for the inbox. */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { targetPath } from "../target-path.ts";
import { VerdictSchema } from "./types.ts";

export const LastDecisionSchema = z.object({
  target_id: z.string(),
  night: z.string(),
  decided_at: z.string(),
  outcome: z.enum(["blocked", "needs_approval", "paused", "cleared"]),
  reason: z.string(),
  terms_url: z.string(),
  /** Tonight's terms hash; null when the terms could not be read. */
  terms_sha256: z.string().nullable(),
  verdict: VerdictSchema.nullable(),
  effective_verdict: z.enum(["allowed", "forbidden", "unclear"]).nullable(),
  quote_verified: z.boolean().nullable(),
});
export type LastDecision = z.infer<typeof LastDecisionSchema>;

const decisionPath = (stateDir: string, targetId: string): string => targetPath(join(stateDir, "decisions"), targetId, ".json");

export async function writeLastDecision(stateDir: string, decision: LastDecision): Promise<void> {
  const path = decisionPath(stateDir, decision.target_id);
  await mkdir(join(stateDir, "decisions"), { recursive: true });
  await writeFile(`${path}.tmp`, `${JSON.stringify(decision, null, 2)}\n`, "utf8");
  await rename(`${path}.tmp`, path);
}

/** The last decision for a target, or null when there is none (or the file is unreadable). Throws on an unsafe id. */
export async function readLastDecision(stateDir: string, targetId: string): Promise<LastDecision | null> {
  const path = decisionPath(stateDir, targetId);
  try {
    const parsed = LastDecisionSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
