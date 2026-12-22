/**
 * Frankfurter exchange rate API: one row per quoted currency in a base currency's latest rates.
 * Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const PageSchema = z.looseObject({
  base: z.string().trim().min(1),
  date: z.string().trim().min(1),
  rates: z.record(z.string(), z.unknown()),
});

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const [rawCurrency, rawRate] of Object.entries(body.rates)) {
      const currency = rawCurrency.trim();
      if (currency === "") continue;
      if (typeof rawRate !== "number" || !Number.isFinite(rawRate)) continue;
      rows.push({
        base: body.base,
        currency,
        rate: rawRate,
        rate_date: body.date,
        source_url: page.url,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
