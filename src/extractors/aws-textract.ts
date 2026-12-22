/**
 * Amazon Textract pricing offer: each product's on-demand price dimensions become rows, read through the
 * shared AWS Price List helper (src/extractors/shared/aws-price-list.ts). The Keeper fetches pages.
 */
import type { ExtractInput } from "./contract.ts";
import { standardOfferRows } from "./shared/aws-price-list.ts";

export function extract(input: ExtractInput): unknown[] {
  return standardOfferRows(input.pages, input.seenDate);
}
