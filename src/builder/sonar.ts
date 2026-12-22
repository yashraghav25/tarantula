/**
 * Why SonarQube Cloud failed a crew PR, read from its public web API through polite.ts, with no
 * credentials: the quality gate's failed conditions and the PR's open issues with file, line and message.
 * It is evidence for Tirion's one fix attempt; null when neither could be read.
 */
import { z } from "zod";
import type { PoliteGet } from "../fetch/polite.ts";

export const SONAR_PROJECT = "yashraghav25_tarantula";
const SONAR_API = "https://sonarcloud.io/api";
const MIN_DELAY_SECONDS = 5;
const MAX_ISSUES = 30;

const GateSchema = z.object({
  projectStatus: z.object({
    status: z.string(),
    conditions: z
      .array(z.looseObject({ status: z.string(), metricKey: z.string(), comparator: z.string().optional(), errorThreshold: z.string().optional(), actualValue: z.string().optional() }))
      .optional(),
  }),
});
const IssuesSchema = z.object({
  total: z.number().optional(),
  issues: z.array(z.looseObject({ component: z.string(), line: z.number().optional(), message: z.string(), rule: z.string().optional(), severity: z.string().optional() })),
});

export const gateUrl = (pr: number): string => `${SONAR_API}/qualitygates/project_status?projectKey=${SONAR_PROJECT}&pullRequest=${pr}`;
export const issuesUrl = (pr: number): string => `${SONAR_API}/issues/search?componentKeys=${SONAR_PROJECT}&pullRequest=${pr}&resolved=false&ps=100`;

async function getJson<T>(get: PoliteGet, url: string, schema: z.ZodType<T>): Promise<T | null> {
  const result = await get({ url, minDelaySeconds: MIN_DELAY_SECONDS, accept: "application/json" });
  if (result.kind !== "ok") return null;
  try {
    const parsed = schema.safeParse(JSON.parse(result.body));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const COMPARATORS: Readonly<Record<string, string>> = { GT: "at most", LT: "at least" };

/** The failed quality gate conditions and the PR's open issues, one per line, or null when neither could be read. */
export async function sonarEvidence(get: PoliteGet, pr: number): Promise<string | null> {
  const [gate, issues] = await Promise.all([getJson(get, gateUrl(pr), GateSchema), getJson(get, issuesUrl(pr), IssuesSchema)]);
  if (gate === null && issues === null) return null;
  const lines: string[] = [];
  if (gate !== null) {
    lines.push(`Quality gate: ${gate.projectStatus.status}`);
    for (const c of (gate.projectStatus.conditions ?? []).filter((condition) => condition.status === "ERROR")) {
      const limit = c.errorThreshold === undefined ? "" : ` (must be ${COMPARATORS[c.comparator ?? ""] ?? c.comparator ?? ""} ${c.errorThreshold})`;
      lines.push(`- failed condition ${c.metricKey}: ${c.actualValue ?? "?"}${limit}`);
    }
  }
  if (issues !== null) {
    lines.push(`Open issues: ${issues.total ?? issues.issues.length}`);
    for (const issue of issues.issues.slice(0, MAX_ISSUES)) {
      const file = issue.component.startsWith(`${SONAR_PROJECT}:`) ? issue.component.slice(SONAR_PROJECT.length + 1) : issue.component;
      lines.push(`- ${file}${issue.line === undefined ? "" : `:${issue.line}`}: ${issue.message}${issue.rule === undefined ? "" : ` (${issue.rule})`}`);
    }
  }
  return lines.join("\n");
}
