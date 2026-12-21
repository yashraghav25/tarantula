Read docs/PLAN.md and the code you wrote for prompt 01. Plan first, then build in small commits. Keep the SonarQube checks passing and run `npm test` and `npm run typecheck` before you finish.

Three changes. Use the APIs that `@future-agi/omega-core` already exports; check examples/cookbook in github.com/future-agi/omega for how each is meant to be used.

1. Use Omega's own durability instead of our checkpoint file.
   - Replace `src/checkpoint-store.ts` with Omega's durable run machinery: `FileDurableRunStore` with `DurableRunController` and `DurableRunWorker` (cookbook 39, 40 and 44). The night run is a durable run that a worker claims and resumes after a crash.
   - Turn the tool journal on (a file-backed journal such as `FileOmegaDurableTaskJournalStore`, or whatever cookbook 44 uses), so a tool call that finished before a kill is never run again, even when the kill lands in the middle of a step. Remove the comment saying no journal is used.
   - Keep the existing test that kills a child process mid-run and restarts it. Extend it to assert from the journal and the run log that no finished tool call ran twice.

2. Tirion gives the terms verdict, as an Omega command-line subagent.
   - Add `src/gatekeeper/verdict.ts`. It runs Tirion headless through Omega's subagent supervisor (cookbook 52: `createShellSubagentProfile`, `SubagentSupervisor`, `FileSubagentSessionStore` under `state/`, and `sweepStaleSessions` on start-up with a fixed supervisor id).
   - The command: `tirion --prompt @<prompt file> --mode ask --format result-json --prompt-permission-mode fail-on-ask --timeout 300`. The prompt file contains the stored terms text and asks for exactly one JSON object `{"verdict": "allowed" | "forbidden" | "unclear", "quote": "<verbatim sentence from the terms>", "terms_url": "<url>"}` about whether automated, programmatic retrieval of the target URL is permitted. Parse `final_text` with zod. Anything that does not parse means no verdict.
   - Exit code 75 means the provider dropped and a retry is safe: retry once after a delay. Any other failure means no verdict, which `decide` already turns into `needs_approval`.
   - Cache verdicts by terms SHA-256 under `state/verdicts/`, so the same terms text is never sent to the model twice. Log each Tirion call with its `session_id`, outcome and `usage` cost in `cost_usd`.
   - The crew's Tirion must never use the developer's own sign-in. Run it with `TIRION_SETTINGS_PATH` pointing to a crew settings file whose provider profile reads its API key from an environment variable (`DEEPSEEK_API_KEY`). Look up Tirion's own docs for the settings format. Commit an example settings file with no secrets, and add the variable to `.env.example`.
   - Wire it into the night workflow between the terms step and `decide`.

3. Approval inbox.
   - `npm run inbox` lists every target whose last decision was `needs_approval`, with the model's verdict and verified quote.
   - `npm run approve -- <target id> --by <name>` writes `approvals/<target id>.json` with the current terms SHA-256, who approved and when. It refuses if the target's last decision was `blocked`.
   - Use Omega's approval building blocks (cookbook 13, durable approval inbox) if they fit; if they don't, say why in your summary.

Also: dev and test runs must not write to `runs/`. Read the log directory from `RUN_LOG_DIR`, default `runs/`. Make the tests use a temp directory, and make `npm run night:dev` write to `runs-dev/`, which is git-ignored. Delete the dev log Tirion wrote earlier at `runs/2026-12-21.jsonl` and leave `runs/` for real shifts only.

When done, list the files you changed, which Omega APIs you used for each part, and anything you could not do.
