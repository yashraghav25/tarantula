/**
 * Crossref REST API, newly created works: one row per work with its DOI, primary title, publisher,
 * type and creation time. Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const TextSchema = z.string().trim().min(1);
const ItemSchema = z.looseObject({
  DOI: TextSchema,
  title: z.array(TextSchema).min(1),
  publisher: TextSchema,
  type: TextSchema,
  created: z.looseObject({ "date-time": TextSchema }),
});
const PageSchema = z.looseObject({ message: z.looseObject({ items: z.array(z.unknown()) }) });

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const raw of body.message.items) {
      const parsed = ItemSchema.safeParse(raw);
      if (!parsed.success) continue;
      const item = parsed.data;
      // A work's title list starts with its primary title; a work without one is skipped.
      const [title] = item.title;
      if (title === undefined) continue;
      rows.push({
        doi: item.DOI,
        title,
        publisher: item.publisher,
        type: item.type,
        created_at: item.created["date-time"],
        source_url: page.url,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
