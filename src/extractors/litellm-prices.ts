/**
 * LiteLLM model_prices_and_context_window.json: one row per model entry with both an input and an
 * output price per token and a provider. Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const EntrySchema = z.looseObject({
  litellm_provider: z.string().trim().min(1),
  input_cost_per_token: z.number().finite().nonnegative(),
  output_cost_per_token: z.number().finite().nonnegative(),
});

const PageSchema = z.record(z.string(), z.unknown());

/** The file's schema example, not a model: it carries placeholder strings and zero prices. */
const SAMPLE_KEY = "sample_spec";

/** Prices are per token in USD; the target reports USD per 1M tokens. */
function perMillion(costPerToken: number): number {
  return Number((costPerToken * 1_000_000).toPrecision(12));
}

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const [model, raw] of Object.entries(body)) {
      if (model.trim() === "" || model === SAMPLE_KEY) continue;
      const entry = EntrySchema.safeParse(raw);
      if (!entry.success) continue;
      rows.push({
        provider: entry.data.litellm_provider.trim(),
        model,
        input_usd_per_1m: perMillion(entry.data.input_cost_per_token),
        output_usd_per_1m: perMillion(entry.data.output_cost_per_token),
        source_url: page.url,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
