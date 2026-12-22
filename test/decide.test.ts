import { describe, expect, it } from "vitest";
import { decide, quoteAppears, type DecideInput } from "../src/gatekeeper/decide.ts";
import type { ApprovalRecord, TermsState, Verdict } from "../src/gatekeeper/types.ts";

const TERMS_URL = "https://a.example/terms";
const HASH = "a".repeat(64);
const TEXT = "Terms of Use\nYou may not\n  automatically or programmatically   extract data.\nPrices are public.";

const allowedRobots = { allowed: true, url: "https://a.example/x", robots_url: "https://a.example/robots.txt", reason: "ok" };
const approval: ApprovalRecord = { target_id: "demo", terms_sha256: HASH, approved_by: "yash", approved_at: "2026-12-20T09:00:00+05:30" };
const unchanged: TermsState = { status: "unchanged", terms_url: TERMS_URL, sha256: HASH };
const verdict = (v: Verdict["verdict"], quote = "Prices are public.", terms_url = TERMS_URL): Verdict => ({ verdict: v, quote, terms_url });

function input(overrides: Partial<DecideInput> = {}): DecideInput {
  return { robots: allowedRobots, terms: unchanged, termsText: TEXT, verdict: verdict("allowed"), approval, ...overrides };
}

describe("decide", () => {
  it("rule 1: robots disallow blocks, before anything else", () => {
    const result = decide(input({ robots: { ...allowedRobots, allowed: false, reason: "disallowed" }, terms: { status: "changed", terms_url: TERMS_URL, sha256: HASH, approved_sha256: "b".repeat(64) } }));
    expect(result).toMatchObject({ outcome: "blocked", reason: expect.stringMatching(/robots/) });
  });

  it("an approval for another terms hash no longer pauses the target: tonight's terms are judged afresh", () => {
    const terms: TermsState = { status: "changed", terms_url: TERMS_URL, sha256: "b".repeat(64), approved_sha256: HASH };
    expect(decide(input({ terms }))).toMatchObject({ outcome: "cleared", effective_verdict: "allowed", quote_verified: true });
    expect(decide(input({ terms, verdict: verdict("unclear") })).outcome).toBe("needs_approval");
    expect(decide(input({ terms, verdict: verdict("allowed", "made up") })).outcome).toBe("needs_approval");
    expect(decide(input({ terms, verdict: verdict("forbidden", "made up") })).outcome).toBe("blocked");
  });

  it("rule 2: terms that could not be read pause the target", () => {
    const terms: TermsState = { status: "unavailable", terms_url: TERMS_URL, reason: "HTTP 500" };
    expect(decide(input({ terms }))).toMatchObject({ outcome: "paused", reason: expect.stringMatching(/HTTP 500/) });
  });

  it("rule 3: forbidden blocks, and the quote goes with it", () => {
    const result = decide(input({ verdict: verdict("forbidden", "automatically or programmatically extract data") }));
    expect(result).toMatchObject({ outcome: "blocked", effective_verdict: "forbidden", quote_verified: true, quote: "automatically or programmatically extract data" });
  });

  it("rule 3: forbidden still blocks when its quote is not found, and says so", () => {
    const result = decide(input({ verdict: verdict("forbidden", "made up") }));
    expect(result).toMatchObject({ outcome: "blocked", quote_verified: false, reason: expect.stringMatching(/not found/) });
  });

  it("rule 4: an allowed verdict whose quote is not in the terms becomes unclear", () => {
    const result = decide(input({ verdict: verdict("allowed", "You may scrape everything."), approval: null }));
    expect(result).toMatchObject({ outcome: "needs_approval", effective_verdict: "unclear", quote_verified: false });
  });

  it("rule 4: an empty quote, missing terms text or another terms URL is never verified", () => {
    expect(decide(input({ verdict: verdict("allowed", "   ") })).effective_verdict).toBe("unclear");
    expect(decide(input({ termsText: null })).effective_verdict).toBe("unclear");
    expect(decide(input({ verdict: verdict("allowed", "Prices are public.", "https://b.example/terms") })).effective_verdict).toBe("unclear");
  });

  it("rule 4: the quote check ignores differences in whitespace only", () => {
    expect(quoteAppears("automatically or\nprogrammatically extract data.", TEXT)).toBe(true);
    expect(quoteAppears("Automatically or programmatically extract data.", TEXT)).toBe(false);
  });

  it("rule 6: an unclear verdict without an approval needs approval", () => {
    expect(decide(input({ verdict: verdict("unclear"), approval: null }))).toMatchObject({
      outcome: "needs_approval",
      effective_verdict: "unclear",
      quote_verified: true,
    });
  });

  it("rule 6: an unclear verdict with an approval for another terms hash needs approval", () => {
    const other = { ...approval, terms_sha256: "c".repeat(64) };
    expect(decide(input({ verdict: verdict("unclear"), approval: other })).outcome).toBe("needs_approval");
  });

  it("rule 7: an unclear verdict approved for tonight's exact terms hash is cleared, and says so", () => {
    const result = decide(input({ verdict: verdict("unclear") }));
    expect(result).toMatchObject({ outcome: "cleared", effective_verdict: "unclear", quote_verified: true });
    expect(result.reason).toMatch(/the model found the terms unclear/);
    expect(result.reason).toMatch(/approved by yash/);
  });

  it("an approval for tonight's terms never overrides forbidden, robots.txt, unreadable terms or a missing verdict", () => {
    const quote = "automatically or programmatically extract data";
    expect(decide(input({ verdict: verdict("forbidden", quote) })).outcome).toBe("blocked");
    expect(decide(input({ verdict: verdict("unclear"), robots: { ...allowedRobots, allowed: false } })).outcome).toBe("blocked");
    const unavailable: TermsState = { status: "unavailable", terms_url: TERMS_URL, reason: "HTTP 500" };
    expect(decide(input({ verdict: verdict("unclear"), terms: unavailable })).outcome).toBe("paused");
    expect(decide({ robots: allowedRobots, terms: unchanged, termsText: TEXT, approval }).outcome).toBe("needs_approval");
  });

  it("an allowed verdict never clears past robots.txt or unreadable terms", () => {
    expect(decide(input({ approval: null, robots: { ...allowedRobots, allowed: false } })).outcome).toBe("blocked");
    const unavailable: TermsState = { status: "unavailable", terms_url: TERMS_URL, reason: "HTTP 500" };
    expect(decide(input({ approval: null, terms: unavailable })).outcome).toBe("paused");
  });

  it("rule 5: no verdict needs approval", () => {
    expect(decide({ robots: allowedRobots, terms: unchanged, termsText: TEXT, approval })).toMatchObject({ outcome: "needs_approval", effective_verdict: null });
  });

  it("rule 8: allowed with its quote verified is cleared without an approval record, and says the terms allow it", () => {
    const terms: TermsState = { status: "unapproved", terms_url: TERMS_URL, sha256: HASH };
    const result = decide(input({ terms, approval: null }));
    expect(result).toMatchObject({ outcome: "cleared", effective_verdict: "allowed", quote_verified: true });
    expect(result.reason).toBe(`the terms allow it: "Prices are public." (found word for word in tonight's terms)`);
  });

  it("rule 8: an approval for a different hash does not matter to an allowed, verified verdict", () => {
    const terms: TermsState = { status: "unapproved", terms_url: TERMS_URL, sha256: HASH };
    expect(decide(input({ terms, approval: { ...approval, terms_sha256: "c".repeat(64) } })).outcome).toBe("cleared");
  });

  it("rule 8: allowed, verified and approved is cleared", () => {
    expect(decide(input())).toMatchObject({ outcome: "cleared", effective_verdict: "allowed", quote_verified: true });
  });
});
