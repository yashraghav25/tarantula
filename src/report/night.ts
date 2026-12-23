/**
 * What the morning report page shows, read from one shift's log lines and nothing else: the same rule as
 * the Markdown report (src/shift/morning-report.ts). Pure: the same log always gives the same page.
 */
import type { RunLogLine } from "../runlog.ts";
import { builds, clock, decisions, detailOf, is, num, plural, shiftLines, str, type Build } from "../shift/morning-report.ts";

export type SourceBuild = { startedAt: number; endedAt: number; status: string; pr: number | null; url: string | null; fixed: boolean };
export type Source = {
  id: string;
  outcome: string;
  /** In the terms' own words when the Gatekeeper found some, else its reason. */
  quote: string | null;
  reason: string;
  decidedAt: number;
  rows: number;
  cost: number;
  build: SourceBuild | null;
  collections: { at: number; saved: number }[];
};
export type NightEvent = { at: number; clock: string; kind: "start" | "decision" | "build" | "trouble" | "round" | "end"; source: string | null; text: string };
export type PriceMove = { model: string; field: string; before: number; after: number };
export type Note = { source: string; text: string; url: string | null };
export type Night = {
  shift: string;
  date: string;
  startedAt: number;
  endedAt: number;
  hours: number;
  finished: boolean;
  resumed: number;
  rounds: number;
  rows: number;
  cost: number;
  sources: Source[];
  events: NightEvent[];
  needs: Note[];
  troubles: Note[];
  prices: PriceMove[];
};

const time = (line: RunLogLine): number => Date.parse(line.timestamp);
const number = (value: number): string => value.toLocaleString("en-US");

/** A required check by the name a reader knows. */
function checkName(reason: string): string {
  return reason.includes("SonarCloud") ? "SonarQube" : "The test suite";
}

function sourceBuild(lines: readonly RunLogLine[], build: Build | undefined): SourceBuild | null {
  if (build === undefined) return null;
  const own = lines.filter((l) => l.agent === "builder" && l.target === build.target);
  const [first, last] = [own[0], own.findLast((l) => l.step === "build")];
  if (first === undefined || last === undefined) return null;
  return { startedAt: time(first), endedAt: time(last), status: build.status, pr: build.pr, url: build.url, fixed: build.fix !== null };
}

function sources(lines: readonly RunLogLine[], allBuilds: readonly Build[]): Source[] {
  return [...decisions(lines)].map(([id, decision]) => {
    const own = lines.filter((l) => l.target === id);
    const decided = own.findLast((l) => is(l, "gatekeeper", "decide"));
    const collections = own
      .filter((l) => is(l, "keeper", "round") && (num(detailOf(l).saved) ?? 0) > 0)
      .map((l) => ({ at: time(l), saved: num(detailOf(l).saved) ?? 0 }));
    return {
      id,
      outcome: decision.outcome,
      quote: decided === undefined ? null : str(detailOf(decided).quote),
      reason: decision.reason,
      decidedAt: time(decided ?? (lines[0] as RunLogLine)),
      rows: collections.reduce((total, c) => total + c.saved, 0),
      cost: own.reduce((total, l) => total + l.cost_usd, 0),
      build: sourceBuild(lines, allBuilds.find((b) => b.target === id)),
      collections,
    };
  });
}

function decisionText(line: RunLogLine): string {
  if (line.outcome === "cleared") return `${line.target} allows it. Cleared.`;
  if (line.outcome === "blocked") {
    const how = (str(detailOf(line).reason) ?? "").startsWith("robots") ? "in robots.txt" : "in its terms";
    return `${line.target} says no ${how}. Left alone.`;
  }
  return `${line.target} is unclear. Skipped until a person decides.`;
}

function buildText(line: RunLogLine): string {
  const pr = num(detailOf(line).pr);
  if (line.outcome !== "merged") return `${line.target} did not make it: ${str(detailOf(line).reason) ?? line.outcome}.`;
  const how = str(detailOf(line).fix_attempt) === null ? "Both checks passed" : "The second version passed both checks";
  return `${how}, so ${line.target} is merged${pr === null ? "" : ` (PR ${pr})`}.`;
}

function roundText(line: RunLogLine, lines: readonly RunLogLine[]): string {
  const round = str(detailOf(line).round);
  const own = lines.filter((l) => is(l, "keeper", "round") && str(detailOf(l).round) === round);
  const saved = own.reduce((total, l) => total + (num(detailOf(l).saved) ?? 0), 0);
  return `A collection round saves ${plural(saved, "row", "rows").replace(/^\d+/, number(saved))}.`;
}

type Teller = { when: (line: RunLogLine) => boolean; kind: NightEvent["kind"]; text: (line: RunLogLine, lines: readonly RunLogLine[]) => string };

const TELLERS: readonly Teller[] = [
  { when: (l) => is(l, "gatekeeper", "decide"), kind: "decision", text: decisionText },
  { when: (l) => is(l, "builder", "worktree"), kind: "build", text: (l) => `Tirion starts on a crawler for ${l.target}.` },
  { when: (l) => is(l, "builder", "build"), kind: "build", text: buildText },
  { when: (l) => is(l, "builder", "checks") && l.outcome === "failed", kind: "trouble", text: (l) => `${checkName(str(detailOf(l).reason) ?? "")} fails ${l.target}.` },
  { when: (l) => l.step === "checks" && l.outcome === "reopened", kind: "trouble", text: (l) => `SonarQube never answered on PR ${num(detailOf(l).pr) ?? "?"}. Closed and reopened to ask again.` },
  { when: (l) => is(l, "keeper", "round") && l.outcome === "fetch_failed", kind: "trouble", text: (l) => `${l.target} could not be reached. Trying again next round.` },
  { when: (l) => is(l, "keeper", "round") && l.outcome === "breakage", kind: "trouble", text: (l) => (detailOf(l).breakage === "refused" ? `${l.target} turns us away. Not asked again this shift.` : `${l.target} broke: ${str(detailOf(l).breakage) ?? "unknown"}.`) },
  { when: (l) => is(l, "shift", "resume"), kind: "trouble", text: () => "The shift was killed. It picks up from its last saved step." },
  { when: (l) => is(l, "shift", "round") && l.outcome !== "missed", kind: "round", text: roundText },
];

function events(lines: readonly RunLogLine[]): NightEvent[] {
  const first = lines[0] as RunLogLine;
  const last = lines.at(-1) as RunLogLine;
  const told = lines.flatMap((line) => {
    const teller = TELLERS.find((t) => t.when(line));
    return teller === undefined ? [] : [{ at: time(line), clock: clock(line.timestamp), kind: teller.kind, source: line.target, text: teller.text(line, lines) }];
  }).toSorted((a, b) => a.at - b.at);
  const end = is(last, "shift", "finish") ? "The shift ends. Everything it collected is on main." : "The log stops here.";
  const committed = str((detailOf(last).summary as Record<string, unknown> | null | undefined)?.data)?.startsWith("merged") === true;
  return [
    { at: time(first), clock: clock(first.timestamp), kind: "start", source: null, text: "The shift starts. Terms first, crawling later." },
    ...told,
    { at: time(last), clock: clock(last.timestamp), kind: "end", source: null, text: committed ? end : end.replace(" Everything it collected is on main.", "") },
  ];
}

/** How a build that did not pass first time went, check by check. */
function buildStory(lines: readonly RunLogLine[], build: Build): string {
  const failed = lines.filter((l) => is(l, "builder", "checks") && l.target === build.target && l.outcome === "failed").map((l) => checkName(str(detailOf(l).reason) ?? ""));
  if (failed.length === 0) return `The build ended ${build.status}: ${build.reason}.`;
  const [first, second] = failed;
  if (build.status === "merged") return `${first} failed the first version. Tirion reworked it, both checks passed, and it merged.`;
  if (second === undefined) return `${first} failed it, and it was not merged.`;
  return `${first} failed the first version. Tirion reworked it, then ${second.replace("The", "the")} failed. Red code is never merged, so it stopped there.`;
}

function refusals(lines: readonly RunLogLine[]): RunLogLine[] {
  return lines.filter((l) => is(l, "keeper", "round") && detailOf(l).breakage === "refused");
}

function refusalText(line: RunLogLine): string {
  const status = /HTTP (\d{3})/.exec(str(detailOf(line).message) ?? "")?.[1];
  return `Turned us away at ${clock(line.timestamp)}${status === undefined ? "" : ` with HTTP ${status}`}. The crew never argues with a refusal, so it was not fetched again.`;
}

function needs(lines: readonly RunLogLine[], allBuilds: readonly Build[], all: readonly Source[]): Note[] {
  const waiting = allBuilds.filter((b) => b.status !== "merged").map((b) => ({ source: b.target, text: `${b.pr === null ? "Its crawler was not finished." : `Pull request ${b.pr} is open and failing a check. Fix it or close it.`}`, url: b.url }));
  const refused = refusals(lines).map((l) => ({ source: l.target ?? "", text: "Check that it answers again before the next shift. It turned us away in the last round it was asked.", url: null }));
  const unclear = all.filter((s) => s.outcome === "needs_approval" || s.outcome === "paused").map((s) => ({ source: s.id, text: "Read its terms and decide. The Gatekeeper could not tell whether they allow this.", url: null }));
  return [...waiting, ...refused, ...unclear];
}

function troubles(lines: readonly RunLogLine[], allBuilds: readonly Build[]): Note[] {
  const found: Note[] = lines.filter((l) => is(l, "shift", "resume")).map((l) => ({ source: "the shift", text: `Killed, and resumed at ${clock(l.timestamp)} from its last saved step.`, url: null }));
  for (const b of allBuilds.filter((build) => build.status !== "merged" || build.fix !== null)) found.push({ source: b.target, text: buildStory(lines, b), url: b.url });
  for (const l of refusals(lines)) found.push({ source: l.target ?? "", text: refusalText(l), url: null });
  const unreachable = new Map<string, number>();
  for (const l of lines.filter((line) => is(line, "keeper", "round") && line.outcome === "fetch_failed")) unreachable.set(l.target ?? "", (unreachable.get(l.target ?? "") ?? 0) + 1);
  for (const [source, count] of unreachable) found.push({ source, text: `Could not be reached in ${plural(count, "round")}. Each time, the next round tried again.`, url: null });
  for (const l of lines.filter((line) => line.step === "checks" && line.outcome === "reopened")) {
    const pr = num(detailOf(l).pr);
    found.push({ source: l.target ?? "data", text: `SonarQube's check never appeared on pull request ${pr ?? "?"}, so the crew closed and reopened it to ask again.`, url: allBuilds.find((b) => b.pr === pr)?.url ?? null });
  }
  return found;
}

/** Each changed number once: its first value of the night and its last. */
function prices(lines: readonly RunLogLine[]): PriceMove[] {
  const moves = new Map<string, PriceMove>();
  for (const line of lines.filter((l) => is(l, "keeper", "round"))) {
    const changes = detailOf(line).changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes as Record<string, unknown>[]) {
      const [model, field, before, after] = [str(change.row), str(change.field), num(change.old), num(change.new)];
      if (model === null || field === null || before === null || after === null) continue;
      const key = `${model}\n${field}`;
      moves.set(key, { model, field, before: moves.get(key)?.before ?? before, after });
    }
  }
  return [...moves.values()].filter((m) => m.before !== m.after);
}

/** The night of one shift, or null when the log has no lines for it. */
export function readNight(all: readonly RunLogLine[], shift: string): Night | null {
  const lines = shiftLines(all, shift);
  const [first, last] = [lines[0], lines.at(-1)];
  if (first === undefined || last === undefined) return null;
  const allBuilds = builds(lines);
  const found = sources(lines, allBuilds);
  return {
    shift,
    date: last.timestamp.slice(0, 10),
    startedAt: time(first),
    endedAt: time(last),
    hours: (time(last) - time(first)) / 3_600_000,
    finished: is(last, "shift", "finish") && last.outcome === "succeeded",
    resumed: lines.filter((l) => is(l, "shift", "resume")).length,
    rounds: lines.filter((l) => is(l, "shift", "round") && l.outcome !== "missed").length,
    rows: found.reduce((total, s) => total + s.rows, 0),
    cost: lines.reduce((total, l) => total + l.cost_usd, 0),
    sources: found,
    events: events(lines),
    needs: needs(lines, allBuilds, found),
    troubles: troubles(lines, allBuilds),
    prices: prices(lines),
  };
}
