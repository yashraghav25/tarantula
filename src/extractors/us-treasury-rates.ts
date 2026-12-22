/**
 * US Treasury Fiscal Data average interest rates: one row per record date and security with its
 * average interest rate percent. Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const ItemSchema = z.looseObject({
  record_date: z.iso.date(),
  security_type_desc: z.string().trim().min(1),
  security_desc: z.string().trim().min(1),
  avg_interest_rate_amt: z.string().trim().regex(/^-?\d+(?:\.\d+)?$/),
});
const PageSchema = z.looseObject({ data: z.array(z.unknown()) });

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const raw of body.data) {
      const parsed = ItemSchema.safeParse(raw);
      if (!parsed.success) continue;
      const rate = Number(parsed.data.avg_interest_rate_amt);
      if (!Number.isFinite(rate)) continue;
      rows.push({
        record_date: parsed.data.record_date,
        security_type: parsed.data.security_type_desc,
        security: parsed.data.security_desc,
        average_rate_percent: rate,
        source_url: page.url,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
