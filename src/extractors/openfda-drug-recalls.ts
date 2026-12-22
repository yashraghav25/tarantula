/**
 * openFDA drug enforcement API: one row per drug recall record with its recall number, classification,
 * status, firm, product description and report date. Pages come from the Keeper; this never fetches.
 */
import type { ExtractInput } from "./contract.ts";
import { openFdaRecallRows } from "./shared/openfda-enforcement.ts";

export function extract(input: ExtractInput): unknown[] {
  return openFdaRecallRows(input.pages, input.seenDate);
}
