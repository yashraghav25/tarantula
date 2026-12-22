/**
 * The Keeper's work for one target and one round: fetch every page through polite.ts, run the merged
 * extractor, validate its rows, and compare them with the last good round. The shift (src/shift/)
 * journals each part so a restart never repeats a fetch.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { checkRows, type Extractor, type FetchedPage, type Row } from "../extractors/contract.ts";
import type { PoliteGet, PoliteResult } from "../fetch/polite.ts";
import { targetPath } from "../target-path.ts";
import type { Follow, Target } from "../targets.ts";

export type PagesResult =
  | { kind: "ok"; pages: FetchedPage[]; truncated: boolean }
  | { kind: "refused"; reason: string; pages: FetchedPage[] }
  | { kind: "failed"; reason: string; pages: FetchedPage[] };

export type BreakageKind = "refused" | "extractor_exception" | "invalid_rows" | "row_drop" | "no_extractor_export";

export type Breakage = {
  kind: BreakageKind;
  message: string;
  details: string[];
};

/** A number that changed since the last good round, for a row whose text fields stayed the same. */
export type ValueChange = { row: string; field: string; old: number; new: number };

export type RoundCheck = { kind: "ok"; rows: Row[]; newRows: Row[]; quiet: boolean; changes: ValueChange[] } | { kind: "breakage"; breakage: Breakage };

const MAX_CHANGES = 50;
/** A row's text fields other than source_url and seen_date, in the row's own order. */
const textFields = (row: Row): [string, string][] =>
  Object.entries(row).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[0] !== "seen_date" && entry[0] !== "source_url");
const textKey = (row: Row): string => JSON.stringify(textFields(row).sort(([a], [b]) => a.localeCompare(b)));

/** Numbers that changed between two rounds, matching rows by their text fields (a price, say: old and new value). */
export function valueChanges(before: readonly Row[], after: readonly Row[]): ValueChange[] {
  const previous = new Map(before.map((row) => [textKey(row), row]));
  const changes: ValueChange[] = [];
  for (const row of after) {
    const text = textFields(row);
    const old = previous.get(textKey(row));
    if (old === undefined) continue;
    for (const [field, value] of Object.entries(row)) {
      const was = old[field];
      if (typeof value === "number" && typeof was === "number" && was !== value) changes.push({ row: text.map(([, v]) => v).join(" / "), field, old: was, new: value });
    }
  }
  return changes.slice(0, MAX_CHANGES);
}

export interface LastGood {
  at: string;
  rows: Row[];
}

const FIRST_FAILURE = (result: Exclude<PoliteResult, { kind: "ok" }>): string => {
  if (result.kind === "refused") return `${result.url} refused us: ${result.reason}`;
  if (result.kind === "http_error") return `${result.url} returned HTTP ${result.status}`;
  return `${result.url} unreachable: ${result.message}`;
};

function parseJson(page: FetchedPage): unknown {
  try {
    return JSON.parse(page.body);
  } catch {
    return undefined;
  }
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

/** A link from a page, resolved against it; only https links on the same host are followed. */
function sameHostLink(link: unknown, base: string): string | null {
  if (typeof link !== "string" || link.trim() === "") return null;
  const url = new URL(link, base);
  return url.protocol === "https:" && url.host === new URL(base).host ? url.href : null;
}

/** The links of a link_map rule, in the order of `only`. A missing key is a failure: the index changed shape. */
function linkMapUrls(follow: Extract<Follow, { kind: "link_map" }>, first: FetchedPage): { urls: string[] } | { error: string } {
  const map = field(parseJson(first), follow.map);
  const urls: string[] = [];
  for (const key of follow.only) {
    const url = sameHostLink(field(field(map, key), follow.link), first.url);
    if (url === null) return { error: `${first.url} has no ${follow.map}.${key}.${follow.link}` };
    urls.push(url);
  }
  return { urls: urls.slice(0, follow.max_pages - 1) };
}

async function fetchOne(get: PoliteGet, target: Target, url: string): Promise<FetchedPage | Exclude<PoliteResult, { kind: "ok" }>> {
  const result = await get({ url, minDelaySeconds: target.min_delay_seconds, accept: "application/json, text/html;q=0.9" });
  return result.kind === "ok" ? { url: result.url, contentType: result.contentType, body: result.body } : result;
}

const isPage = (value: FetchedPage | PoliteResult): value is FetchedPage => !("kind" in value);

function failure(result: Exclude<PoliteResult, { kind: "ok" }>, pages: FetchedPage[]): PagesResult {
  return result.kind === "refused" ? { kind: "refused", reason: FIRST_FAILURE(result), pages } : { kind: "failed", reason: FIRST_FAILURE(result), pages };
}

async function followNextLinks(get: PoliteGet, target: Target, follow: Extract<Follow, { kind: "next_link" }>, pages: FetchedPage[]): Promise<PagesResult> {
  let next = sameHostLink(field(parseJson(pages[0] as FetchedPage), follow.field), target.url);
  while (next !== null && pages.length < follow.max_pages) {
    const page = await fetchOne(get, target, next);
    if (!isPage(page)) return failure(page, pages);
    pages.push(page);
    next = sameHostLink(field(parseJson(page), follow.field), page.url);
  }
  return { kind: "ok", pages, truncated: next !== null };
}

async function followLinkMap(get: PoliteGet, target: Target, follow: Extract<Follow, { kind: "link_map" }>, pages: FetchedPage[]): Promise<PagesResult> {
  const links = linkMapUrls(follow, pages[0] as FetchedPage);
  if ("error" in links) return { kind: "failed", reason: links.error, pages };
  for (const url of links.urls) {
    const page = await fetchOne(get, target, url);
    if (!isPage(page)) return failure(page, pages);
    pages.push(page);
  }
  return { kind: "ok", pages, truncated: false };
}

/** Fetches the target's URL and every page its `follow` rule leads to, one polite request at a time. */
export async function fetchPages(target: Target, get: PoliteGet): Promise<PagesResult> {
  const first = await fetchOne(get, target, target.url);
  if (!isPage(first)) return failure(first, []);
  const pages = [first];
  if (target.follow?.kind === "next_link") return followNextLinks(get, target, target.follow, pages);
  if (target.follow?.kind === "link_map") return followLinkMap(get, target, target.follow, pages);
  return { kind: "ok", pages, truncated: false };
}

const FetchedPageSchema = z.object({ url: z.string(), contentType: z.string().nullable(), body: z.string() });

async function writeAtomic(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, contents, "utf8");
  await rename(`${path}.tmp`, path);
}

export async function savePages(path: string, pages: readonly FetchedPage[]): Promise<void> {
  await writeAtomic(path, JSON.stringify(pages));
}

export async function loadPages(path: string): Promise<FetchedPage[] | null> {
  if (!existsSync(path)) return null;
  const parsed = z.array(FetchedPageSchema).safeParse(JSON.parse(await readFile(path, "utf8")));
  return parsed.success ? parsed.data : null;
}

/** The merged extractor for a target, or null when there is none. A newer file on disk is imported afresh. */
export async function loadExtractor(extractorsDir: string, targetId: string): Promise<Extractor | "no_export" | null> {
  const path = targetPath(extractorsDir, targetId, ".ts");
  if (!existsSync(path)) return null;
  const { mtimeMs } = await stat(path);
  const module = (await import(`${pathToFileURL(path).href}?v=${Math.trunc(mtimeMs)}`)) as { extract?: unknown };
  return typeof module.extract === "function" ? (module.extract as Extractor) : "no_export";
}

/** A row's identity for change detection: everything but the date it was seen. */
const rowKey = (row: Row): string =>
  JSON.stringify(Object.entries(row).filter(([key]) => key !== "seen_date").sort(([a], [b]) => a.localeCompare(b)));

function runExtractor(extractor: Extractor, input: Parameters<Extractor>[0]): { rows: unknown[] } | { error: string } {
  try {
    const rows = extractor(input);
    return Array.isArray(rows) ? { rows } : { error: `extract returned ${typeof rows}, not an array` };
  } catch (error) {
    return { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
  }
}

/** Runs the extractor on the pages and judges the result against the last good round. Pure apart from the extractor. */
export function extractAndCheck(target: Target, pages: readonly FetchedPage[], extractor: Extractor, seenDate: string, lastGood: LastGood | null): RoundCheck {
  const ran = runExtractor(extractor, { target, pages, seenDate });
  if ("error" in ran) return { kind: "breakage", breakage: { kind: "extractor_exception", message: ran.error, details: [] } };
  const checked = checkRows(target, ran.rows, seenDate);
  if (!checked.ok) {
    return { kind: "breakage", breakage: { kind: "invalid_rows", message: `${checked.issues.length}+ rows failed validation`, details: checked.issues } };
  }
  const before = lastGood?.rows.length ?? 0;
  if (lastGood !== null && checked.rows.length * 2 < before) {
    return { kind: "breakage", breakage: { kind: "row_drop", message: `rows dropped from ${before} to ${checked.rows.length}`, details: [] } };
  }
  const known = new Set((lastGood?.rows ?? []).map(rowKey));
  const newRows = checked.rows.filter((row) => !known.has(rowKey(row)));
  const changes = lastGood === null ? [] : valueChanges(lastGood.rows, checked.rows);
  return { kind: "ok", rows: checked.rows, newRows, quiet: lastGood !== null && newRows.length === 0 && checked.rows.length === before, changes };
}

const LastGoodSchema = z.object({ at: z.string(), rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))) });

const lastGoodPath = (stateDir: string, targetId: string): string => targetPath(join(stateDir, "keeper", "last-good"), targetId, ".json");

export async function readLastGood(stateDir: string, targetId: string): Promise<LastGood | null> {
  const path = lastGoodPath(stateDir, targetId);
  if (!existsSync(path)) return null;
  const parsed = LastGoodSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
  return parsed.success ? parsed.data : null;
}

export async function writeLastGood(stateDir: string, targetId: string, lastGood: LastGood): Promise<void> {
  await writeAtomic(lastGoodPath(stateDir, targetId), JSON.stringify(lastGood));
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ROUND_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/;

const roundRowsDir = (stateDir: string, targetId: string, date: string): string => {
  if (!DATE_PATTERN.test(date)) throw new Error(`invalid date ${JSON.stringify(date)}`);
  return join(targetPath(join(stateDir, "keeper", "rows"), targetId), date);
};

/** The day's data file: <stateDir>/data/<target id>/<YYYY-MM-DD>.jsonl. The crew commits it to data/ on a branch. */
export const dataFilePath = (stateDir: string, targetId: string, date: string): string =>
  join(targetPath(join(stateDir, "data"), targetId), `${date}.jsonl`);

/** Whether any round has saved rows for this target and date yet. */
export function hasRowsFor(stateDir: string, targetId: string, date: string): boolean {
  return existsSync(roundRowsDir(stateDir, targetId, date));
}

/**
 * Saves one round's rows and rebuilds the day's data file from every round saved for that date, in
 * round order. Both writes replace whole files, so running it again for the same round (after a kill)
 * leaves the same data file: rows are never appended twice.
 */
export async function saveRoundRows(stateDir: string, targetId: string, date: string, round: string, rows: readonly Row[]): Promise<string> {
  if (!ROUND_PATTERN.test(round)) throw new Error(`invalid round id ${JSON.stringify(round)}`);
  const dir = roundRowsDir(stateDir, targetId, date);
  await writeAtomic(join(dir, `${round}.json`), JSON.stringify(rows));
  const rounds = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort((a, b) => a.localeCompare(b));
  const lines: string[] = [];
  for (const name of rounds) {
    const saved = z.array(z.record(z.string(), z.union([z.string(), z.number()]))).parse(JSON.parse(await readFile(join(dir, name), "utf8")));
    for (const row of saved) lines.push(`${JSON.stringify(row)}\n`);
  }
  const path = dataFilePath(stateDir, targetId, date);
  await writeAtomic(path, lines.join(""));
  return path;
}
