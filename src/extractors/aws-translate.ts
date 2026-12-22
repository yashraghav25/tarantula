/**
 * AWS Price List offer files for Amazon Translate: one row per product and on-demand price dimension.
 * Reading the standard offer rows is shared with every AWS price list target
 * (src/extractors/shared/aws-price-list.ts). Never fetches.
 */
import type { ExtractInput } from "./contract.ts";
import { standardOfferRows } from "./shared/aws-price-list.ts";

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  return standardOfferRows(pages, seenDate);
}
