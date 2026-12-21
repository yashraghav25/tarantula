import { describe, expect, it } from "vitest";
import type { PoliteGet, PoliteRequest, PoliteResult } from "../src/fetch/polite.ts";
import { createRobotsChecker } from "../src/gatekeeper/robots.ts";

function fakeGet(result: PoliteResult) {
  const requests: PoliteRequest[] = [];
  const get: PoliteGet = async (request) => {
    requests.push(request);
    return result;
  };
  return { get, requests };
}

const ok = (body: string): PoliteResult => ({
  kind: "ok",
  url: "https://a.example/robots.txt",
  status: 200,
  contentType: "text/plain",
  body,
});

describe("robots check", () => {
  it("follows the rules for our user agent", async () => {
    const { get } = fakeGet(ok("User-agent: *\nAllow: /\n\nUser-agent: tarantula\nDisallow: /private/\n"));
    const mayFetch = createRobotsChecker(get);

    expect((await mayFetch("https://a.example/public/x", 10)).allowed).toBe(true);
    expect((await mayFetch("https://a.example/private/x", 10)).allowed).toBe(false);
  });

  it("fetches robots.txt once per origin", async () => {
    const { get, requests } = fakeGet(ok("User-agent: *\nDisallow:\n"));
    const mayFetch = createRobotsChecker(get);

    await Promise.all([mayFetch("https://a.example/1", 10), mayFetch("https://a.example/2", 10)]);
    await mayFetch("https://a.example/3", 10);

    expect(requests).toEqual([{ url: "https://a.example/robots.txt", minDelaySeconds: 10, accept: "text/plain" }]);
  });

  it("treats a missing robots.txt (404) as allowed", async () => {
    const { get } = fakeGet({ kind: "http_error", url: "https://a.example/robots.txt", status: 404 });
    expect(await createRobotsChecker(get)("https://a.example/x", 10)).toMatchObject({ allowed: true });
  });

  it.each<PoliteResult>([
    { kind: "http_error", url: "https://a.example/robots.txt", status: 500 },
    { kind: "http_error", url: "https://a.example/robots.txt", status: 410 },
    { kind: "refused", url: "https://a.example/robots.txt", status: 403, retryAfter: null, reason: "HTTP 403" },
    { kind: "network_error", url: "https://a.example/robots.txt", message: "timeout" },
  ])("treats any other failure as not allowed ($kind)", async (result) => {
    const { get } = fakeGet(result);
    expect(await createRobotsChecker(get)("https://a.example/x", 10)).toMatchObject({ allowed: false });
  });
});
