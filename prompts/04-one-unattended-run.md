The crew gets one real run of 7 hours with nobody there: no approval, no answer, no restart by hand. It must keep doing useful work all night on a list of about 40 sources. Three changes to the engine. Make one commit for each.

1. The Gatekeeper decides alone. A run must never wait for, or depend on, a person.
   - In `decide` (src/gatekeeper/decide.ts), an `allowed` verdict whose quote is verified in tonight's terms is `cleared` without an approval record. The reason says the terms allow it.
   - `unclear`, an unverified quote, or no verdict stays `needs_approval`: the target is skipped tonight and the shift goes on. An approval already in `approvals/` for tonight's exact terms hash still clears an `unclear` target, as now.
   - An approval for another hash no longer pauses the target. Tonight's terms are judged afresh, as if there were no approval. The verdict step in src/night/workflow.ts must then ask for a verdict in that case too. `paused` stays for terms that could not be read.
   - robots.txt, `forbidden` and unreadable terms still stop a target whatever else is true.
   - Update the rules comment, README and docs/PLAN.md, which both say a model can never clear a target on its own. Say plainly what replaced that: the code checks robots.txt and that the quote is in the terms word for word, and anything not clearly allowed is skipped.

2. Builds and Keeper rounds share the night. Today src/shift/run.ts finishes every build before round 0, so a long list of targets makes the early rounds `missed`.
   - Replace the two phases with one loop. When a round is due, run it. Otherwise, if a cleared target still has no extractor and has not been tried this shift, build the next one, in targets.yaml order. Otherwise sleep until the next round.
   - A build in progress is never interrupted. A round that comes due meanwhile runs as soon as the build ends.
   - Start no new build, first try or repair, in the last 40 minutes. Log each target not reached once, as `for_morning_report`.
   - Journal each choice (round, build or wait) as a step before acting on it, so a killed shift replays the same order and repeats no fetch, Tirion call, PR or merge.
   - Lower `BUILD_TIMEOUT_SECONDS` to 900, `CHECKS_TIMEOUT_MS` to 15 minutes and `PER_CALL_CAP_USD` to 0.15: one stuck build must not eat the night.
   - Test on the simulated clock: 12 targets to build with 6-minute builds, no missed round; a kill in the middle of a build and another between a build and a round, both resumed with nothing repeated; no build started in the last 40 minutes.

3. Two optional settings for each target in targets.yaml.
   - `refresh: round | daily`, default `round`. A `daily` target is collected in the first round after its extractor is on main, and not again that shift once a round has succeeded. Fetching data that changes once a day every 45 minutes is pointless and impolite. The round's log line lists it as `daily_done`, which counts as quiet.
   - `number_fields: [..]`, default empty: names from `fields` whose values must be finite numbers. `fieldSchema` in src/extractors/contract.ts uses it, `_usd_per_1m` fields keep their rule, and every other field stays a non-empty string. A name that is not in `fields` is a schema error.
   - Name the number fields in the Builder's prompt.

Do not change targets.yaml's list of targets here; that is the next prompt.

Run `npm test` and `npm run typecheck` before you finish, and keep the SonarQube checks passing.
