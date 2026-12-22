/**
 * endoflife.date API for PostgreSQL: one row per release cycle with its release date, latest patch and
 * end-of-life date. Pages come from the Keeper; this never fetches.
 */
import type { ExtractInput } from "./contract.ts";
import { extractCycles } from "./shared/endoflife-date.ts";

export function extract(input: ExtractInput): unknown[] {
  return extractCycles(input);
}
