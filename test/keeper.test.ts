import { readFileSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Extractor } from "../src/extractors/contract.ts";
import type { PoliteGet, PoliteRequest, PoliteResult } from "../src/fetch/polite.ts";
import { extractAndCheck, fetchPages, saveRoundRows, valueChanges, type LastGood } from "../src/keeper/keeper.ts";
import type { Target } from "../src/targets.ts";

const SEEN = "2026-12-22";
const base: Target = {
  id: "demo",
  kind: "api",
  url: "https://a.example/prices",
  terms_url: "https://a.example/terms",
  fields: ["provider", "model", "input_usd_per_1m", "output_usd_per_1m", "source_url", "seen_date"],
  min_delay_seconds: 0,
};

function web(bodies: Readonly<Record<string, PoliteResult | string>>) {
  const requests: PoliteRequest[] = [];
  const get: PoliteGet = async (request) => {
    requests.push(request);
    const answer = bodies[request.url];
    if (answer === undefined) return { kind: "http_error", url: request.url, status: 404 };
    return typeof answer === "string" ? { kind: "ok", url: request.url, status: 200, contentType: "application/json", body: answer } : answer;
  };
  return { get, requests };
}

const row = (model: string, input = 1) => ({ provider: "P", model, input_usd_per_1m: input, output_usd_per_1m: 2, source_url: "https://a.example/prices", seen_date: SEEN });
const fixed = (rows: unknown[]): Extractor => () => rows;
const pagesOf = [{ url: base.url, contentType: null, body: "{}" }];

describe("Keeper fetch", () => {
  it("follows NextPageLink on the same host until it is empty, through polite get", async () => {
    const target: Target = { ...base, follow: { kind: "next_link", field: "NextPageLink", max_pages: 5 } };
    const { get, requests } = web({
      [base.url]: JSON.stringify({ NextPageLink: "https://a.example/prices?skip=1" }),
      "https://a.example/prices?skip=1": JSON.stringify({ NextPageLink: null }),
    });
    const result = await fetchPages(target, get);
    expect(result).toMatchObject({ kind: "ok", truncated: false });
    expect(requests.map((r) => r.url)).toEqual([base.url, "https://a.example/prices?skip=1"]);
  });

  it("stops at max_pages and never follows a link to another host", async () => {
    const loop = JSON.stringify({ NextPageLink: "https://a.example/prices" });
    const capped = await fetchPages({ ...base, follow: { kind: "next_link", field: "NextPageLink", max_pages: 3 } }, web({ [base.url]: loop }).get);
    expect(capped).toMatchObject({ kind: "ok", truncated: true });
    expect(capped.pages).toHaveLength(3);
    const away = web({ [base.url]: JSON.stringify({ NextPageLink: "https://evil.example/x" }) });
    await fetchPages({ ...base, follow: { kind: "next_link", field: "NextPageLink", max_pages: 3 } }, away.get);
    expect(away.requests).toHaveLength(1);
  });

  it("fetches the listed keys of a link map, as the AWS region index needs", async () => {
    const index = readFileSync(join(import.meta.dirname, "fixtures", "aws-bedrock-price-list", "region_index.json"), "utf8");
    const target: Target = {
      ...base,
      url: "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/current/region_index.json",
      follow: { kind: "link_map", map: "regions", link: "currentVersionUrl", only: ["us-east-1"], max_pages: 4 },
    };
    const { get, requests } = web({ [target.url]: index });
    const result = await fetchPages(target, get);
    expect(requests[1]?.url).toMatch(/^https:\/\/pricing\.us-east-1\.amazonaws\.com\/offers\/v1\.0\/aws\/AmazonBedrock\/\d+\/us-east-1\/index\.json$/);
    expect(result.kind).toBe("failed");
  });

  it("reports a 401, 403 or 429 as a refusal, keeping what it fetched before", async () => {
    const target: Target = { ...base, follow: { kind: "next_link", field: "NextPageLink", max_pages: 5 } };
    const { get } = web({
      [base.url]: JSON.stringify({ NextPageLink: "https://a.example/p2" }),
      "https://a.example/p2": { kind: "refused", url: "https://a.example/p2", status: 429, retryAfter: null, reason: "HTTP 429" },
    });
    const result = await fetchPages(target, get);
    expect(result).toMatchObject({ kind: "refused", reason: expect.stringMatching(/429/) });
    expect(result.pages).toHaveLength(1);
  });
});

describe("Keeper checks", () => {
  const last: LastGood = { at: "x", rows: [row("a"), row("b"), row("c"), row("d")] };

  it("accepts valid rows and finds what changed", () => {
    const result = extractAndCheck(base, pagesOf, fixed([row("a"), row("b", 9), row("c"), row("d")]), SEEN, last);
    expect(result).toMatchObject({ kind: "ok", quiet: false, newRows: [row("b", 9)] });
  });

  it("calls a round with the same rows quiet, and never invents a change", () => {
    const result = extractAndCheck(base, pagesOf, fixed(last.rows), SEEN, last);
    expect(result).toMatchObject({ kind: "ok", quiet: true, newRows: [] });
  });

  it.each([
    ["an extractor exception", (() => { throw new TypeError("boom"); }) as Extractor, "extractor_exception"],
    ["a row that fails zod", fixed([{ ...row("a"), input_usd_per_1m: "cheap" }]), "invalid_rows"],
    ["an extra field", fixed([{ ...row("a"), note: "x" }]), "invalid_rows"],
    ["a row count that drops by more than half", fixed([row("a")]), "row_drop"],
  ])("treats %s as a breakage", (_label, extractor, kind) => {
    expect(extractAndCheck(base, pagesOf, extractor, SEEN, last)).toMatchObject({ kind: "breakage", breakage: { kind } });
  });

  it("allows a drop to exactly half", () => {
    expect(extractAndCheck(base, pagesOf, fixed([row("a"), row("b")]), SEEN, last).kind).toBe("ok");
  });
});

describe("Keeper value changes", () => {
  it("pairs rows by their text fields and gives each changed number's old and new value", () => {
    const before = [row("a", 3), row("b", 1)];
    const after = [row("a", 2.5), row("b", 1), row("c", 9)];
    expect(valueChanges(before, after)).toEqual([{ row: "P / a", field: "input_usd_per_1m", old: 3, new: 2.5 }]);
    expect(valueChanges([], after)).toEqual([]);
  });

  it("are part of an ok check against the last good round", () => {
    const checked = extractAndCheck(base, pagesOf, fixed([row("a", 2.5)]), SEEN, { at: "x", rows: [row("a", 3)] });
    expect(checked).toMatchObject({ kind: "ok", changes: [{ row: "P / a", field: "input_usd_per_1m", old: 3, new: 2.5 }] });
  });
});

describe("Keeper data file", () => {
  it("rebuilds the day's file from every round, so saving a round twice adds nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-keeper-"));
    await saveRoundRows(dir, "demo", SEEN, "s1-r000", [row("a"), row("b")]);
    await saveRoundRows(dir, "demo", SEEN, "s1-r001", [row("b", 3)]);
    const path = await saveRoundRows(dir, "demo", SEEN, "s1-r001", [row("b", 3)]);
    const lines = (await readFile(path, "utf8")).trimEnd().split("\n").map((l) => JSON.parse(l) as unknown);
    expect(lines).toEqual([row("a"), row("b"), row("b", 3)]);
    expect(path).toBe(join(dir, "data", "demo", `${SEEN}.jsonl`));
    await expect(saveRoundRows(dir, "../x", SEEN, "r", [])).rejects.toThrow();
  });
});
