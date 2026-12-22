/**
 * endoflife.date API records, shared by the extractors of every endoflife.date target: one row per
 * release cycle with its release date, latest patch and end-of-life date. Pages come from the Keeper;
 * this never fetches. Not a target's extractor: nothing in src/extractors/shared/ is loaded by the Keeper.
 */
import { z } from "zod";
import type { FetchedPage } from "../contract.ts";

const PageSchema = z.array(z.unknown());

/** A date string from the source, trimmed and non-empty. */
const TextSchema = z.string().trim().min(1);

/** `eol` is a date string, or a boolean where the source marks a cycle as end-of-life. */
const CycleSchema = z.looseObject({
  cycle: TextSchema,
  releaseDate: TextSchema,
  latest: TextSchema,
  eol: z.union([TextSchema, z.boolean()]),
});

/**
 * Every usable release cycle of every page, in page and record order. A record missing a field or
 * carrying a non-string, non-boolean value for one is skipped; a boolean end-of-life becomes
 * "true"/"false", as the targets store it.
 */
export function endOfLifeRows(pages: readonly FetchedPage[], seenDate: string): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const raw of body) {
      const parsed = CycleSchema.safeParse(raw);
      if (!parsed.success) continue;
      const { cycle, releaseDate, latest, eol } = parsed.data;
      rows.push({
        cycle,
        release_date: releaseDate,
        latest,
        end_of_life: typeof eol === "boolean" ? String(eol) : eol,
        source_url: page.url,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
