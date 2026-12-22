/**
 * AWS Price List offer files for Amazon Comprehend: one row per product and on-demand price dimension,
 * including each tier's dimension. Reading the standard offer rows is shared with every AWS price list
 * target (src/extractors/shared/aws-price-list.ts). Never fetches.
 */
import type { ExtractInput } from "./contract.ts";
import { standardOfferRows } from "./shared/aws-price-list.ts";

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  return standardOfferRows(pages, seenDate);
}
