/**
 * `npm run approve -- <target id> --by <name>`: the one human approval docs/PLAN.md requires before a
 * target's first fetch. Writes approvals/<target id>.json for the terms hash of the target's last
 * decision. Refuses a target whose last decision was blocked, or that has no decision or terms hash yet.
 */
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { readLastDecision } from "./gatekeeper/decisions.ts";
import { ApprovalRecordSchema, type ApprovalRecord } from "./gatekeeper/types.ts";
import { isoWithOffset } from "./time.ts";

export interface ApproveRequest {
  stateDir: string;
  approvalsDir: string;
  targetId: string;
  by: string;
  now: Date;
}

export type ApproveResult = { kind: "approved"; path: string; record: ApprovalRecord } | { kind: "refused"; reason: string };

export async function approve({ stateDir, approvalsDir, targetId, by, now }: ApproveRequest): Promise<ApproveResult> {
  const decision = await readLastDecision(stateDir, targetId);
  if (decision === null) return { kind: "refused", reason: `${targetId} has no Gatekeeper decision yet; run the night first` };
  if (decision.outcome === "blocked") return { kind: "refused", reason: `${targetId} is blocked: ${decision.reason}` };
  if (decision.terms_sha256 === null) return { kind: "refused", reason: `${targetId} has no terms hash to approve: ${decision.reason}` };
  const record = ApprovalRecordSchema.parse({ target_id: targetId, terms_sha256: decision.terms_sha256, approved_by: by.trim(), approved_at: isoWithOffset(now) });
  await mkdir(approvalsDir, { recursive: true });
  const path = join(approvalsDir, `${targetId}.json`);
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
  const result = await approve({ stateDir: "state", approvalsDir: "approvals", targetId, by, now: new Date() });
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
