# tarantula

A night crew of [Omega](https://github.com/future-agi/omega) agents that collects structured data from the web, but only from sources whose terms allow it. The demo job keeps LLM token prices current. The design is in [docs/PLAN.md](docs/PLAN.md).

This repository so far holds the project skeleton and the code half of the **Gatekeeper**, which decides whether a target may be fetched at all:

- `targets.yaml`: the targets, checked against a zod schema (`src/targets.ts`).
- `src/fetch/polite.ts`: the only code that touches the network. It sends one request at a time per domain with the target's minimum delay, uses an honest user agent, sends no cookies or auth headers, and never retries a 401, 403 or 429.
- `src/gatekeeper/robots.ts`: robots.txt check per URL. A missing robots.txt counts as allowed; any other failure counts as not allowed.
- `src/gatekeeper/terms.ts`: fetches the terms page, stores its text under `state/terms/<target>/<sha256>.txt`, and pauses the target when the hash differs from the one approved in `approvals/<target>.json`.
- `src/gatekeeper/decide.ts`: the pure decision: `blocked`, `needs_approval`, `paused` or `cleared`.
- `src/night.ts`: an Omega durable workflow that runs those checks for each target, checkpoints every step under `state/`, and resumes where it stopped if the process is killed.
- `src/runlog.ts`: one JSON line per step in `runs/<YYYY-MM-DD>.jsonl`.

No extractors, Builder or Keeper yet, and no model verdict on the terms yet, so every target currently ends at `needs_approval` (or `blocked`/`paused`).

## Run it

Needs Node.js 22.18 or later, which runs the TypeScript sources directly.

```sh
npm install
npm test          # unit tests, including a kill-and-resume test of the night run
npm run night     # one Gatekeeper pass over targets.yaml; this makes real requests
```

`npm run night` writes its log to `runs/` and its state to `state/` (git-ignored). Running it again the same night does nothing; if it was killed, it resumes from the last saved step.

An approval is a file `approvals/<target id>.json`:

```json
{ "target_id": "azure-retail-prices", "terms_sha256": "<hash from the run log>", "approved_by": "your name", "approved_at": "2026-12-21T09:00:00+05:30" }
```

## Tools used

The code was written with Tirion. It was planned and reviewed with Claude Code, which also wrote the prompts in `prompts/`.

## License

MIT, see [LICENSE](LICENSE).
