/**
 * endoflife.date API for PostgreSQL: one row per release cycle with its release date, latest patch and
 * end-of-life date. Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const text = z.string().trim().min(1);
const CycleSchema = z.looseObject({ cycle: text, releaseDate: text, latest: text, eol: text });

export function extract(input: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of input.pages) {
    const list = z.array(z.unknown()).parse(JSON.parse(page.body));
    const dated = list.flatMap((item) => {
      const parsed = CycleSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
    for (const entry of dated) {
      rows.push({
        cycle: entry.cycle,
        release_date: entry.releaseDate,
        latest: entry.latest,
        end_of_life: entry.eol,
        source_url: page.url,
        seen_date: input.seenDate,
      });
    }
  }
  return rows;
}
