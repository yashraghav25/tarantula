/**
 * US Treasury Fiscal Data debt to the penny: one row per record date with total public debt
 * outstanding in USD. Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const ItemSchema = z.looseObject({
  record_date: z.iso.date(),
  tot_pub_debt_out_amt: z.string().trim().regex(/^\d+(?:\.\d+)?$/),
});
const PageSchema = z.looseObject({ data: z.array(z.unknown()) });

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const raw of body.data) {
      const parsed = ItemSchema.safeParse(raw);
      if (!parsed.success) continue;
      const totalDebt = Number(parsed.data.tot_pub_debt_out_amt);
      if (!Number.isFinite(totalDebt)) continue;
      rows.push({
        record_date: parsed.data.record_date,
        total_debt_usd: totalDebt,
        source_url: page.url,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
