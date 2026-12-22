/**
 * PostgreSQL release cycles from the endoflife.date API as rows carrying each cycle's release date,
 * latest patch and end-of-life value; the Keeper supplies the pages and nothing here fetches.
 */
import type { ExtractInput } from "./contract.ts";
import { endOfLifeRows } from "./shared/endoflife.ts";

export function extract(input: ExtractInput): unknown[] {
  const { pages, seenDate } = input;
  return endOfLifeRows(pages, seenDate);
}
