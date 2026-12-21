import type { PoliteGet, PoliteRequest } from "../../src/fetch/polite.ts";
import type { Verdict } from "../../src/gatekeeper/types.ts";
import type { VerdictService } from "../../src/gatekeeper/verdict.ts";
import type { Target } from "../../src/targets.ts";

const target = (id: string, host: string): Target => ({
  id,
  kind: "api",
  url: `https://${host}/prices`,
  terms_url: `https://${host}/terms`,
  fields: ["model"],
  min_delay_seconds: 0,
});

export const TARGETS: readonly Target[] = [target("alpha", "alpha.example"), target("beta", "beta.example"), target("gamma", "gamma.example")];

export interface FakeWebOptions {
  /** robots.txt bodies by host; a host without one returns 404. */
  robots?: Readonly<Record<string, string>>;
  /** A URL whose request never answers, after onHang is called. */
  hangOn?: string;
  onHang?: () => void;
}

/** A stand-in for Tirion's verdict: a fixed answer per target id (none by default), every call recorded. */
export function fakeVerdicts(answers: Readonly<Record<string, Verdict>> = {}) {
  const asked: string[] = [];
  const verdicts: VerdictService = {
    verdictFor: async ({ target }) => {
      asked.push(target.id);
      return { verdict: answers[target.id] ?? null, cached: false, reason: "fake" };
    },
    dispose: () => undefined,
  };
  return { verdicts, asked };
}

/** A fake web for the night run: no network, every request recorded. */
export function fakeWeb({ robots = {}, hangOn, onHang }: FakeWebOptions = {}) {
  const requests: PoliteRequest[] = [];
  const get: PoliteGet = async (request) => {
    requests.push(request);
    const url = new URL(request.url);
    if (request.url === hangOn) {
      onHang?.();
      setInterval(() => undefined, 1_000);
      return new Promise(() => undefined);
    }
    if (url.pathname === "/robots.txt") {
      const body = robots[url.host];
      return body === undefined
        ? { kind: "http_error", url: request.url, status: 404 }
        : { kind: "ok", url: request.url, status: 200, contentType: "text/plain", body };
    }
    const body = `<html><body><h1>Terms for ${url.host}</h1><p>Prices may be read by machines.</p></body></html>`;
    return { kind: "ok", url: request.url, status: 200, contentType: "text/html", body };
  };
  return { get, requests };
}
