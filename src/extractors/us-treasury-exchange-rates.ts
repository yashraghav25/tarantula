/**
 * US Treasury Fiscal Data rates of exchange: one row per record date, country and currency with its
 * exchange rate. Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const RecordSchema = z.looseObject({
  record_date: z.iso.date(),
  country: z.string().trim().min(1),
  currency: z.string().trim().min(1),
  exchange_rate: z.string().trim().regex(/^-?\d+(?:\.\d+)?$/),
});
const PageSchema = z.looseObject({ data: z.array(z.unknown()) });

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const raw of body.data) {
      const parsed = RecordSchema.safeParse(raw);
      if (!parsed.success) continue;
      const rate = Number(parsed.data.exchange_rate);
      if (!Number.isFinite(rate)) continue;
      rows.push({
        record_date: parsed.data.record_date,
        country: parsed.data.country,
        currency: parsed.data.currency,
        exchange_rate: rate,
        source_url: page.url,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
