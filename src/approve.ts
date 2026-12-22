/**
 * `npm run approve -- <target id> --by <name>`: a person's approval that settles an `unclear` verdict
 * (the run itself never waits for one). Writes approvals/<target id>.json for the terms hash of the
 * target's last decision. Refuses a target whose last decision was blocked, or that has no decision or terms hash yet.
 */
import { mkdir, rename, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { readLastDecision } from "./gatekeeper/decisions.ts";
import { ApprovalRecordSchema, type ApprovalRecord } from "./gatekeeper/types.ts";
import { stateDir } from "./state-dir.ts";
import { isTargetId, targetPath } from "./target-path.ts";
import { loadTargets, type Target } from "./targets.ts";
import { isoWithOffset } from "./time.ts";

export interface ApproveRequest {
  stateDir: string;
  approvalsDir: string;
  /** The targets in targets.yaml: only their ids can be approved. */
  targets: readonly Target[];
  /** Untrusted: it comes from the command line. */
  targetId: string;
  by: string;
  now: Date;
}

export type ApproveResult = { kind: "approved"; path: string; record: ApprovalRecord } | { kind: "refused"; reason: string };

export async function approve({ stateDir, approvalsDir, targets, targetId, by, now }: ApproveRequest): Promise<ApproveResult> {
  // Checked before any path is built from the id.
  if (!isTargetId(targetId)) return { kind: "refused", reason: `${JSON.stringify(targetId)} is not a valid target id` };
  if (!targets.some((target) => target.id === targetId)) return { kind: "refused", reason: `${targetId} is not a target in targets.yaml` };
  const decision = await readLastDecision(stateDir, targetId);
  if (decision === null) return { kind: "refused", reason: `${targetId} has no Gatekeeper decision yet; run the night first` };
  if (decision.outcome === "blocked") return { kind: "refused", reason: `${targetId} is blocked: ${decision.reason}` };
  if (decision.terms_sha256 === null) return { kind: "refused", reason: `${targetId} has no terms hash to approve: ${decision.reason}` };
  const record = ApprovalRecordSchema.parse({ target_id: targetId, terms_sha256: decision.terms_sha256, approved_by: by.trim(), approved_at: isoWithOffset(now) });
  await mkdir(approvalsDir, { recursive: true });
  const path = targetPath(approvalsDir, targetId, ".json");
  await writeFile(`${path}.tmp`, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  await rename(`${path}.tmp`, path);
  return { kind: "approved", path, record };
}

export function parseApproveArgs(argv: readonly string[]): { targetId: string; by: string } {
  const { values, positionals } = parseArgs({ args: [...argv], options: { by: { type: "string" } }, allowPositionals: true });
  const [targetId] = positionals;
  if (targetId === undefined || positionals.length !== 1 || values.by === undefined || values.by.trim() === "") {
    throw new Error("usage: npm run approve -- <target id> --by <name>");
  }
  return { targetId, by: values.by };
}

async function main(): Promise<void> {
  let args: { targetId: string; by: string };
  try {
    args = parseApproveArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
    return;
  }
  const { targetId, by } = args;
  const result = await approve({ stateDir: stateDir(), approvalsDir: "approvals", targets: await loadTargets(), targetId, by, now: new Date() });
  if (result.kind === "refused") {
    console.error(`Refused: ${result.reason}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Approved ${targetId} for terms ${result.record.terms_sha256} in ${result.path}`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
