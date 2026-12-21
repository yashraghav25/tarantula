import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRows, type Extractor, type FetchedPage, type Row } from "../../src/extractors/contract.ts";
import { loadTargets, type Target } from "../../src/targets.ts";

export const SEEN = "2026-12-22";

export async function target(id: string): Promise<Target> {
  const found = (await loadTargets()).find((t) => t.id === id);
  if (found === undefined) throw new Error(`no target ${id} in targets.yaml`);
  return found;
}

/** The saved real responses in test/fixtures/<id>/, with the URLs in its urls.json, in order. */
export function fixturePages(id: string, files: readonly string[]): FetchedPage[] {
  const dir = join(import.meta.dirname, "..", "fixtures", id);
  const urls = JSON.parse(readFileSync(join(dir, "urls.json"), "utf8")) as string[];
  return files.map((file, i) => ({ url: urls[i] ?? "", contentType: "application/json", body: readFileSync(join(dir, file), "utf8") }));
}

/** Runs an extractor on its fixture and returns the rows, failing on any row the Keeper would reject. */
export async function validRows(id: string, extractor: Extractor, files: readonly string[]): Promise<Row[]> {
  const t = await target(id);
  const checked = checkRows(t, extractor({ target: t, pages: fixturePages(id, files), seenDate: SEEN }), SEEN);
  if (!checked.ok) throw new Error(checked.issues.join("\n"));
  return checked.rows;
}
