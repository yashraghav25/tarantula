Two reliability fixes before the first real shift.

Connections to prices.azure.com sometimes time out: 1 of 6 probes of its robots.txt did, and a live Gatekeeper pass blocked Azure with "robots.txt unreachable: fetch failed". The Gatekeeper runs once per shift, so one dropped connection loses the target for the whole night. A Keeper round for Azure reads up to 20 pages and fails if any one of them drops.

In src/fetch/polite.ts:
1. Retry a request that ended in a network error (no HTTP response at all, including a timeout) up to 3 attempts in total. Keep the per-domain queue and wait at least the target's minimum delay before each retry, longer for the second one.
2. Give every attempt a timeout of 20 seconds, if there isn't one already.
3. Never retry anything the server answered. A 401, 403 or 429 stays a typed refusal that stops the domain, exactly as now, and other HTTP errors are returned as they are.
4. After the last attempt, return the same `network_error` as today, with the number of attempts in the message, so robots.txt still fails closed.

github.com drops connections on this machine too (two `git push` calls in a row failed with "Failed to connect to github.com port 443"). In src/builder/, retry `git push`, `git fetch` and `gh` calls that failed to connect, up to 3 attempts with a short wait, and only for connection errors. A call that may have reached GitHub before it failed must look first: check for the PR before opening it again, and check whether the PR is already merged before merging it again. While waiting for checks, a failed poll is not a failed check. Test each of these with the fake GitHub.

Tests for polite.ts, with fake timers so they stay fast: a request that fails twice and then succeeds returns ok; three failures return `network_error`; a 403 and a 429 are requested exactly once; retries respect the minimum delay; robots.txt that drops once and then returns 404 is allowed.

Make one commit for polite.ts and one for the Builder. Run `npm test` and `npm run typecheck` before you finish, and keep the SonarQube checks passing.
