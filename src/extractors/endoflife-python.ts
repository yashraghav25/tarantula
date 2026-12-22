/**
 * endoflife.date API for Python: one row per release cycle with its release date, latest patch and
 * end-of-life date. Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const PageSchema = z.array(z.unknown());
const CycleSchema = z.looseObject({
  cycle: z.string().trim().min(1),
  releaseDate: z.string().trim().min(1),
  latest: z.string().trim().min(1),
  eol: z.string().trim().min(1),
});

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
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
