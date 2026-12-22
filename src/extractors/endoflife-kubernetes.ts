/**
 * Kubernetes release cycles from the endoflife.date JSON API: one row per cycle with its release date,
 * latest patch and end-of-life date. The Keeper supplies the fetched pages; this module never fetches.
 */
import { endOfLifeRows } from "./shared/endoflife.ts";
import type { ExtractInput } from "./contract.ts";

/** Maps the Keeper's Kubernetes API pages onto the contract row shape. */
export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  return endOfLifeRows(pages, seenDate);
}
