/**
 * Shared shape for NOAA SWPC JSON feeds: every page is a JSON array of observation objects.
 * Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "../contract.ts";

const PageSchema = z.array(z.unknown());

/** Parses each page as an array, keeps observations matching `itemSchema`, and maps them to rows. */
export function extractSwpcRows<Shape extends z.ZodRawShape>(
  { pages, seenDate }: ExtractInput,
  itemSchema: z.ZodObject<Shape>,
  toRow: (item: z.infer<z.ZodObject<Shape>>, source_url: string, seen_date: string) => unknown,
): unknown[] {
  return pages.flatMap((page) => {
    const body = PageSchema.parse(JSON.parse(page.body));
    return body.flatMap((raw) => {
      const parsed = itemSchema.safeParse(raw);
      return parsed.success ? [toRow(parsed.data, page.url, seenDate)] : [];
    });
  });
}
