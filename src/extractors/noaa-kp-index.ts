/**
 * NOAA SWPC planetary K-index API: one row per 3-hour observation with its Kp value and station count.
 * Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const PageSchema = z.array(z.unknown());
const ObservationSchema = z.looseObject({
  time_tag: z.string().trim().min(1),
  Kp: z.number().finite(),
  station_count: z.number().finite(),
});

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const raw of body) {
      const parsed = ObservationSchema.safeParse(raw);
      if (!parsed.success) continue;
      const { time_tag, Kp, station_count } = parsed.data;
      rows.push({
        observed_at: time_tag,
        kp: Kp,
        station_count,
        source_url: page.url,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
