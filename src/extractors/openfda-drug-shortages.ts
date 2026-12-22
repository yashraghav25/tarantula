/**
 * openFDA drug shortages API: one row per shortage record with its package NDC, generic name, status and
 * initial posting date. Pages come from the Keeper; this never fetches.
 */
import type { ExtractInput } from "./contract.ts";
import { openFdaRows } from "./shared/openfda-enforcement.ts";

const SHORTAGE_FIELDS = ["package_ndc", "generic_name", "status", "initial_posting_date"] as const;

export function extract(input: ExtractInput): unknown[] {
  return openFdaRows(input.pages, input.seenDate, SHORTAGE_FIELDS);
}
