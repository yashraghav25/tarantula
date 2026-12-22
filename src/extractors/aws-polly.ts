/**
 * AWS Price List offer files for Amazon Polly: one row per product and on-demand price dimension.
 * Reading the offer files is shared with every AWS price list target (src/extractors/shared/aws-price-list.ts).
 * Never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";
import { offerProducts, usdPerUnit } from "./shared/aws-price-list.ts";

const AttributesSchema = z.looseObject({
  servicename: z.string().optional(),
  servicecode: z.string().optional(),
  regionCode: z.string().optional(),
  usagetype: z.string().optional(),
});

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: Record<string, string | number>[] = [];
  for (const product of offerProducts(pages)) {
    const parsed = AttributesSchema.safeParse(product.attributes);
    if (!parsed.success) continue;
    const attributes = parsed.data;
    const service = nonEmpty(attributes.servicename) ?? nonEmpty(attributes.servicecode);
    const region = nonEmpty(attributes.regionCode);
    const usageType = nonEmpty(attributes.usagetype);
    const sku = nonEmpty(product.sku);
    if (service === undefined || region === undefined || usageType === undefined || sku === undefined) continue;
    for (const dimension of product.dimensions) {
      const unit = nonEmpty(dimension.unit);
      const description = nonEmpty(dimension.description);
      const price = usdPerUnit(dimension);
      if (unit === undefined || description === undefined || price === null) continue;
      rows.push({
        service,
        sku,
        region,
        usage_type: usageType,
        unit,
        description,
        price_usd: price,
        source_url: product.sourceUrl,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
