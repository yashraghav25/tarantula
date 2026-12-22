/**
 * The contract every extractor in src/extractors/<target id>.ts meets. Tirion (the Builder) writes and
 * repairs extractors; this file is the part it does not touch.
 *
 * An extractor never fetches. The Keeper fetches every page through polite.ts and passes them in:
 *
 *     export function extract(input: ExtractInput): unknown[]
 *
 * It returns one plain object per row with exactly the target's `fields`. The Keeper validates every
 * row with `rowSchemaFor(target)`; a row that fails is a breakage, never silently dropped.
 */
import { z } from "zod";
import { numberFieldsOf, type Target } from "../targets.ts";

export interface FetchedPage {
  url: string;
  contentType: string | null;
  body: string;
}

export interface ExtractInput {
  target: Target;
  /** Every body the Keeper fetched this round, in order: the first is `target.url`. */
  pages: readonly FetchedPage[];
  /** The date the pages were fetched, YYYY-MM-DD: every row's `seen_date`. */
  seenDate: string;
}

export type Extractor = (input: ExtractInput) => unknown[];

export type Row = Record<string, string | number>;

/** Every row carries where it came from and when it was seen, whatever the target's field list says. */
export const REQUIRED_FIELDS = ["source_url", "seen_date"] as const;

/** One field's rule. `numberFields` are the target's `number_fields`: finite numbers. */
export function fieldSchema(field: string, numberFields: readonly string[] = []): z.ZodType<string | number> {
  if (field === "source_url") return z.url({ protocol: /^https$/ });
  if (field === "seen_date") return z.iso.date();
  if (field.endsWith("_usd_per_1m")) return z.number().finite().nonnegative();
  if (numberFields.includes(field)) return z.number().finite();
  return z.string().trim().min(1);
}

/** The zod schema for one row of a target: exactly its fields plus source_url and seen_date, no others. */
export function rowSchemaFor(target: Target): z.ZodType<Row> {
  const fields = [...new Set([...target.fields, ...REQUIRED_FIELDS])];
  const numberFields = numberFieldsOf(target);
  return z.strictObject(Object.fromEntries(fields.map((field) => [field, fieldSchema(field, numberFields)])));
}

export type RowCheck = { ok: true; rows: Row[] } | { ok: false; issues: string[] };

/** Validates every row; returns the first few problems when any row fails. */
export function checkRows(target: Target, rows: readonly unknown[], seenDate: string): RowCheck {
  const schema = rowSchemaFor(target);
  const valid: Row[] = [];
  const issues: string[] = [];
  rows.forEach((row, index) => {
    const parsed = schema.safeParse(row);
    if (!parsed.success) {
      issues.push(`row ${index}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(row)"} ${i.message}`).join("; ")}`);
    } else if (parsed.data.seen_date !== seenDate) {
      issues.push(`row ${index}: seen_date ${parsed.data.seen_date} is not ${seenDate}`);
    } else {
      valid.push(parsed.data);
    }
  });
  return issues.length === 0 ? { ok: true, rows: valid } : { ok: false, issues: issues.slice(0, 10) };
}
