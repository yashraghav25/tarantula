/**
 * AWS Price List offer files for Amazon Bedrock Foundation Models: one row per model and region with
 * regional standard on-demand input and output text-token prices per 1M tokens. Offer pages (the region
 * index is skipped) are read through src/extractors/shared/aws-price-list.ts. Never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";
import { offerProducts, usdPerUnit } from "./shared/aws-price-list.ts";

const StandardTokenSchema = z.looseObject({
  feature: z.literal("On-demand Inference"),
  model: z.string().min(1),
  provider: z.string().min(1),
  regionCode: z.string().min(1),
  inferenceType: z.string(),
  usagetype: z.string(),
});

const SIDE_BY_INFERENCE_TYPE: Readonly<Record<string, "input" | "output">> = {
  "input tokens": "input",
  "output tokens": "output",
};

/**
 * Regional standard token usage types, both the newer `input_tokens_standard` / `output_tokens_standard`
 * form and the legacy `InputTokenCount` / `OutputTokenCount` form. Global, long-context, cache, batch,
 * provisioned and ultrafast usage types are left out.
 */
const REGIONAL_STANDARD_USAGE = /_(?:(?:input|output)_tokens_standard|(?:input|output)TokenCount)-Units$/i;

type Half = { provider: string; model: string; region: string; source_url: string; input?: number; output?: number };

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const halves = new Map<string, Half>();
  for (const product of offerProducts(pages)) {
    const parsed = StandardTokenSchema.safeParse(product.attributes);
    if (!parsed.success) continue;
    const attributes = parsed.data;
    const side = SIDE_BY_INFERENCE_TYPE[attributes.inferenceType.toLowerCase()];
    if (side === undefined || !REGIONAL_STANDARD_USAGE.test(attributes.usagetype)) continue;
    if (product.dimensions.length !== 1) continue;
    const [dimension] = product.dimensions;
    if (dimension === undefined || dimension.unit.toLowerCase() !== "1m tokens") continue;
    const usd = usdPerUnit(dimension);
    if (usd === null) continue;
    const price = Math.round(usd * 1e6) / 1e6;
    const id = `${attributes.provider}|${attributes.model}|${attributes.regionCode}`;
    const half = halves.get(id) ?? {
      provider: attributes.provider,
      model: attributes.model,
      region: attributes.regionCode,
      source_url: product.sourceUrl,
    };
    half[side] ??= price;
    halves.set(id, half);
  }
  return [...halves.values()]
    .filter((h) => h.input !== undefined && h.output !== undefined)
    .map((h) => ({
      provider: h.provider,
      model: h.model,
      region: h.region,
      input_usd_per_1m: h.input,
      output_usd_per_1m: h.output,
      source_url: h.source_url,
      seen_date: seenDate,
    }));
}
