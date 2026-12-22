/**
 * openFDA food enforcement API: one row per food recall record with its recall number, classification,
 * status, firm, product description and report date. Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const RequiredText = z.string().trim().min(1);
const RecallSchema = z.looseObject({
  recall_number: RequiredText,
  classification: RequiredText,
  status: RequiredText,
  recalling_firm: RequiredText,
  product_description: RequiredText,
  report_date: RequiredText,
});
const EnforcementPageSchema = z.looseObject({ results: z.array(z.unknown()) });

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = EnforcementPageSchema.parse(JSON.parse(page.body));
    for (const raw of body.results) {
      const parsed = RecallSchema.safeParse(raw);
      if (!parsed.success) continue;
      const recall = parsed.data;
      rows.push({
        recall_number: recall.recall_number,
        classification: recall.classification,
        status: recall.status,
        recalling_firm: recall.recalling_firm,
        product_description: recall.product_description,
        report_date: recall.report_date,
        source_url: page.url,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
