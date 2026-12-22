import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USER_AGENT, createPoliteGet, type PoliteResult } from "../src/fetch/polite.ts";
import { createRobotsChecker } from "../src/gatekeeper/robots.ts";

interface Call {
  url: string;
  init: RequestInit;
  at: number;
}

function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

function fakeFetch(respond: (url: string) => Response | Promise<Response>, clock: { now: () => number }) {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init: init ?? {}, at: clock.now() });
    return respond(url);
  };
  return { fetch, calls };
}

describe("politeGet", () => {
  it("sends the project user agent, omits credentials and sends no cookie or auth header", async () => {
    const clock = fakeClock();
    const { fetch, calls } = fakeFetch(() => new Response("hi", { status: 200 }), clock);
    const get = createPoliteGet({ fetch, ...clock });

    const result = await get({ url: "https://a.example/x", minDelaySeconds: 10 });

    expect(result).toMatchObject({ kind: "ok", status: 200, body: "hi" });
    const init = calls[0]?.init;
    const headers = new Headers(init?.headers);
    expect(headers.get("user-agent")).toBe(USER_AGENT);
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("authorization")).toBeNull();
    expect(init?.credentials).toBe("omit");
  });

  it("waits the minimum delay between two requests to the same domain", async () => {
    const clock = fakeClock();
    const { fetch, calls } = fakeFetch(() => new Response("ok"), clock);
    const get = createPoliteGet({ fetch, ...clock });

    await get({ url: "https://a.example/1", minDelaySeconds: 10 });
    clock.advance(3_000);
    await get({ url: "https://a.example/2", minDelaySeconds: 10 });
    await get({ url: "https://b.example/1", minDelaySeconds: 10 });

    expect(calls.map((c) => c.at)).toEqual([0, 10_000, 10_000]);
  });

  it("runs one request at a time per domain, but different domains side by side", async () => {
    const clock = fakeClock();
    const inFlight = new Map<string, number>();
    const peak = new Map<string, number>();
    const fetch: typeof globalThis.fetch = async (input) => {
      const host = new URL(String(input)).host;
      inFlight.set(host, (inFlight.get(host) ?? 0) + 1);
      peak.set(host, Math.max(peak.get(host) ?? 0, inFlight.get(host) ?? 0));
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight.set(host, (inFlight.get(host) ?? 1) - 1);
      return new Response("ok");
    };
    const get = createPoliteGet({ fetch, ...clock });

    await Promise.all([
      get({ url: "https://a.example/1", minDelaySeconds: 0 }),
      get({ url: "https://a.example/2", minDelaySeconds: 0 }),
      get({ url: "https://a.example/3", minDelaySeconds: 0 }),
      get({ url: "https://b.example/1", minDelaySeconds: 0 }),
    ]);

    expect(peak.get("a.example")).toBe(1);
    expect(peak.get("b.example")).toBe(1);
  });

  it.each([401, 403, 429])("returns %i as a refusal, never retries it and blocks the domain", async (status) => {
    const clock = fakeClock();
    const { fetch, calls } = fakeFetch(
      () => new Response("no", { status, headers: { "retry-after": "120" } }),
      clock,
    );
    const get = createPoliteGet({ fetch, ...clock });

    const first = await get({ url: "https://a.example/x", minDelaySeconds: 0 });
    const second = await get({ url: "https://a.example/y", minDelaySeconds: 0 });

    expect(first).toMatchObject({ kind: "refused", status, retryAfter: "120" });
    expect(second).toMatchObject({ kind: "refused", status, url: "https://a.example/y" });
    expect(calls).toHaveLength(1);
  });

  it("returns other error statuses and network failures as typed results", async () => {
    const clock = fakeClock();
    const fetch: typeof globalThis.fetch = async (input) => {
      if (String(input).endsWith("/boom")) throw new TypeError("fetch failed");
      return new Response("missing", { status: 404 });
    };
    const get = createPoliteGet({ fetch, ...clock });

    expect(await get({ url: "https://a.example/gone", minDelaySeconds: 0 })).toEqual({
      kind: "http_error",
      url: "https://a.example/gone",
      status: 404,
    });
    expect(await get({ url: "https://a.example/boom", minDelaySeconds: 0 })).toEqual({
      kind: "network_error",
      url: "https://a.example/boom",
      message: "fetch failed (3 attempts)",
    });
  });

  it("follows a redirect through the same gate and gives up after three", async () => {
    const clock = fakeClock();
    const { fetch, calls } = fakeFetch((url) => {
      if (url === "https://a.example/old") return new Response(null, { status: 301, headers: { location: "/new" } });
      if (url === "https://a.example/new") return new Response("moved here");
      return new Response(null, { status: 302, headers: { location: "/loop" } });
    }, clock);
    const get = createPoliteGet({ fetch, ...clock });

    expect(await get({ url: "https://a.example/old", minDelaySeconds: 1 })).toMatchObject({
      kind: "ok",
      url: "https://a.example/new",
      body: "moved here",
    });
    expect(calls.map((c) => c.at)).toEqual([0, 1_000]);
    expect(await get({ url: "https://a.example/loop", minDelaySeconds: 0 })).toMatchObject({ kind: "network_error" });
  });
});

describe("politeGet retries", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  type Answer = Response | "drop" | "hang";

  /** A fetch that gives the scripted answers in order (the last one repeats), recording when each call came. */
  function scripted(answers: readonly (() => Answer)[]) {
    const calls: { url: string; at: number }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), at: Date.now() });
      const answer = (answers[Math.min(calls.length, answers.length) - 1] ?? (() => "drop" as const))();
      if (answer === "drop") throw new TypeError("fetch failed");
      if (answer === "hang") {
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
      }
      return answer;
    };
    return { get: createPoliteGet({ fetch }), calls };
  }

  async function settled<T>(promise: Promise<T>): Promise<T> {
    await vi.runAllTimersAsync();
    return promise;
  }

  const drop = () => "drop" as const;
  const ok = () => new Response("prices");

  it("returns ok when a request drops twice and then succeeds", async () => {
    const { get, calls } = scripted([drop, drop, ok]);
    const result = await settled(get({ url: "https://a.example/x", minDelaySeconds: 0 }));
    expect(result).toMatchObject({ kind: "ok", body: "prices" });
    expect(calls).toHaveLength(3);
  });

  it("returns network_error, naming the attempts, after three failures", async () => {
    const { get, calls } = scripted([drop]);
    const result = await settled(get({ url: "https://a.example/x", minDelaySeconds: 0 }));
    expect(result).toEqual({ kind: "network_error", url: "https://a.example/x", message: "fetch failed (3 attempts)" });
    expect(calls).toHaveLength(3);
  });

  it("waits at least the minimum delay before a retry, and longer before the second", async () => {
    const { get, calls } = scripted([drop, drop, ok]);
    await settled(get({ url: "https://a.example/x", minDelaySeconds: 10 }));
    expect(calls.map((c) => c.at)).toEqual([0, 10_000, 30_000]);
  });

  it("aborts an attempt after 20 seconds and retries it as a dropped connection", async () => {
    const { get, calls } = scripted([() => "hang"]);
    const result = await settled(get({ url: "https://a.example/x", minDelaySeconds: 0 }));
    expect(result).toMatchObject({ kind: "network_error", message: "no response within 20 s (3 attempts)" });
    expect(calls.map((c) => c.at)).toEqual([0, 25_000, 55_000]);
  });

  it.each([403, 429])("requests a %i exactly once", async (status) => {
    const { get, calls } = scripted([() => new Response("no", { status }), ok]);
    const result = await settled(get({ url: "https://a.example/x", minDelaySeconds: 0 }));
    expect(result).toMatchObject({ kind: "refused", status });
    expect(calls).toHaveLength(1);
  });

  it("returns another HTTP error as it is, without retrying", async () => {
    const { get, calls } = scripted([() => new Response("oops", { status: 503 }), ok]);
    const result: PoliteResult = await settled(get({ url: "https://a.example/x", minDelaySeconds: 0 }));
    expect(result).toEqual({ kind: "http_error", url: "https://a.example/x", status: 503 });
    expect(calls).toHaveLength(1);
  });

  it("allows a URL whose robots.txt drops once and then returns 404", async () => {
    const { get, calls } = scripted([drop, () => new Response("missing", { status: 404 })]);
    const answer = await settled(createRobotsChecker(get)("https://prices.example/api", 10));
    expect(answer).toMatchObject({ allowed: true, reason: "no robots.txt (404)" });
    expect(calls.map((c) => c.url)).toEqual(["https://prices.example/robots.txt", "https://prices.example/robots.txt"]);
  });
});
