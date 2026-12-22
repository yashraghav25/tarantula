import { z } from "zod";

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/, "expected a lowercase hex SHA-256");

/** Gatekeeper rule 1: whether robots.txt lets our user agent fetch one URL. */
export const RobotsAnswerSchema = z.object({
  allowed: z.boolean(),
  url: z.string(),
  robots_url: z.string(),
  reason: z.string(),
});
export type RobotsAnswer = z.infer<typeof RobotsAnswerSchema>;

/** Gatekeeper rules 2 and 5: tonight's terms hash compared with the last approved one. */
export const TermsStateSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unapproved"), terms_url: z.string(), sha256: Sha256 }),
  z.object({ status: z.literal("unchanged"), terms_url: z.string(), sha256: Sha256 }),
  z.object({ status: z.literal("changed"), terms_url: z.string(), sha256: Sha256, approved_sha256: Sha256 }),
  z.object({ status: z.literal("unavailable"), terms_url: z.string(), reason: z.string() }),
]);
export type TermsState = z.infer<typeof TermsStateSchema>;

/** Gatekeeper rule 3: what the read-only model says about the terms. */
export const VerdictSchema = z.object({
  verdict: z.enum(["allowed", "forbidden", "unclear"]),
  quote: z.string(),
  terms_url: z.string(),
});
export type Verdict = z.infer<typeof VerdictSchema>;

/** Gatekeeper rule 4: a person's approval of one terms hash, kept in approvals/<target id>.json; it settles an `unclear` verdict. */
export const ApprovalRecordSchema = z.object({
  target_id: z.string(),
  terms_sha256: Sha256,
  approved_by: z.string().min(1),
  approved_at: z.iso.datetime({ offset: true }),
});
export type ApprovalRecord = z.infer<typeof ApprovalRecordSchema>;
