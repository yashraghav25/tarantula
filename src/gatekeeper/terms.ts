import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { politeGet, type PoliteGet, type PoliteResult } from "../fetch/polite.ts";
import { hashPath, targetPath } from "../target-path.ts";
import type { Target } from "../targets.ts";
import { ApprovalRecordSchema, type ApprovalRecord, type TermsState } from "./types.ts";

/** Elements whose content is never readable text. */
const DROPPED_ELEMENTS = ["head", "script", "style", "noscript", "svg", "template", "iframe"];
/** Tags that end a line of text. Matched against the whole tag name, case-insensitively. */
const BLOCK_TAGS = new Set([
  "p", "div", "br", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "td", "th", "table", "section",
  "article", "header", "footer", "main", "nav", "aside", "blockquote", "pre", "hr", "dd", "dt",
]);
const WORD_CHAR = /\w/;
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "\u2019", lsquo: "\u2018",
  rdquo: "\u201d", ldquo: "\u201c", ndash: "\u2013", mdash: "\u2014", hellip: "\u2026", copy: "\u00a9",
};

function isTagBoundary(char: string | undefined): boolean {
  return char === undefined || char === ">" || char === "/" || /\s/.test(char);
}

/** Removes <tag ...>...</tag> for one element name, scanning linearly (no backtracking regex). */
function dropElement(html: string, tag: string): string {
  const lower = html.toLowerCase();
  const parts: string[] = [];
  let from = 0;
  let start = lower.indexOf(`<${tag}`, from);
  while (start !== -1) {
    if (isTagBoundary(lower[start + tag.length + 1])) {
      const close = lower.indexOf(`</${tag}`, start);
      const end = close === -1 ? -1 : lower.indexOf(">", close);
      parts.push(html.slice(from, start), " ");
      from = end === -1 ? html.length : end + 1;
    }
    start = lower.indexOf(`<${tag}`, Math.max(from, start + 1));
  }
  parts.push(html.slice(from));
  return parts.join("");
}

function dropComments(html: string): string {
  const parts: string[] = [];
  let from = 0;
  let start = html.indexOf("<!--");
  while (start !== -1) {
    const end = html.indexOf("-->", start + 4);
    parts.push(html.slice(from, start), " ");
    from = end === -1 ? html.length : end + 3;
    start = html.indexOf("<!--", from);
  }
  parts.push(html.slice(from));
  return parts.join("");
}

/** The run of word characters starting at `from`. */
function wordAt(html: string, from: number): string {
  let end = from;
  while (end < html.length && WORD_CHAR.test(html.charAt(end))) end++;
  return html.slice(from, end);
}

/** Whether the tag opening at `lt` is `<name` or `</name` with a block tag name. */
function isBlockTag(html: string, lt: number): boolean {
  const nameStart = html.charAt(lt + 1) === "/" ? lt + 2 : lt + 1;
  return BLOCK_TAGS.has(wordAt(html, nameStart).toLowerCase());
}

/**
 * Replaces every selected tag, from its `<` to the first `>` after it, in one left-to-right scan
 * (the same matches as a global /<[^>]*>/ replace, without backtracking). A `<` with no `>` after it
 * is left as text.
 */
function replaceTags(html: string, replacement: string, selects: (html: string, lt: number) => boolean): string {
  const parts: string[] = [];
  let from = 0;
  let lt = html.indexOf("<");
  while (lt !== -1) {
    if (selects(html, lt)) {
      const gt = html.indexOf(">", lt + 1);
      if (gt === -1) break;
      parts.push(html.slice(from, lt), replacement);
      from = gt + 1;
      lt = html.indexOf("<", from);
    } else {
      lt = html.indexOf("<", lt + 1);
    }
  }
  parts.push(html.slice(from));
  return parts.join("");
}

function decodeEntity(match: string, body: string): string {
  if (body.startsWith("#x") || body.startsWith("#X")) return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
  if (body.startsWith("#")) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
  return NAMED_ENTITIES[body.toLowerCase()] ?? match;
}

function tidyLines(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replaceAll(/[^\S\n]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

/** Readable text from an HTML page (or plain text), one block per line. */
export function extractText(body: string, contentType: string | null): string {
  if (contentType !== null && !contentType.toLowerCase().includes("html")) return tidyLines(body.replaceAll("\r", ""));
  const withoutHidden = DROPPED_ELEMENTS.reduce((html, tag) => dropElement(html, tag), dropComments(body));
  const text = replaceTags(replaceTags(withoutHidden, "\n", isBlockTag), " ", () => true)
    .replaceAll(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, decodeEntity)
    .replaceAll("\r", "");
  return tidyLines(text);
}

/**
 * Lines a page varies on every request without the terms changing. Each pattern matches a whole line
 * and is specific on purpose: anything else, including a one-word edit to the terms, still changes the
 * hash and pauses the target.
 */
const NOISE_LINES: readonly RegExp[] = [
  // Microsoft pages print a per-request trace id at the top of the body.
  /^This is the Trace Id: [0-9a-f]{16,64}$/i,
];

/** The terms text that is hashed and stored: the readable text without per-request noise lines. */
export function stableTermsText(text: string): string {
  return text
    .split("\n")
    .filter((line) => !NOISE_LINES.some((pattern) => pattern.test(line.trim())))
    .join("\n");
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export interface TermsPaths {
  stateDir: string;
  approvalsDir: string;
}

const termsDir = (stateDir: string, targetId: string): string => targetPath(join(stateDir, "terms"), targetId);
const nightFile = (stateDir: string, targetId: string, night: string): string =>
  join(termsDir(stateDir, targetId), "nights", `${night}.json`);
export const termsTextPath = (stateDir: string, targetId: string, hash: string): string =>
  hashPath(termsDir(stateDir, targetId), hash, ".txt");

async function writeAtomic(path: string, contents: string): Promise<void> {
  await writeFile(`${path}.tmp`, contents, "utf8");
  await rename(`${path}.tmp`, path);
}

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export type TermsFetch = { kind: "ok"; sha256: string; reused: boolean } | { kind: "unavailable"; reason: string };

function failureReason(result: Exclude<PoliteResult, { kind: "ok" }>): string {
  if (result.kind === "refused") return `terms page refused: ${result.reason}`;
  if (result.kind === "http_error") return `terms page returned HTTP ${result.status}`;
  return `terms page unreachable: ${result.message}`;
}

/**
 * Fetches the terms page once per target and night, stores its readable text under
 * state/terms/<id>/<sha256>.txt and returns the hash. A second call the same night reuses the
 * saved snapshot instead of fetching again.
 */
export async function fetchTerms(target: Target, stateDir: string, night: string, get: PoliteGet = politeGet): Promise<TermsFetch> {
  const saved = await readIfExists(nightFile(stateDir, target.id, night));
  if (saved !== null) return { kind: "ok", sha256: (JSON.parse(saved) as { sha256: string }).sha256, reused: true };

  const result = await get({ url: target.terms_url, minDelaySeconds: target.min_delay_seconds, accept: "text/html" });
  if (result.kind !== "ok") return { kind: "unavailable", reason: failureReason(result) };

  const text = stableTermsText(extractText(result.body, result.contentType));
  if (text.length === 0) return { kind: "unavailable", reason: "terms page has no readable text" };
  const hash = sha256(text);
  await mkdir(join(termsDir(stateDir, target.id), "nights"), { recursive: true });
  await writeAtomic(termsTextPath(stateDir, target.id, hash), text);
  await writeAtomic(nightFile(stateDir, target.id, night), JSON.stringify({ sha256: hash, url: result.url }));
  return { kind: "ok", sha256: hash, reused: false };
}

export async function readTermsText(stateDir: string, targetId: string, hash: string): Promise<string | null> {
  return readIfExists(termsTextPath(stateDir, targetId, hash));
}

export type ApprovalRead = { record: ApprovalRecord | null; problem: string | null };

/** Reads approvals/<id>.json. A missing file is no approval; an invalid one is no approval plus a problem. */
export async function readApproval(approvalsDir: string, targetId: string): Promise<ApprovalRead> {
  const path = targetPath(approvalsDir, targetId, ".json");
  const raw = await readIfExists(path);
  if (raw === null) return { record: null, problem: null };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { record: null, problem: `${path} is not valid JSON` };
  }
  const parsed = ApprovalRecordSchema.safeParse(json);
  if (!parsed.success) return { record: null, problem: `${path} is invalid: ${parsed.error.issues[0]?.message ?? "unknown"}` };
  if (parsed.data.target_id !== targetId) return { record: null, problem: `${path} names target ${parsed.data.target_id}` };
  return { record: parsed.data, problem: null };
}

/** Compares tonight's hash with the approved one. A different hash is `changed`: tonight's terms are judged afresh. */
export function termsState(termsUrl: string, fetched: TermsFetch, approval: ApprovalRecord | null): TermsState {
  if (fetched.kind === "unavailable") return { status: "unavailable", terms_url: termsUrl, reason: fetched.reason };
  if (approval === null) return { status: "unapproved", terms_url: termsUrl, sha256: fetched.sha256 };
  if (approval.terms_sha256 === fetched.sha256) return { status: "unchanged", terms_url: termsUrl, sha256: fetched.sha256 };
  return { status: "changed", terms_url: termsUrl, sha256: fetched.sha256, approved_sha256: approval.terms_sha256 };
}
