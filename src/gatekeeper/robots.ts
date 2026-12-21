import robotsParser from "robots-parser";
import { USER_AGENT, politeGet, type PoliteGet, type PoliteResult } from "../fetch/polite.ts";
import type { RobotsAnswer } from "./types.ts";

export type { RobotsAnswer } from "./types.ts";

type Policy = { kind: "allow_all"; reason: string } | { kind: "deny_all"; reason: string } | { kind: "rules"; text: string };

function robotsUrlFor(url: string): string {
  return new URL("/robots.txt", url).href;
}

function policyFrom(result: PoliteResult): Policy {
  switch (result.kind) {
    case "ok":
      return { kind: "rules", text: result.body };
    case "http_error":
      return result.status === 404
        ? { kind: "allow_all", reason: "no robots.txt (404)" }
        : { kind: "deny_all", reason: `robots.txt returned HTTP ${result.status}` };
    case "refused":
      return { kind: "deny_all", reason: `robots.txt refused: ${result.reason}` };
    case "network_error":
      return { kind: "deny_all", reason: `robots.txt unreachable: ${result.message}` };
  }
}

function answer(url: string, robotsUrl: string, policy: Policy): RobotsAnswer {
  if (policy.kind !== "rules") {
    return { allowed: policy.kind === "allow_all", url, robots_url: robotsUrl, reason: policy.reason };
  }
  const allowed = robotsParser(robotsUrl, policy.text).isAllowed(url, USER_AGENT) === true;
  const reason = allowed ? "robots.txt allows this URL" : "robots.txt disallows this URL for our user agent";
  return { allowed, url, robots_url: robotsUrl, reason };
}

export type RobotsChecker = (url: string, minDelaySeconds: number) => Promise<RobotsAnswer>;

/** Fetches robots.txt once per origin (through polite.ts) and answers per URL. */
export function createRobotsChecker(get: PoliteGet = politeGet): RobotsChecker {
  const cache = new Map<string, Promise<Policy>>();
  return async (url, minDelaySeconds) => {
    const robotsUrl = robotsUrlFor(url);
    let policy = cache.get(robotsUrl);
    if (policy === undefined) {
      policy = get({ url: robotsUrl, minDelaySeconds, accept: "text/plain" }).then(policyFrom);
      cache.set(robotsUrl, policy);
    }
    return answer(url, robotsUrl, await policy);
  };
}
