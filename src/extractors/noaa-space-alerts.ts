/**
 * NOAA SWPC space weather alerts API: one row per alert with its product id, issue time and message.
 * Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";
import { extractSwpcRows } from "./shared/swpc.ts";

const AlertSchema = z.looseObject({
  product_id: z.string().trim().min(1),
  issue_datetime: z.string().trim().min(1),
  message: z.string().trim().min(1),
});

export function extract(input: ExtractInput): unknown[] {
  return extractSwpcRows(input, AlertSchema, ({ product_id, issue_datetime, message }, source_url, seen_date) => ({
    product_id,
    issued_at: issue_datetime,
    message,
    source_url,
    seen_date,
  }));
}
