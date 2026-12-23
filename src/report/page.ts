/**
 * The morning report as one self-contained web page: the night of src/report/night.ts, replayed in 3D and
 * then told in plain lists. No library, no network, no model: the styles and scripts in src/report/page/ are
 * packed into the file, so it opens from disk and from any static host.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { digitSymbols, lettering } from "./lettering.ts";
import { readNight, type Night, type Note, type PriceMove, type Source } from "./night.ts";
import { plural, readLogLines } from "../shift/morning-report.ts";
import { shiftPath } from "../target-path.ts";

const PAGE_DIR = join(import.meta.dirname, "page");
const ASSETS_DIR = join(import.meta.dirname, "..", "..", "assets");
/** In the order they depend on each other: their import lines are dropped when they are joined. */
const SCRIPTS = ["geometry.js", "painter.js", "spider.js", "world.js", "app.js"];
const SHOWN_PRICES = 12;

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const text = (value: string): string => value.replaceAll(/[&<>"']/g, (character) => ESCAPES[character] ?? character);
const number = (value: number): string => value.toLocaleString("en-US");
const heading = (words: string): string => `<h2 aria-label="${text(words)}">${lettering(words, "lettering")}</h2>`;
const sourceButton = (id: string): string => `<button type="button" class="source" data-source="${text(id)}">${text(id)}</button>`;

/** A file carried inside the page, so that the page stays a single file. */
const packed = (type: string, content: string): string => `data:${type};base64,${Buffer.from(content, "utf8").toString("base64")}`;

/** The modules as one script: a page opened from disk may not import files. */
function joined(modules: readonly string[]): string {
  return modules.map((code) => code.replaceAll(/^import .*;\r?\n/gm, "").replaceAll(/^export (?=const|function)/gm, "")).join("\n");
}

function lede(night: Night): string {
  const count = (outcome: string) => night.sources.filter((s) => s.outcome === outcome).length;
  const fed = night.sources.filter((s) => s.rows > 0).length;
  const built = night.sources.filter((s) => s.build?.status === "merged").length;
  const interruptions = night.resumed === 0 ? "without a restart" : `with ${plural(night.resumed, "restart")}`;
  return [
    `While you slept, the night crew read the terms of ${plural(night.sources.length, "site")}, left ${count("blocked")} alone because they said no, and saved ${plural(night.rows, "row").replace(/^\d+/, number(night.rows))} from ${fed}.`,
    `It built ${plural(built, "new crawler")}, ran ${night.hours.toFixed(1)} hours ${interruptions}, and spent $${night.cost.toFixed(2)}.`,
  ].join(" ");
}

function track(night: Night): string {
  const length = night.endedAt - night.startedAt;
  const x = (at: number) => (((at - night.startedAt) / length) * 1000).toFixed(1);
  const marks = night.events.flatMap((e) => {
    if (e.kind === "trouble") return [`<rect class="trouble" x="${x(e.at)}" y="4" width="3" height="36"/>`];
    return e.kind === "build" && e.text.includes("is merged") ? [`<rect class="made" x="${x(e.at)}" y="12" width="3" height="20"/>`] : [];
  });
  return `<svg viewBox="0 0 1000 44" preserveAspectRatio="none" aria-hidden="true"><rect class="bar" y="20" width="1000" height="4"/>${marks.join("")}</svg>`;
}

function clockFace(): string {
  const digit = `<svg viewBox="-8 0 70 108"><use href="#digit-0"/></svg>`;
  return `<div id="clock" aria-hidden="true">${digit}${digit}<svg viewBox="-10 0 20 108"><path d="M0 48V49M0 88V89"/></svg>${digit}${digit}</div>`;
}

function stage(night: Night, mark: string): string {
  const needed = night.needs.length === 0 ? "" : `<p><a class="to-needs" href="#needs">${plural(night.needs.length, "thing needs", "things need")} you</a></p>`;
  return `<header id="stage" data-mode="morning">
<canvas id="scene">A desert at night with a tarantula and one silk thread to each site. The lists below say the same in words.</canvas>
<div class="brand">${mark}${lettering("tarantula", "lettering")}</div>
<div class="greeting">
<div class="hello"><h1 aria-label="Good morning">${lettering("good", "lettering")}${lettering("morning", "lettering")}</h1><p>${text(lede(night))}</p>${needed}</div>
<div class="watch">${clockFace()}<p id="caption"></p></div>
</div>
<p id="tip" hidden></p>
<aside id="card" aria-label="The chosen site" hidden><button type="button" aria-label="Close">×</button><div class="card-body"></div></aside>
<div class="player">
<button type="button" id="play">Replay the night</button>
<div class="track">${track(night)}<input type="range" id="slider" min="0" max="1000" value="1000" aria-label="Time of night"></div>
<ul class="legend">
<li><i style="--swatch:#ff9a3d"></i>Cocoon: data brought home, bigger means more rows</li>
<li><i style="--swatch:#1b9a7c"></i>Cactus: the site says no</li>
<li><i style="--swatch:#a7a1d2"></i>Stone: terms unclear, skipped</li>
<li><i style="--swatch:#ff4f7b"></i>Flag: needs you</li>
</ul>
</div>
</header>`;
}

function notes(items: readonly Note[]): string {
  const rows = items.map((n) => {
    const link = n.url === null ? "" : ` <a href="${text(n.url)}">Open pull request ${text(n.url.split("/").at(-1) ?? "")}</a>`;
    return `<li>${sourceButton(n.source)}<p>${text(n.text)}${link}</p></li>`;
  });
  return `<ul class="notes">${rows.join("")}</ul>`;
}

function refused(sources: readonly Source[]): string {
  const rows = sources
    .filter((s) => s.outcome === "blocked")
    .map((s) => `<li>${sourceButton(s.id)}${s.quote === null ? "<p>Its robots.txt turns our crawler away.</p>" : `<blockquote>${text(s.quote)}</blockquote>`}</li>`);
  return `<ul class="notes">${rows.join("")}</ul>`;
}

const OUTCOMES: Readonly<Record<string, string>> = { cleared: "Allowed", blocked: "Says no" };

function crawler(source: Source): string {
  const { build } = source;
  if (build === null) return source.outcome === "cleared" ? "Had one already" : "None";
  const label = build.status === "merged" ? `Built${build.fixed ? ", second version" : ""}` : "Needs you";
  return build.url === null ? label : `<a href="${text(build.url)}">${label}, PR ${build.pr}</a>`;
}

function sourceTable(sources: readonly Source[]): string {
  const rows = sources.map((s) => `<tr><th scope="row">${sourceButton(s.id)}</th><td>${OUTCOMES[s.outcome] ?? "Unclear"}</td><td>${crawler(s)}</td><td class="number">${number(s.rows)}</td><td class="number">$${s.cost.toFixed(4)}</td></tr>`);
  return `<div class="wide"><table><thead><tr><th scope="col">Site</th><th scope="col">Terms</th><th scope="col">Crawler</th><th scope="col" class="number">Rows saved</th><th scope="col" class="number">Model cost</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

const FIELDS: Readonly<Record<string, string>> = { input_usd_per_1m: "input", output_usd_per_1m: "output" };
const change = (move: PriceMove): number => (move.before === 0 ? Number.POSITIVE_INFINITY : move.after / move.before - 1);

function priceTable(moves: readonly PriceMove[]): string {
  const rows = moves.map((m) => {
    const by = change(m);
    const shown = Number.isFinite(by) ? `${by > 0 ? "+" : "−"}${Math.abs(by * 100).toFixed(0)}%` : "new";
    return `<tr><th scope="row">${text(m.model)}</th><td>${text(FIELDS[m.field] ?? m.field)}</td><td class="number">${m.before}</td><td class="number">${m.after}</td><td class="number ${by > 0 ? "up" : "down"}">${shown}</td></tr>`;
  });
  return `<div class="wide"><table><thead><tr><th scope="col">Provider and model</th><th scope="col">Price</th><th scope="col" class="number">Before</th><th scope="col" class="number">After</th><th scope="col" class="number">Change</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

function priceSection(prices: readonly PriceMove[]): string {
  const moves = [...prices].filter((m) => m.field in FIELDS).sort((a, b) => Math.abs(change(b)) - Math.abs(change(a)));
  if (moves.length === 0) return "";
  const rest = moves.slice(SHOWN_PRICES);
  const more = rest.length === 0 ? "" : `<details><summary>Show the other ${rest.length}</summary>${priceTable(rest)}</details>`;
  return `<section>${heading("prices that moved")}<p>${plural(moves.length, "model price")} changed during the shift, in dollars per million tokens. The biggest moves come first.</p>${priceTable(moves.slice(0, SHOWN_PRICES))}${more}</section>`;
}

function section(title: string, id: string, intro: string, body: string, wanted: boolean): string {
  return wanted ? `<section id="${id}">${heading(title)}${intro === "" ? "" : `<p>${text(intro)}</p>`}${body}</section>` : "";
}

export type PageParts = { style: string; script: string; mark: string };

/** The page of one night. Pure. */
export function morningPage(night: Night, parts: PageParts): string {
  const said = night.sources.some((s) => s.outcome === "blocked");
  const data = JSON.stringify(night).replaceAll("<", String.raw`\u003c`);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Good morning: tarantula's night of ${night.date}</title>
<meta name="description" content="${text(lede(night))}">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(parts.mark)}">
<link rel="stylesheet" href="${packed("text/css", parts.style)}">
</head>
<body>
${digitSymbols()}
${stage(night, parts.mark)}
<main>
${section("needs you", "needs", "", notes(night.needs), night.needs.length > 0)}
${section("what went wrong", "wrong", "", notes(night.troubles), night.troubles.length > 0)}
${section("signs that said no", "signs", "The Gatekeeper reads each site's robots.txt and terms before anything else may fetch it. These were left alone.", refused(night.sources), said)}
${priceSection(night.prices)}
<section id="sites">${heading("every site")}<p>Choose a site to see it in the desert. A site's rows are saved in full on each date, so one collected before and after midnight counts twice.</p>${sourceTable(night.sources)}</section>
<footer><p>Written by code from the run log of shift ${text(night.shift)}. No model wrote or edited it. The same night in plain text is in ${text(night.shift)}-morning-report.md.</p></footer>
</main>
<script type="application/json" id="night">${data}</script>
<script type="module" src="${packed("text/javascript", parts.script)}"></script>
</body>
</html>
`;
}

async function pageParts(): Promise<PageParts> {
  const read = async (path: string) => (await readFile(path, "utf8")).replaceAll("\r\n", "\n");
  const [style, mark, ...scripts] = await Promise.all([read(join(PAGE_DIR, "style.css")), read(join(ASSETS_DIR, "mark.svg")), ...SCRIPTS.map((name) => read(join(PAGE_DIR, name)))]);
  return { style: style ?? "", mark: (mark ?? "").trim(), script: joined(scripts) };
}

/** Writes the page beside the run log it was read from; returns its path, or null when the log has no such shift. */
export async function writeMorningPage(logDir: string, shiftId: string): Promise<string | null> {
  const path = shiftPath(logDir, shiftId, "-morning-report.html");
  const night = readNight(await readLogLines(logDir), shiftId);
  if (night === null) return null;
  await writeFile(path, morningPage(night, await pageParts()), "utf8");
  return path;
}
