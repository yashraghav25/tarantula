/**
 * `npm run inbox`: every target whose last decision was needs_approval, with the model's verdict and
 * whether its quote was found verbatim in the stored terms. Approve one with `npm run approve`.
 */
import { pathToFileURL } from "node:url";
import { readLastDecision, type LastDecision } from "./gatekeeper/decisions.ts";
import { stateDir } from "./state-dir.ts";
import { loadTargets, type Target } from "./targets.ts";

export async function inboxEntries(stateDir: string, targets: readonly Target[]): Promise<LastDecision[]> {
  const decisions = await Promise.all(targets.map((target) => readLastDecision(stateDir, target.id)));
  return decisions.filter((decision): decision is LastDecision => decision?.outcome === "needs_approval");
}

function quoteLine(entry: LastDecision): string {
  if (entry.verdict === null) return "  quote:   (no model verdict)";
  const check = entry.quote_verified === true ? "verified in the stored terms" : "NOT found in the stored terms";
  return `  quote:   "${entry.verdict.quote}" (${check})`;
}

export function formatInbox(entries: readonly LastDecision[]): string {
  if (entries.length === 0) return "Nothing needs approval.\n";
  const blocks = entries.map((entry) =>
    [
      `${entry.target_id}  (decided ${entry.decided_at}, night ${entry.night})`,
      `  reason:  ${entry.reason}`,
      `  verdict: ${entry.verdict?.verdict ?? "none"}${entry.effective_verdict === "unclear" && entry.verdict?.verdict !== "unclear" ? " (treated as unclear)" : ""}`,
      quoteLine(entry),
      `  terms:   ${entry.terms_url}  sha256 ${entry.terms_sha256 ?? "unknown"}`,
      `  approve: npm run approve -- ${entry.target_id} --by <your name>`,
    ].join("\n"),
  );
  return `${blocks.join("\n\n")}\n`;
}

async function main(): Promise<void> {
  process.stdout.write(formatInbox(await inboxEntries(stateDir(), await loadTargets())));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
