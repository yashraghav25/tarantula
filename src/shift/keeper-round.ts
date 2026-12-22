/**
 * One Keeper round for one target, as journaled steps: getting the pages, which are saved under the
 * shift's state, and the check, where rows are validated, saved and compared. A restart replays both from the journal, so a page
 * that was fetched is never fetched again and rows are never saved twice.
 */
import { existsSync } from "node:fs";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { FetchedPage } from "../extractors/contract.ts";
import type { PoliteGet } from "../fetch/polite.ts";
import { extractorPath, isMissingPackage, runExtractorFile } from "../keeper/extract-run.ts";
import {
  checkExtracted,
  fetchPages,
  hasRowsFor,
  loadPages,
  readLastGood,
  saveRoundRows,
  savePages,
  writeLastGood,
  type Breakage,
  type ValueChange,
} from "../keeper/keeper.ts";
import type { RunLog } from "../runlog.ts";
import { targetPath } from "../target-path.ts";
import type { Target } from "../targets.ts";
import { isoWithOffset, localDate } from "../time.ts";
import type { StepRunner } from "./steps.ts";

export interface KeeperDeps {
  stateDir: string;
  shiftId: string;
  extractorsDir: string;
  get: PoliteGet;
  steps: StepRunner;
  log: RunLog;
  now: () => Date;
  /** How long one extraction may run before its worker is stopped (60 s by default). */
  extractTimeoutMs?: number;
}

export type FetchStep = { kind: "ok" | "refused" | "failed"; reason: string; pages: number; truncated: boolean };

export type RoundResult =
  | { kind: "quiet" | "changed"; rows: number; saved: number; changes?: ValueChange[] }
  | { kind: "fetch_failed"; reason: string }
  | { kind: "no_extractor" }
  /** The extractor could not run because of the crew's own setup (a package missing from node_modules): not a breakage. */
  | { kind: "setup_error"; message: string }
  | { kind: "breakage"; breakage: Breakage };

const pagesPath = (deps: KeeperDeps, name: string, targetId: string): string =>
  targetPath(join(deps.stateDir, "shift", deps.shiftId, "pages", name), targetId, ".json");

const checkPath = (deps: KeeperDeps, round: string, targetId: string): string =>
  targetPath(join(deps.stateDir, "shift", deps.shiftId, "checks", round), targetId, ".json");

/** Fetches a target's pages once under `name` (a round id, or "fixture") and saves them. */
export async function fetchStep(deps: KeeperDeps, target: Target, name: string): Promise<FetchStep> {
  return deps.steps<FetchStep>(`keeper:${name}:${target.id}:fetch`, async () => {
    const fetched = await fetchPages(target, deps.get);
    await savePages(pagesPath(deps, name, target.id), fetched.pages);
    const reason = fetched.kind === "ok" ? `${fetched.pages.length} pages` : fetched.reason;
    const truncated = fetched.kind === "ok" && fetched.truncated;
    await deps.log({ agent: "keeper", step: "fetch", target: target.id, outcome: fetched.kind, detail: { round: name, pages: fetched.pages.length, truncated, reason }, cost_usd: 0 });
    return { kind: fetched.kind, reason, pages: fetched.pages.length, truncated };
  });
}

export async function savedPages(deps: KeeperDeps, target: Target, name: string): Promise<FetchedPage[]> {
  return (await loadPages(pagesPath(deps, name, target.id))) ?? [];
}

const RowSchema = z.record(z.string(), z.union([z.string(), z.number()]));
const CheckFileSchema = z.object({ result: z.unknown(), all: z.array(RowSchema), saved: z.array(RowSchema), date: z.string() });

async function writeAtomic(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, contents, "utf8");
  await rename(`${path}.tmp`, path);
}

/**
 * Judges a round's pages and saves the rows. The decision is written first (checks/<round>/<id>.json), then
 * the rows and the last good run; a rerun after a kill finds the decision and only repeats the two writes,
 * which replace whole files. So a kill at any point saves the same rows once.
 */
async function judgeAndSave(deps: KeeperDeps, target: Target, round: string): Promise<RoundResult> {
  const path = checkPath(deps, round, target.id);
  if (!existsSync(path)) {
    const date = localDate(deps.now());
    // In its own worker, so the extractor and the shared files it imports run as they are on disk now.
    const input = { target, pages: await savedPages(deps, target, round), seenDate: date };
    const ran = await runExtractorFile(extractorPath(deps.extractorsDir, target.id), input, deps.extractTimeoutMs);
    if (ran.kind === "missing") return { kind: "no_extractor" };
    if (ran.kind === "error" && isMissingPackage(ran)) return { kind: "setup_error", message: ran.message };
    if (ran.kind === "no_export") return { kind: "breakage", breakage: { kind: "no_extractor_export", message: `src/extractors/${target.id}.ts exports no extract function`, details: [] } };
    const extracted = ran.kind === "rows" ? { rows: ran.rows } : { error: `${ran.name}: ${ran.message}` };
    const checked = checkExtracted(target, extracted, date, await readLastGood(deps.stateDir, target.id));
    if (checked.kind === "breakage") return checked;
    const firstOfDay = !hasRowsFor(deps.stateDir, target.id, date);
    const saved = firstOfDay ? checked.rows : checked.newRows;
    const result: RoundResult = { kind: checked.quiet ? "quiet" : "changed", rows: checked.rows.length, saved: saved.length, changes: checked.changes };
    await writeAtomic(path, JSON.stringify({ result, all: checked.rows, saved, date }));
  }
  const decided = CheckFileSchema.parse(JSON.parse(await readFile(path, "utf8")));
  await saveRoundRows(deps.stateDir, target.id, decided.date, round, decided.saved);
  await writeLastGood(deps.stateDir, target.id, { at: isoWithOffset(deps.now()), rows: decided.all });
  return decided.result as RoundResult;
}

const RESULT_DETAIL = (result: RoundResult) => {
  if (result.kind === "breakage") return { breakage: result.breakage.kind, message: result.breakage.message, details: result.breakage.details };
  if (result.kind === "fetch_failed") return { reason: result.reason };
  if (result.kind === "no_extractor") return {};
  if (result.kind === "setup_error") return { message: result.message };
  return { rows: result.rows, saved: result.saved, changes: result.changes ?? [] };
};

/** One target's round: fetch, extract, validate, save. A refusal is a breakage; another fetch failure is not. */
export async function keeperRound(deps: KeeperDeps, target: Target, round: string): Promise<RoundResult> {
  const fetched = await fetchStep(deps, target, round);
  const result = await deps.steps<RoundResult>(`keeper:${round}:${target.id}:check`, async () => {
    let judged: RoundResult;
    if (fetched.kind === "refused") judged = { kind: "breakage", breakage: { kind: "refused", message: fetched.reason, details: [] } };
    else if (fetched.kind === "failed") judged = { kind: "fetch_failed", reason: fetched.reason };
    else judged = await judgeAndSave(deps, target, round);
    await deps.log({ agent: "keeper", step: "round", target: target.id, outcome: judged.kind, detail: { round, ...RESULT_DETAIL(judged) }, cost_usd: 0 });
    return judged;
  });
  return result;
}
