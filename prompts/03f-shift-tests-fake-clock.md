Make the shift tests reliable. test/shift.test.ts fails about one run in five, even alone, because its rounds are 2.5 real seconds apart: when git is slow, a round starts late and is logged as `missed`. The Builder runs this whole suite in its worktree during a shift, so one random failure throws away a good extractor.

Change only test files.

1. In test/fixtures/shift-world.ts give the shift a simulated clock: it starts at the real time and moves forward only when `sleep(ms)` is called, by `ms`, without really waiting. Use it for `now`, `newPlan`, and the services' `now` and `sleep`.
2. In test/shift.test.ts and test/fixtures/shift-child.ts use the real round interval of 45 minutes, now that waiting costs nothing. In the kill test the child and the resumed shift each start their own clock at the real time.
3. Heartbeats and the stale-run check still use real timers. Keep the heartbeat assertion with an interval short enough to fire during the run.
4. Do not weaken or remove any assertion, and do not add retries.

Check it: run `npm test` three times in a row, then run `npm test` and `npm run typecheck` at the same time. All must pass.

Make one commit, and keep the SonarQube checks passing.
