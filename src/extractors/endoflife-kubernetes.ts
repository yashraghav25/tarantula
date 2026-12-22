/**
 * endoflife.date API for Kubernetes: one row per release cycle with its release date, latest patch
 * and end-of-life date. Pages come from the Keeper; this never fetches.
 */
import type { ExtractInput } from "./contract.ts";
import { endOfLifeRows } from "./shared/endoflife.ts";

export function extract(input: ExtractInput): unknown[] {
  return endOfLifeRows(input.pages, input.seenDate);
}
