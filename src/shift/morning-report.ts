/**
 * The morning report: what the night shift did, in one page someone can read in a minute. Code writes it
 * from the run log and the shift's journal only, never a model, and it claims nothing the log does not
 * show. It goes to <run log dir>/<shift id>-morning-report.md once the shift (and its data PR) is done.
 *
 * It opens with a few plain sentences (hours run, sources checked, cleared and refused, extractors built
 * and merged, rows collected, money spent), then short sections, each left out when empty: Needs you;
 * Built tonight; Refused; What changed in the data; What broke and how it ended; Quiet time.
 */
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import type { RunLogLine } from "../runlog.ts";
import type { ShiftPlan } from "./plan.ts";

/** What the report reads from one journal record. */
export type JournalEntry = { key: string; status: string; createdAt: string | null; updatedAt: string | null };

type Detail = Record<string, unknown>;
export const detailOf = (line: RunLogLine): Detail => (typeof line.detail === "object" && line.detail !== null && !Array.isArray(line.detail) ? (line.detail as Detail) : {});
export const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
export const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** The local clock time of a log timestamp (written with its own offset): "23:05". */
export const clock = (timestamp: string): string => timestamp.slice(11, 16);
const dayAndClock = (timestamp: string): string => `${timestamp.slice(0, 10)} ${clock(timestamp)}`;

/** A moment in any ISO form (a durable run's UTC `updatedAt`, say) as "YYYY-MM-DD HH:MM" in the local time of `like`, a log timestamp. */
function dayAndClockLike(moment: string, like: string): string {
  const at = Date.parse(moment);
  if (Number.isNaN(at)) return dayAndClock(moment);
  const offset = /([+-])(\d{2}):(\d{2})$/.exec(like);
  let minutes = 0;
  if (offset !== null) minutes = (offset[1] === "-" ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3]));
  return dayAndClock(new Date(at + minutes * 60_000).toISOString());
}
const usd = (amount: number): string => `$${amount.toFixed(2)}`;
export const is = (line: RunLogLine, agent: string, step: string): boolean => line.agent === agent && line.step === step;

/** The lines of one shift: from its queue (or start, or resume) line to its finish line. */
export function shiftLines(all: readonly RunLogLine[], shiftId: string): RunLogLine[] {
  const begins = all.findIndex((l) => l.agent === "shift" && ["queue", "start", "resume", "recover"].includes(l.step) && (detailOf(l).id === shiftId || detailOf(l).shift === shiftId));
  if (begins === -1) return [];
  const finish = all.findLastIndex((l) => is(l, "shift", "finish") && detailOf(l).shift === shiftId);
  return all.slice(begins, finish === -1 ? all.length : finish + 1);
}

export type Build = { target: string; kind: string; status: string; reason: string; pr: number | null; url: string | null; fix: string | null };

export function builds(lines: readonly RunLogLine[]): Build[] {
  const urls = new Map<string, string>();
  for (const l of lines.filter((line) => is(line, "builder", "pr"))) {
    const url = str(detailOf(l).url);
    if (l.target !== null && url !== null) urls.set(l.target, url);
  }
  return lines
    .filter((l) => is(l, "builder", "build") && l.target !== null)
    .map((l) => {
      const d = detailOf(l);
      const target = l.target ?? "";
      return { target, kind: str(d.kind) ?? "new", status: l.outcome, reason: str(d.reason) ?? "", pr: num(d.pr), url: urls.get(target) ?? null, fix: str(d.fix_attempt) };
    });
}

/**
 * The last Gatekeeper decision per target, in log order; a target with no decide line takes its outcome
 * from the shift's gatekeeper line, which lists every decision the shift went on.
 */
export function decisions(lines: readonly RunLogLine[]): Map<string, { outcome: string; reason: string }> {
  const found = new Map<string, { outcome: string; reason: string }>();
  for (const l of lines.filter((line) => is(line, "gatekeeper", "decide") && line.target !== null)) {
    found.set(l.target ?? "", { outcome: l.outcome, reason: str(detailOf(l).reason) ?? "" });
  }
  const pass = lines.findLast((l) => is(l, "shift", "gatekeeper"));
  const listed = pass === undefined ? undefined : detailOf(pass).decisions;
  if (typeof listed === "object" && listed !== null && !Array.isArray(listed)) {
    for (const [id, outcome] of Object.entries(listed)) {
      if (!found.has(id) && typeof outcome === "string" && outcome !== "none") found.set(id, { outcome, reason: "no reason in the log" });
    }
  }
  return found;
}

const howBuilt = (b: Build): string => {
  if (b.fix === "checks") return "fixed after a failed check";
  if (b.fix === "tests") return "fixed after failed tests";
  return "first try";
};
const prText = (b: Build): string => {
  if (b.pr === null) return "no PR";
  return b.url === null ? `PR #${b.pr}` : `[PR #${b.pr}](${b.url})`;
};

/** The shift's own line for a build left to a person; the build's line, with its PR link, says it instead. */
const NEEDS_HUMAN_REPORT = /^(new|repair) extractor needs_human: /;

/**
 * One bullet per target: what the shift logged for a person, with a PR left for a person given once, with
 * its link and the reason, where the shift first reported it.
 */
function needsYou(lines: readonly RunLogLine[], allBuilds: readonly Build[]): string[] {
  const byTarget = new Map<string, string[]>();
  const add = (target: string, text: string) => {
    const texts = byTarget.get(target) ?? [];
    if (!texts.includes(text)) texts.push(text);
    byTarget.set(target, texts);
  };
  const waitingPrs = allBuilds.filter((b) => b.status === "needs_human");
  const prLine = (b: Build) => `${prText(b)} is waiting for you: ${b.reason}`;
  for (const l of lines.filter((line) => line.outcome === "for_morning_report")) {
    const target = l.target ?? "shift";
    const why = str(detailOf(l).why) ?? "see the run log";
    const build = NEEDS_HUMAN_REPORT.test(why) ? waitingPrs.find((b) => b.target === target) : undefined;
    add(target, build === undefined ? why : prLine(build));
  }
  for (const b of waitingPrs) add(b.target, prLine(b));
  return [...byTarget].map(([target, texts]) => `- ${target}: ${texts.join("; ")}`);
}

type Resume = { at: string; lastHeartbeat: string | null; replayed: number; rerun: string[] };

/** Each recovery of a killed shift: when, and what the journal shows was replayed or run again. */
function resumes(lines: readonly RunLogLine[], journal: readonly JournalEntry[]): Resume[] {
  return lines
    .filter((l) => is(l, "shift", "resume"))
    .map((l) => {
      const at = Date.parse(l.timestamp);
      const recover = lines.findLast((r) => is(r, "shift", "recover") && Date.parse(r.timestamp) <= at);
      const before = (value: string | null) => value !== null && Date.parse(value) < at;
      const replayed = journal.filter((j) => j.status === "succeeded" && before(j.updatedAt)).length;
      const rerun = journal.filter((j) => before(j.createdAt) && !before(j.updatedAt)).map((j) => j.key);
      return { at: l.timestamp, lastHeartbeat: str(recover === undefined ? null : detailOf(recover).last_heartbeat), replayed, rerun };
    });
}

function section(title: string, items: readonly string[]): string[] {
  return items.length === 0 ? [] : [`## ${title}`, "", ...items, ""];
}

/** The report's text, from the shift's log lines and journal entries. Pure. */
export function morningReport(plan: ShiftPlan, all: readonly RunLogLine[], journal: readonly JournalEntry[] = []): string {
  const lines = shiftLines(all, plan.id);
  if (lines.length === 0) return `# Morning report: shift ${plan.id}\n\nThe run log has no lines for this shift.\n`;
  const first = lines[0] as RunLogLine;
  const last = lines.at(-1) as RunLogLine;
  const finish = lines.findLast((l) => is(l, "shift", "finish"));
  const summary = finish === undefined ? null : (detailOf(finish).summary as Detail | null | undefined) ?? null;

  const decided = decisions(lines);
  const outcomes = [...decided.values()].map((d) => d.outcome);
  const count = (outcome: string) => outcomes.filter((o) => o === outcome).length;
  const keeperRounds = lines.filter((l) => is(l, "keeper", "round") && l.target !== null);
  const refusedByServer = keeperRounds.filter((l) => l.outcome === "breakage" && detailOf(l).breakage === "refused");
  const allBuilds = builds(lines);
  const merged = allBuilds.filter((b) => b.status === "merged");
  const rowsBySource = new Map<string, number>();
  for (const l of keeperRounds.filter((line) => line.outcome === "changed" || line.outcome === "quiet")) {
    rowsBySource.set(l.target ?? "", (rowsBySource.get(l.target ?? "") ?? 0) + (num(detailOf(l).saved) ?? 0));
  }
  const rows = [...rowsBySource.values()].reduce((a, b) => a + b, 0);
  const spent = lines.reduce((total, l) => total + (num(l.cost_usd) ?? 0), 0);
  const shiftRounds = lines.filter((l) => is(l, "shift", "round"));
  const ran = shiftRounds.filter((l) => l.outcome !== "missed");
  const recovered = resumes(lines, journal);

  const hours = (Date.parse(last.timestamp) - Date.parse(first.timestamp)) / 3_600_000;
  const planned = (Date.parse(plan.endsAt) - Date.parse(plan.startedAt)) / 3_600_000;
  const intro: string[] = [
    `The shift ran ${hours.toFixed(1)} hours, from ${dayAndClock(first.timestamp)} to ${dayAndClock(last.timestamp)} (planned: ${planned.toFixed(1)} hours).`,
    `It checked ${plural(decided.size, "source")}: ${count("cleared")} cleared, ${count("blocked")} refused by robots.txt or their terms, ${count("needs_approval") + count("paused")} skipped.`,
  ];
  if (refusedByServer.length > 0) intro.push(`${plural(new Set(refusedByServer.map((l) => l.target)).size, "source")} refused our requests during the night.`);
  const fixedCount = merged.filter((b) => b.fix !== null).length;
  intro.push(
    allBuilds.length === 0
      ? "No extractor was built."
      : `The Builder finished ${plural(allBuilds.length, "build")} and merged ${merged.length}${fixedCount > 0 ? ` (${fixedCount} after a fix attempt)` : ""}.`,
  );
  intro.push(`The Keeper ran ${plural(ran.length, "round")} and collected ${plural(rows, "row")}${rowsBySource.size > 0 ? ` from ${plural(rowsBySource.size, "source")}` : ""}.`);
  intro.push(`Model calls cost ${usd(spent)}.`);
  if (finish === undefined) intro.push("The log has no finish line for this shift: it stopped before the end.");
  else if (finish.outcome !== "succeeded") intro.push(`The shift ended ${finish.outcome}: ${str(detailOf(finish).error) ?? "see the run log"}.`);
  if (recovered.length > 0) intro.push(`It was killed and resumed ${recovered.length === 1 ? "once" : `${recovered.length} times`} (see below).`);

  // Needs you: everything the shift logged for a person, and targets waiting for an approval.
  const needs = needsYou(lines, allBuilds);
  const waiting = [...decided].filter(([, d]) => d.outcome === "needs_approval").map(([id]) => id);
  if (waiting.length > 0) needs.push(`- Skipped until a person approves their terms (\`npm run inbox\`): ${waiting.join(", ")}`);
  const data = str(summary?.data);
  if (data !== null && !data.startsWith("merged") && !data.startsWith("skipped")) needs.push(`- data PR: ${data}`);

  const built = merged.map((b) => `- ${b.target}${b.kind === "repair" ? " (repair)" : ""}: ${prText(b)}, ${howBuilt(b)}`);

  const refused = [...decided].filter(([, d]) => d.outcome === "blocked").map(([id, d]) => `- ${id}: ${d.reason}`);
  for (const [id, d] of decided) {
    if (d.outcome === "needs_approval" || d.outcome === "paused") refused.push(`- ${id}: skipped: ${d.reason}`);
  }
  for (const l of refusedByServer) refused.push(`- ${l.target}: refused our request (${str(detailOf(l).message) ?? "refused"}); not fetched again that shift`);

  const changed: string[] = [...rowsBySource].filter(([, n]) => n > 0).map(([id, n]) => `- ${id}: ${plural(n, "row")} added`);
  for (const l of keeperRounds) {
    const changes = detailOf(l).changes;
    if (!Array.isArray(changes)) continue;
    for (const c of changes.slice(0, 20) as Detail[]) {
      changed.push(`- ${l.target}: ${str(c.row) ?? "?"}: ${str(c.field) ?? "?"} ${String(c.old)} → ${String(c.new)}`);
    }
  }
  if (data !== null && data.startsWith("merged")) changed.push(`- The day's rows were committed: ${data}`);

  const broke: string[] = [];
  for (const l of keeperRounds.filter((line) => line.outcome === "breakage" && detailOf(line).breakage !== "refused")) {
    const repair = allBuilds.find((b) => b.target === l.target && b.kind === "repair");
    const ended = repair === undefined ? "no repair was started" : `the repair ended ${repair.status}${repair.status === "merged" ? ` (${prText(repair)})` : `: ${repair.reason}`}`;
    broke.push(`- ${l.target}, round ${str(detailOf(l).round) ?? "?"}: ${str(detailOf(l).breakage) ?? "breakage"}: ${str(detailOf(l).message) ?? ""}; ${ended}`);
  }
  for (const b of allBuilds.filter((build) => build.status === "failed" || build.status === "budget_reached")) {
    broke.push(`- ${b.target}: the ${b.kind} extractor build ${b.status === "failed" ? "failed" : "stopped: budget spent"}: ${b.reason}`);
  }
  const reopens = new Map<string, number>();
  for (const l of lines.filter((line) => line.step === "checks" && line.outcome === "reopened")) {
    const pr = `${l.target ?? "data"} (PR #${num(detailOf(l).pr) ?? "?"})`;
    reopens.set(pr, (reopens.get(pr) ?? 0) + 1);
  }
  if (reopens.size > 0) {
    const total = [...reopens.values()].reduce((a, b) => a + b, 0);
    const each = [...reopens].map(([pr, n]) => `${pr} ${plural(n, "time")}`).join(", ");
    broke.push(`- SonarQube Cloud's check did not appear, so the crew closed and reopened PRs ${plural(total, "time")}: ${each}.`);
  }
  for (const l of keeperRounds.filter((line) => line.outcome === "fetch_failed")) broke.push(`- ${l.target}, round ${str(detailOf(l).round) ?? "?"}: the fetch failed (${str(detailOf(l).reason) ?? ""}); the next round tried again`);
  for (const r of recovered) {
    const lastSeen = r.lastHeartbeat === null ? "" : ` after it was last seen alive at ${dayAndClockLike(r.lastHeartbeat, r.at)}`;
    const rerun = r.rerun.length === 0 ? "" : ` The step${r.rerun.length === 1 ? "" : "s"} in flight at the kill ran again: ${r.rerun.join(", ")}.`;
    broke.push(`- The shift was killed${lastSeen} and resumed at ${dayAndClock(r.at)}: ${plural(r.replayed, "finished step")} replayed from the journal, not repeated.${rerun}`);
  }

  const quiet: string[] = [];
  const quietRounds = shiftRounds.filter((l) => l.outcome === "quiet").length;
  const idle = shiftRounds.filter((l) => l.outcome === "idle").length;
  const missed = shiftRounds.filter((l) => l.outcome === "missed").length;
  if (ran.length > 0) quiet.push(`- ${quietRounds} of ${plural(ran.length, "round")} found nothing new${idle > 0 ? `; ${idle} had no source to collect` : ""}.`);
  if (missed > 0) quiet.push(`- ${plural(missed, "round")} ${missed === 1 ? "was" : "were"} missed: the crew was busy when ${missed === 1 ? "it was" : "they were"} due.`);
  const beats = lines.filter((l) => is(l, "shift", "heartbeat"));
  const waitingBeats = beats.filter((l) => (str(detailOf(l).phase) ?? "").startsWith("waiting")).length;
  if (beats.length > 0) quiet.push(`- At ${waitingBeats} of ${plural(beats.length, "heartbeat")} the crew was waiting for the next round with nothing to build.`);

  return [
    `# Morning report: shift ${plan.id}`,
    "",
    intro.join(" "),
    "",
    ...section("Needs you", needs),
    ...section("Built tonight", built),
    ...section("Refused or skipped", refused),
    ...section("What changed in the data", changed),
    ...section("What broke and how it ended", broke),
    ...section("Quiet time", quiet),
  ].join("\n");
}

/** Every run log line in the directory, file by file (one per date) in order. */
export async function readLogLines(logDir: string): Promise<RunLogLine[]> {
  if (!existsSync(logDir)) return [];
  const files = (await readdir(logDir)).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort((a, b) => a.localeCompare(b));
  const lines: RunLogLine[] = [];
  for (const file of files) {
    for (const text of (await readFile(join(logDir, file), "utf8")).split("\n")) {
      if (text.trim() === "") continue;
      try {
        lines.push(JSON.parse(text) as RunLogLine);
      } catch {
        // a line cut short by a kill: the report reads the rest
      }
    }
  }
  return lines;
}

/** The shift's journal records; none when the journal cannot be read. */
export async function readShiftJournal(stateDir: string, shiftId: string): Promise<JournalEntry[]> {
  try {
    const records = await new FileOmegaDurableTaskJournalStore(join(stateDir, "shift", "journal.jsonl")).list();
    return records
      .filter((r) => r.taskId === `shift-${shiftId}`)
      .map((r) => ({ key: r.epochId, status: r.status, createdAt: r.createdAt ?? null, updatedAt: r.updatedAt ?? null }));
  } catch {
    return [];
  }
}

export const morningReportPath = (logDir: string, shiftId: string): string => join(logDir, `${shiftId}-morning-report.md`);

/** Writes the shift's morning report from its run log and journal; returns its path. */
export async function writeMorningReport(plan: ShiftPlan, logDir: string, stateDir: string): Promise<string> {
  const text = morningReport(plan, await readLogLines(logDir), await readShiftJournal(stateDir, plan.id));
  const path = morningReportPath(logDir, plan.id);
  await writeFile(path, text, "utf8");
  return path;
}
