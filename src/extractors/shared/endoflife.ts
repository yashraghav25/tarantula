/**
 * endoflife.date API records: one row per release cycle. Shared by the endoflife.date targets;
 * pages come from the Keeper and this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "../contract.ts";

const PageSchema = z.array(z.unknown());

/** A date string, or a source boolean recorded as "true"/"false". */
const EndOfLifeSchema = z.union([
  z.string().trim().min(1),
  z.boolean().transform((value) => (value ? "true" : "false")),
]);

const CycleSchema = z.looseObject({
  cycle: z.string().trim().min(1),
  releaseDate: z.string().trim().min(1),
  latest: z.string().trim().min(1),
  eol: EndOfLifeSchema,
});

export function extractEndOfLife({ pages, seenDate }: ExtractInput): unknown[] {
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
        end_of_life: eol,
        source_url: page.url,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
