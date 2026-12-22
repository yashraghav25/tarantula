/**
 * At the end of a shift the crew commits the day's rows: every <state>/data/<target id>/<date>.jsonl from
 * the shift's dates goes to data/<target id>/<date>.jsonl on a branch `crew/data-<shift id>`, through the
 * same PR path as an extractor, allowed to touch data/ only. The branch is the shift's own, so a second
 * shift on the same date never mistakes the first shift's PR for its own.
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { shipBranch, type ShipDeps, type ShipOutcome } from "../builder/ship.ts";
import { prepareWorktree, worktreePath, writeFiles } from "../builder/worktree.ts";
import type { Target } from "../targets.ts";
import type { ShiftPlan } from "./plan.ts";

export const DATA_SCOPE = ["data/"] as const;

/** Data files written since the shift's night, as paths relative to <state>. */
export async function shiftDataFiles(stateDir: string, targets: readonly Target[], since: string): Promise<string[]> {
  const files: string[] = [];
  for (const target of targets) {
    const dir = join(stateDir, "data", target.id);
    if (!existsSync(dir)) continue;
    for (const name of (await readdir(dir)).sort((a, b) => a.localeCompare(b))) {
      if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) && name.slice(0, 10) >= since) files.push(`data/${target.id}/${name}`);
    }
  }
  return files;
}

export async function publishData(deps: ShipDeps & { stateDir: string }, plan: ShiftPlan, targets: readonly Target[]): Promise<ShipOutcome> {
  const branch = `crew/data-${plan.id}`;
  const files = await deps.steps<string[]>(`data:${plan.id}:files`, () => shiftDataFiles(deps.stateDir, targets, plan.night));
  if (files.length === 0) return { status: "skipped", reason: "no rows were saved this shift", branch: null, pr: null };
  const worktree = await deps.steps<string>(`data:${plan.id}:worktree`, async () => {
    await prepareWorktree({ exec: deps.exec, repoDir: deps.repoDir }, deps.stateDir, branch);
    const path = worktreePath(deps.stateDir, branch);
    const contents: Record<string, string> = {};
    for (const file of files) contents[file] = await readFile(join(deps.stateDir, file), "utf8");
    await writeFiles(path, contents);
    return path;
  });
  return shipBranch(deps, {
    keyPrefix: `data:${plan.id}`,
    agent: "keeper",
    target: null,
    branch,
    worktree,
    message: `Add price rows from the night shift ${plan.id}`,
    title: `Price rows from the night shift ${plan.id}`,
    body: `Rows the Keeper saved during the shift ${plan.id}:\n\n${files.map((f) => `- \`${f}\``).join("\n")}\n`,
    scope: DATA_SCOPE,
    skipWhenUnchanged: "main already has exactly these rows",
  });
}
