The Gatekeeper cannot get through the 40 targets. A real pass over targets.yaml ended `failed` after 15 of them, and the shift would then have gone on with only the ones decided by that point. Make one commit.

1. `createWorkflowRunner` in src/night/durable.ts builds an `AgentWorkflowRunner` without `maxSupersteps`, so Omega's default of 64 applies. The graph has 4 steps for each target plus an input and an output step: 162 for 40 targets. Set `maxSupersteps` from the number of steps in the workflow itself, with a small margin, so it grows with targets.yaml. Keep the graph sequential.

2. When the pass still ends `failed`, the shift runs it once more before going on. `runNight` resumes from the newest checkpoint, so nothing already decided is repeated. If the second try fails too, the shift goes on with the targets that were cleared, and logs one `for_morning_report` line that names the targets with no decision tonight. Do not use an older night's decision for a target: `readLastDecision` returns the last one of any night, so check its `night`.

3. The log's `night` / `finish` line gives the real reason for a failure (here, the step limit) instead of "see the run log".

Test: a pass over the real targets.yaml with a fake web and fake verdicts decides every target; a pass that fails once is resumed by the shift and nothing is fetched twice; a pass that fails twice still leaves a working shift, with the undecided targets named.

Run `npm test` and `npm run typecheck` before you finish, and keep the SonarQube checks passing.
