Three things measured on the laptop that will run the crew for 7 hours. Make one commit for each.

1. The Gatekeeper's saved state grows with the square of the number of targets. `saveCheckpoint` in src/night/durable.ts appends the whole workflow checkpoint to the durable run record after every step, and the store rewrites the whole file each time. With 40 targets `state/night/runs.json` reaches 65 MB, and the test "decides every target of the real targets.yaml in one pass" takes 30 to 120 seconds here and has failed on its time limit.
   - Keep only the newest workflow checkpoint, in a file of its own under `state/night/`, one per night, replaced atomically (write a temporary file, then rename). The durable run record keeps what it needs to be recovered, plus a small entry (night, workflow run id, superstep), not the checkpoint itself.
   - A kill at any moment still resumes from the newest complete checkpoint, and the tool journal still replays a step that finished before its checkpoint was saved. If the checkpoint file is missing or unreadable, start the graph again: the journal replays what was done. The kill-and-resume tests keep passing, with one added for an unreadable checkpoint file.
   - The 40-target test must finish in under 15 seconds here. Do not raise its limit, use fewer targets or skip it.
   - Update the README's Durability section.

2. Each build runs the whole test suite in its worktree, 2 to 3 minutes each time, 29 times in a night. An extractor build can only change `src/extractors/` and `test/`, and the required `tests` check on GitHub runs the whole suite before anything merges.
   - The Builder's own test run, first try and fix attempt, covers `test/extractors` only. The merge rules do not change: both required checks must still pass on the PR's head commit.
   - Say so in the README.

3. GitHub drops many connections on this network: this afternoon about one in three attempts failed. With 3 attempts for each call and about ten calls for each build, that would lose finished, paid-for builds.
   - In src/builder/retry.ts, make it up to 10 attempts, waiting 5 s, 10 s, 20 s, then 30 s between the rest. This applies to every git and gh call that uses it, `changeOnce` included, which must still look before it repeats a change.
   - The wait must still be injectable, so the tests stay fast. Test a call that connects on the tenth attempt, and one that never does.
   - When `fastForwardMain` fails after a merge, the shift tries it again before the next build and before the next round, so a merged extractor is not left out for the rest of the night. Journal it, and test it.

Run `npm test` and `npm run typecheck` before you finish, and keep the SonarQube checks passing. Say how long the whole suite takes now.
