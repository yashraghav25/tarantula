/**
 * openFDA API records, shared by the openFDA extractors: one row per result with the requested text
 * fields. Pages come from the Keeper; this never fetches. Not a target's extractor: nothing in
 * src/extractors/shared/ is loaded by the Keeper.
 */
import { z } from "zod";
import type { FetchedPage } from "../contract.ts";

/** The six recall fields every openFDA enforcement row carries, in row order. */
export const RECALL_FIELDS = [
  "recall_number",
  "classification",
  "status",
  "recalling_firm",
  "product_description",
  "report_date",
] as const;

export type RecallField = (typeof RECALL_FIELDS)[number];

const RequiredText = z.string().trim().min(1);
const ResultsPageSchema = z.looseObject({ results: z.array(z.unknown()) });

/**
 * Every complete record of every page, in page and record order, carrying only `fields` plus source_url
 * and seen_date. A record with a missing, blank or non-string field is skipped rather than given a
 * default.
 */
export function openFdaRows(
  pages: readonly FetchedPage[],
  seenDate: string,
  fields: readonly string[],
): Record<string, string>[] {
  const schema = z.looseObject(Object.fromEntries(fields.map((field) => [field, RequiredText])));
  const rows: Record<string, string>[] = [];
  for (const { url, body } of pages) {
    for (const raw of ResultsPageSchema.parse(JSON.parse(body)).results) {
      const parsed = schema.safeParse(raw);
      if (!parsed.success) continue;
      const data = parsed.data as Record<string, string>;
      const row: Record<string, string> = { source_url: url, seen_date: seenDate };
      for (const field of fields) row[field] = data[field]!;
      rows.push(row);
    }
  }
  return rows;
}

/** The recall rows: the shared reader with the six recall fields. */
export function openFdaRecallRows(pages: readonly FetchedPage[], seenDate: string): Record<string, string>[] {
  return openFdaRows(pages, seenDate, RECALL_FIELDS);
}
