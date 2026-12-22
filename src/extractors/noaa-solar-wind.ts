/**
 * NOAA SWPC solar wind speed summary API: one row per observation with its UTC time tag and
 * proton speed in km/s. Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";
import { extractSwpcRows } from "./shared/swpc.ts";

const ObservationSchema = z.looseObject({
  time_tag: z.string().trim().min(1),
  proton_speed: z.number().finite(),
});

export function extract(input: ExtractInput): unknown[] {
  return extractSwpcRows(input, ObservationSchema, ({ time_tag, proton_speed }, source_url, seen_date) => ({
    observed_at: time_tag,
    speed_km_s: proton_speed,
    source_url,
    seen_date,
  }));
}
