/**
 * Federal Register documents API: one row per published document with its document number, title,
 * type, publication date and HTML URL. Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const TextSchema = z.string().trim().min(1);
const ItemSchema = z.looseObject({
  document_number: TextSchema,
  title: TextSchema,
  type: TextSchema,
  publication_date: TextSchema,
  html_url: z.url({ protocol: /^https$/ }),
});
const PageSchema = z.looseObject({ results: z.array(z.unknown()) });

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const raw of body.results) {
      const parsed = ItemSchema.safeParse(raw);
      if (!parsed.success) continue;
      const item = parsed.data;
      rows.push({
        document_number: item.document_number,
        title: item.title,
        type: item.type,
        publication_date: item.publication_date,
        document_url: item.html_url,
        source_url: page.url,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
