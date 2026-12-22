/**
 * AWS Price List offer files for Amazon Kendra: one row per product and on-demand price dimension.
 * The region index is skipped and the standard offer-row reading lives in src/extractors/shared/aws-price-list.ts.
 * Never fetches.
 */
import type { ExtractInput } from "./contract.ts";
import { standardOfferRows } from "./shared/aws-price-list.ts";

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  return standardOfferRows(pages, seenDate);
}
