/**
 * AWS Price List offer files for Amazon Transcribe: one row per product and on-demand price dimension.
 * Reading the offer files is shared with every AWS price list target (src/extractors/shared/aws-price-list.ts).
 * Never fetches.
 */
import type { ExtractInput } from "./contract.ts";
import { offerPriceRows } from "./shared/aws-price-list.ts";

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  return offerPriceRows(pages, seenDate);
}
