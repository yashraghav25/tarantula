import { describe, expect, it } from "vitest";
import { loadTargets, parseTargets } from "../src/targets.ts";

describe("targets.yaml", () => {
  it("loads the three demo targets", async () => {
    const targets = await loadTargets();
    expect(targets.map((t) => t.id)).toEqual(["azure-retail-prices", "aws-bedrock-price-list", "openai-pricing-page"]);
    for (const t of targets) expect(t.terms_url).toMatch(/^https:\/\//);
  });

  it("defaults min_delay_seconds to 10", () => {
    const [target] = parseTargets(
      "targets:\n  - {id: a, kind: api, url: 'https://a.example/x', terms_url: 'https://a.example/t', fields: [x]}\n",
    );
    expect(target?.min_delay_seconds).toBe(10);
  });

  it("rejects an unknown kind, a non-https url and duplicate ids", () => {
    const row = (id: string, kind = "api", url = "https://a.example/x") =>
      `  - {id: ${id}, kind: ${kind}, url: '${url}', terms_url: 'https://a.example/t', fields: [x]}\n`;
    expect(() => parseTargets(`targets:\n${row("a", "feed")}`)).toThrow();
    expect(() => parseTargets(`targets:\n${row("a", "api", "http://a.example/x")}`)).toThrow();
    expect(() => parseTargets(`targets:\n${row("a")}${row("a")}`)).toThrow(/unique/);
  });
});
