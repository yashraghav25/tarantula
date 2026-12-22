/**
 * The only module allowed to touch the network (test/no-direct-fetch.test.ts enforces it).
 *
 * Hard limits from docs/PLAN.md, Gatekeeper rule 6:
 * - one request at a time per domain, with the target's minimum delay between requests;
 * - an honest user agent naming the project;
 * - no cookies and no auth headers: callers cannot pass headers at all;
 * - a 401, 403 or 429 is never retried. It comes back as a typed refusal, and every later
 *   request to that domain in this process is refused without touching the network.
 *
 * Only a request that got no HTTP response at all (a dropped connection or a timeout) is tried
 * again: up to 3 attempts, each through the same per-domain queue, waiting at least the minimum
 * delay before a retry and twice that before the second. Anything the server answered is returned
 * as it is. Every attempt is aborted after 20 seconds.
 */

export const USER_AGENT = "tarantula/0.1 (+https://github.com/yashraghav25/tarantula)";

const REFUSAL_STATUSES = [401, 403, 429] as const;
const MAX_REDIRECTS = 3;
const DEFAULT_TIMEOUT_MS = 20_000;
export const MAX_ATTEMPTS = 3;
/** The shortest wait before the first retry; the second waits twice as long. */
const RETRY_BASE_SECONDS = 5;

/** Seconds to wait after a failed attempt before retry `retry` (1 or 2). */
export function retryDelaySeconds(minDelaySeconds: number, retry: number): number {
  return Math.max(minDelaySeconds, RETRY_BASE_SECONDS) * retry;
}

export type RefusalStatus = (typeof REFUSAL_STATUSES)[number];

export type PoliteResult =
  | { kind: "ok"; url: string; status: number; contentType: string | null; body: string }
  | { kind: "refused"; url: string; status: RefusalStatus; retryAfter: string | null; reason: string }
  | { kind: "http_error"; url: string; status: number }
  | { kind: "network_error"; url: string; message: string };

export interface PoliteRequest {
  url: string;
  minDelaySeconds: number;
  accept?: string;
}

export type PoliteGet = (request: PoliteRequest) => Promise<PoliteResult>;

export interface PoliteDeps {
  fetch: typeof globalThis.fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  timeoutMs: number;
}

const defaultDeps: PoliteDeps = {
  fetch: (input, init) => globalThis.fetch(input, init),
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs: DEFAULT_TIMEOUT_MS,
};

function isRefusal(status: number): status is RefusalStatus {
  return (REFUSAL_STATUSES as readonly number[]).includes(status);
}

function isRedirect(status: number): boolean {
  return status >= 300 && status < 400;
}

function hostOf(url: string): string {
  return new URL(url).host.toLowerCase();
}

/** Serialises work per host and spaces requests by at least the caller's minimum delay. */
class DomainGate {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly lastFinished = new Map<string, number>();
  private readonly deps: PoliteDeps;

  constructor(deps: PoliteDeps) {
    this.deps = deps;
  }

  run<T>(host: string, minDelaySeconds: number, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(host) ?? Promise.resolve();
    const result = previous.then(() => this.spaced(host, minDelaySeconds, task));
    this.tails.set(
      host,
      result.then(
        () => undefined,
        () => undefined,
      ),
    );
    return result;
  }

  private async spaced<T>(host: string, minDelaySeconds: number, task: () => Promise<T>): Promise<T> {
    const last = this.lastFinished.get(host);
    if (last !== undefined) {
      const wait = last + minDelaySeconds * 1000 - this.deps.now();
      if (wait > 0) await this.deps.sleep(wait);
    }
    try {
      return await task();
    } finally {
      this.lastFinished.set(host, this.deps.now());
    }
  }
}

function buildInit(accept: string | undefined, signal: AbortSignal): RequestInit {
  return {
    method: "GET",
    headers: { "user-agent": USER_AGENT, accept: accept ?? "*/*" },
    credentials: "omit",
    redirect: "manual",
    signal,
  };
}

type Hop = PoliteResult | { kind: "redirect"; location: string };

async function toHop(url: string, response: Response): Promise<Hop> {
  const { status } = response;
  if (isRefusal(status)) {
    return { kind: "refused", url, status, retryAfter: response.headers.get("retry-after"), reason: `HTTP ${status}` };
  }
  const location = response.headers.get("location");
  if (isRedirect(status) && location !== null) {
    return { kind: "redirect", location: new URL(location, url).href };
  }
  if (status >= 200 && status < 300) {
    return { kind: "ok", url, status, contentType: response.headers.get("content-type"), body: await response.text() };
  }
  return { kind: "http_error", url, status };
}

export function createPoliteGet(overrides: Partial<PoliteDeps> = {}): PoliteGet {
  const deps: PoliteDeps = { ...defaultDeps, ...overrides };
  const gate = new DomainGate(deps);
  const blocked = new Map<string, Extract<PoliteResult, { kind: "refused" }>>();

  /** One request and its response, aborted after the timeout (body included). */
  async function fetchOnce(url: string, accept: string | undefined): Promise<Hop> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`no response within ${deps.timeoutMs / 1000} s`)), deps.timeoutMs);
    try {
      return await toHop(url, await deps.fetch(url, buildInit(accept, controller.signal)));
    } finally {
      clearTimeout(timer);
    }
  }

  /** One attempt through the domain's queue, spaced at least `delaySeconds` after the domain's last request. */
  async function attempt(url: string, request: PoliteRequest, delaySeconds: number): Promise<Hop> {
    const host = hostOf(url);
    const earlier = blocked.get(host);
    if (earlier !== undefined) {
      return { ...earlier, url, reason: `${host} refused us earlier with HTTP ${earlier.status}; not retrying` };
    }
    return gate.run(host, delaySeconds, async () => {
      try {
        const result = await fetchOnce(url, request.accept);
        if (result.kind === "refused") blocked.set(host, result);
        return result;
      } catch (error) {
        return { kind: "network_error", url, message: error instanceof Error ? error.message : String(error) };
      }
    });
  }

  /** Up to MAX_ATTEMPTS attempts, retrying only when there was no HTTP response at all. */
  async function hop(url: string, request: PoliteRequest): Promise<Hop> {
    let result = await attempt(url, request, request.minDelaySeconds);
    for (let retry = 1; result.kind === "network_error" && retry < MAX_ATTEMPTS; retry++) {
      result = await attempt(url, request, retryDelaySeconds(request.minDelaySeconds, retry));
    }
    if (result.kind !== "network_error") return result;
    return { ...result, message: `${result.message} (${MAX_ATTEMPTS} attempts)` };
  }

  return async function politeGet(request: PoliteRequest): Promise<PoliteResult> {
    let url = request.url;
    for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
      const result = await hop(url, request);
      if (result.kind !== "redirect") return result;
      url = result.location;
    }
    return { kind: "network_error", url, message: `more than ${MAX_REDIRECTS} redirects` };
  };
}

/** The process-wide polite client. Every module that needs the network uses this one. */
export const politeGet: PoliteGet = createPoliteGet();
