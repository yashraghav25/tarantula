Read docs/PLAN.md and the current code. Plan first, then build in small commits. Keep SonarQube green, and run `npm test` and `npm run typecheck` before you finish. Tonight this runs unattended for at least 6 hours, so every failure path must end in a logged outcome, never a crash loop or a silent stop.

Build the Builder, the Keeper and the shift loop. The Gatekeeper stays as it is.

1. Fix two things the live run showed.
   - Microsoft's terms page hashed differently on three fetches in one afternoon, so Azure would be paused every night. Find what changes between fetches (compare two stored snapshots in state-dev/terms/azure-retail-prices/) and hash only the stable terms text: strip what varies, such as nonces, timestamps, cookie banners or rotating promos. Don't loosen the rule that a real change in the terms pauses the target. Add a test using two real snapshots that differ only in noise.
   - Keep `cost_usd` as Tirion's reported usage, and record 0 when the call failed before the provider answered.

2. Extractors. Each cleared target gets `src/extractors/<target id>.ts` exporting one function that takes the fetched body (or bodies, for a paginated API) and returns rows matching the target's `fields`, validated with zod. Every row carries `source_url` and `seen_date`. Extractors never fetch; the Keeper fetches through `polite.ts` and passes the bodies in, following pagination links such as Azure's `NextPageLink`. Each extractor has a test against a saved fixture in `test/fixtures/<target id>/`.

3. Builder: Tirion writes and repairs extractors.
   - Run Tirion headless as an Omega command-line subagent, in the same way verdict.ts does (the crew settings, `DEEPSEEK_API_KEY` only, and `sweepStaleSessions` on start-up), but in build mode, in a git worktree on a branch `crew/<target id>-<YYYYMMDD-HHmm>`, never on main.
   - Its prompt gives the target, its fields, a saved fixture fetched by the Keeper, the failing check if this is a repair, and the instruction to write or fix only `src/extractors/<target id>.ts` and its test. Use `--resume <session id>` when a repair is continued after a restart, and keep the session id in the durable run.
   - After Tirion finishes, the Builder runs the tests in the worktree. If they pass, it pushes the branch and opens a pull request with `gh`, labelled `night-crew`. Before opening one, it checks whether that branch already has a PR, so a restart never opens two.
   - It waits for the GitHub check "SonarCloud Code Analysis" and the tests on the PR. It merges (squash) only when both pass and the PR touches nothing outside `src/extractors/` and `test/`. Otherwise it leaves the PR open, labels it `needs-human`, and records why. One repair attempt per target per night; a second failure goes to the morning report.

4. Keeper: every 45 minutes, for each cleared target that has a merged extractor, fetch, extract, validate, and save the rows to `data/<target id>/<YYYY-MM-DD>.jsonl` (committed by the crew on a `crew/data-<date>` branch at the end of the shift, through the same PR path). A breakage is any of: a fetch refusal, an extractor exception, zod failures, or a row count that drops more than half from the last good run. A breakage hands the target to the Builder with the evidence. A quiet round, where nothing changed, is logged as quiet; never invent a change.

5. The shift: `npm run shift` runs the Gatekeeper pass, then Builder for any cleared target without an extractor, then Keeper rounds until the end time (`SHIFT_HOURS`, default 7), as one Omega durable run so the pull-the-plug test resumes it mid-shift without repeating a fetch, a Tirion call, a PR or a merge. Cap model spend for the whole shift with Omega's spend budget ledger at `SHIFT_BUDGET_USD` (default 2); when the cap is reached, stop calling models and keep the Keeper rounds going. If DeepSeek fails twice in a row with a provider error, switch the crew's Tirion to a local Ollama model (`OLLAMA_MODEL`, e.g. `qwen2.5-coder:7b`) for the rest of the shift, and log the switch.

6. The run log already exists; make sure the shift writes a heartbeat line at least every 15 minutes, so a quiet shift still shows it was alive.

When done, list the files you changed, the Omega APIs you used, and anything you couldn't do or test.
