/**
 * endoflife.date API records: one row per release cycle. Shared by the endoflife.date targets;
 * pages come from the Keeper and this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "../contract.ts";

/** Trimmed non-empty text; a source boolean is recorded as the string "true"/"false". */
const text = z.preprocess(
  (value) => (typeof value === "boolean" ? String(value) : value),
  z.string().trim().min(1),
);

const CycleSchema = z.looseObject({
  cycle: text,
  releaseDate: text,
  latest: text,
  eol: text,
});

export function extractEndOfLife({ pages, seenDate }: ExtractInput): unknown[] {
  return pages.flatMap((page) => {
    const records = z.array(z.unknown()).parse(JSON.parse(page.body));
    return records.flatMap((record) => {
      const parsed = CycleSchema.safeParse(record);
      if (!parsed.success) return [];
      const data = parsed.data;
      return [
        {
          cycle: data.cycle,
          release_date: data.releaseDate,
          latest: data.latest,
          end_of_life: data.eol,
          source_url: page.url,
          seen_date: seenDate,
        },
      ];
    });
  });
}
