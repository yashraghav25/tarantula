import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/aws-bedrock-foundation-models.ts";
import { SEEN, validRows } from "./helpers.ts";

const FILES = ["page-1.json", "page-2.json", "page-3.json", "page-4.json"];

describe("aws-bedrock-foundation-models extractor", () => {
  it("pairs regional standard on-demand input and output token prices per region", async () => {
    const rows = await validRows("aws-bedrock-foundation-models", extract, FILES);
    expect(rows).toHaveLength(117);
    expect(rows.every((r) => r.seen_date === SEEN && String(r.source_url).endsWith(`/${r.region}/index.json`))).toBe(true);

    const row = (model: string, region: string) => rows.find((r) => r.model === model && r.region === region);
    expect(row("Claude Opus 4.5", "us-east-1")).toMatchObject({ provider: "Anthropic", input_usd_per_1m: 5.5, output_usd_per_1m: 27.5 });
    expect(row("OpenAI GPT-5.4", "us-east-1")).toMatchObject({ provider: "OpenAI", input_usd_per_1m: 2.75, output_usd_per_1m: 16.5 });
    expect(row("Command R+", "us-east-1")).toMatchObject({ provider: "Cohere", input_usd_per_1m: 3, output_usd_per_1m: 15 });
    expect(row("Jurassic Ultra", "us-west-2")).toMatchObject({ provider: "AI21 Labs", input_usd_per_1m: 18.8, output_usd_per_1m: 18.8 });
    expect(row("Claude Fable 5", "eu-central-1")).toMatchObject({ provider: "Anthropic", input_usd_per_1m: 11, output_usd_per_1m: 55 });
  });

  it("skips cache, long-context, global-only and unpaired offer products", async () => {
    const rows = await validRows("aws-bedrock-foundation-models", extract, FILES);
    const row = (model: string, region: string) => rows.find((r) => r.model === model && r.region === region);

    expect(rows.some((r) => r.model === "Embed v4")).toBe(false);
    expect(row("OpenAI GPT-6 Luna", "eu-central-1")).toBeUndefined();
    expect(row("OpenAI GPT-6 Luna", "us-east-1")).toMatchObject({ input_usd_per_1m: 0.11, output_usd_per_1m: 0.55 });
    expect(new Set(rows.map((r) => `${String(r.provider)}|${String(r.model)}|${String(r.region)}`)).size).toBe(rows.length);
  });
});
