Read docs/PLAN.md first. It is the design for this project. Plan before you build, then build in small commits.

Build the project skeleton and the code half of the Gatekeeper. No extractors yet, no Builder, no Keeper.

1. Node.js project, TypeScript, ES modules, Node 22.18 or later. Use vitest for tests, zod for validation and `robots-parser` from npm for robots.txt. Use the built-in `fetch`; no HTTP library. Install `@future-agi/omega-core`, `@future-agi/omega-sdk` and `@future-agi/omega-memory` from npm; never install anything from the `@omega` scope. Use github.com/future-agi/omega as the reference, especially examples/cookbook/39 (checkpointed workflow) and 41 (nightly scheduled agent).

2. `targets.yaml` and a zod schema for it. Each target has: `id`, `kind` (`api` or `page`), `url`, `terms_url`, `fields` (list of field names it should yield), `min_delay_seconds` (default 10). Add the three targets from the "Targets for the demo" table in docs/PLAN.md, with the real URLs:
   - Azure Retail Prices API filtered to `serviceName eq 'Foundry Models'`
   - the AWS Price List offer file for AmazonBedrock (`https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/current/region_index.json`)
   - `https://openai.com/api/pricing/`
   Find each provider's terms URL and put it in `terms_url`.

3. `src/fetch/polite.ts`: the only module allowed to make network requests. It enforces the hard limits in docs/PLAN.md: one request at a time per domain, the target's minimum delay, a user agent of `tarantula/0.1 (+https://github.com/yashraghav25/tarantula)`, no cookies, no auth headers, and it never retries a 401, 403 or 429; it returns them as a typed refusal. Every other module must go through it; add a test that fails if any other file under `src/` calls `fetch` directly.

4. `src/gatekeeper/robots.ts`: fetches and caches robots.txt per domain through `polite.ts` and answers whether our user agent may fetch a URL. A missing robots.txt (404) means allowed; any other failure means not allowed.

5. `src/gatekeeper/terms.ts`: fetches the terms page through `polite.ts`, extracts readable text, stores it under `state/terms/<target id>/<sha256>.txt` and returns the hash. If the hash differs from the last approved one in `approvals/<target id>.json`, the target is `paused`.

6. `src/gatekeeper/decide.ts`: a pure function that takes the robots answer, the terms hash state, an optional model verdict `{verdict, quote, terms_url}` and the approval record, and returns `blocked`, `needs_approval`, `paused` or `cleared`, with a reason. Rules, in order: robots disallow means blocked; changed terms means paused; `forbidden` means blocked; a quote that does not appear verbatim (after whitespace normalisation) in the stored terms text turns any verdict into `unclear`; `unclear` or a missing verdict means needs_approval; `allowed` without an approval record means needs_approval; otherwise cleared. Test every rule.

7. `src/runlog.ts`: appends one JSON line per step to `runs/<YYYY-MM-DD>.jsonl` (ISO timestamp with offset, agent, step, target, outcome, detail, cost_usd). Flushes each line before returning, so a killed process loses nothing it already logged.

8. `src/night.ts`: an Omega durable workflow that, for each target, runs robots check, terms fetch, then `decide` with no model verdict yet, and logs every step. Checkpoint each step to a file-backed store under `state/`, so that if the process is killed and restarted, finished steps are not repeated and the log shows where it resumed. Add an npm script `night` that runs it once.

9. `.gitignore` must already list `.research/`; add `node_modules/`, `state/`, `.env`. Add `.env.example` with the variable names only. Add an MIT `LICENSE`. Add a short README: what it is, how to run `npm test` and `npm run night`, and a "Tools used" section that says the code was written with Tirion and planned and reviewed with Claude Code.

Keep functions small and typed, no `any`, and keep the SonarQube checks passing. Run `npm test` and fix failures before you finish. When done, list the files you created and anything you could not do.
