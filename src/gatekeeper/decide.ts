import type { ApprovalRecord, RobotsAnswer, TermsState, Verdict } from "./types.ts";

export type Outcome = "blocked" | "needs_approval" | "paused" | "cleared";

export type Decision = {
  outcome: Outcome;
  reason: string;
  /** The verdict after the quote check: a quote not found in the terms makes it `unclear`. */
  effective_verdict: Verdict["verdict"] | null;
  /** The model's quote, for the morning report, when there was one. */
  quote?: string;
  quote_verified?: boolean;
};

export type DecideInput = {
  robots: RobotsAnswer;
  terms: TermsState;
  /** The stored text of tonight's terms, or null when there is none. */
  termsText: string | null;
  verdict?: Verdict;
  approval: ApprovalRecord | null;
};

export function normaliseWhitespace(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

/** True when the quote appears verbatim, after whitespace normalisation, in the terms text. An empty quote never does. */
export function quoteAppears(quote: string, termsText: string | null): boolean {
  const needle = normaliseWhitespace(quote);
  return needle.length > 0 && termsText !== null && normaliseWhitespace(termsText).includes(needle);
}

function quoteIsVerified(verdict: Verdict, terms: TermsState, termsText: string | null): boolean {
  return verdict.terms_url === terms.terms_url && quoteAppears(verdict.quote, termsText);
}

function decision(outcome: Outcome, reason: string, verdict: Verdict | undefined, effective: Verdict["verdict"] | null, verified?: boolean): Decision {
  const base: Decision = { outcome, reason, effective_verdict: effective };
  if (verdict === undefined) return base;
  return verified === undefined ? { ...base, quote: verdict.quote } : { ...base, quote: verdict.quote, quote_verified: verified };
}

/**
 * The Gatekeeper's decision for one target. Pure: no I/O. It decides alone: a run never waits for a person.
 * Rules, in order:
 * 1. robots.txt disallows the URL: blocked.
 * 2. the terms could not be read: paused.
 * 3. no verdict: needs_approval (skipped tonight).
 * 4. the model says `forbidden`: blocked.
 * 5. a quote missing from tonight's terms (or a verdict about another terms URL) makes the verdict `unclear`.
 * 6. `unclear` without an approval record for tonight's exact terms hash: needs_approval (skipped tonight).
 * 7. `unclear` approved for tonight's exact terms hash: cleared.
 * 8. `allowed` with its quote found word for word in tonight's terms: cleared, with no approval needed.
 * An approval for another terms hash counts for nothing: tonight's terms are judged afresh. The model can
 * clear a target only by quoting the terms exactly, and the code checks robots.txt and the quote; anything
 * not clearly allowed is skipped. Nothing overrides robots.txt, unreadable terms or `forbidden`.
 */
export function decide({ robots, terms, termsText, verdict, approval }: DecideInput): Decision {
  if (!robots.allowed) return decision("blocked", `robots.txt: ${robots.reason}`, verdict, null);
  if (terms.status === "unavailable") return decision("paused", `terms could not be checked: ${terms.reason}`, verdict, null);
  if (verdict === undefined) return decision("needs_approval", "no model verdict on the terms yet; skipped tonight", verdict, null);

  const verified = quoteIsVerified(verdict, terms, termsText);
  if (verdict.verdict === "forbidden") {
    const note = verified ? "" : " (quote not found in the stored terms)";
    return decision("blocked", `terms forbid it: "${verdict.quote}"${note}`, verdict, "forbidden", verified);
  }
  const effective = verified ? verdict.verdict : "unclear";
  const approved = approval !== null && approval.terms_sha256 === terms.sha256;
  if (effective === "unclear") {
    const why = verified ? "the model found the terms unclear" : "the quote does not appear in the stored terms";
    if (!approved) return decision("needs_approval", `${why}; skipped tonight unless a person approves these terms`, verdict, effective, verified);
    return decision("cleared", `${why}; approved by ${approval.approved_by} for these terms`, verdict, effective, verified);
  }
  return decision("cleared", `the terms allow it: "${verdict.quote}" (found word for word in tonight's terms)`, verdict, effective, verified);
}
