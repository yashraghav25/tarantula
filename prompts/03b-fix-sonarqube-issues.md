SonarQube Cloud's quality gate fails on main after prompt 03. Fix these four open issues without changing behaviour, one commit per issue with the rule key in the message, then run `npm test` and `npm run typecheck`:

1. typescript:S8786, src/extractors/azure-retail-prices.ts line 31: a regular expression with super-linear backtracking. API responses are untrusted input; replace it with a linear approach and add a hostile-input test that finishes quickly.
2. typescript:S3516, src/builder/worktree.ts line 39: "Refactor this function to not always return the same value."
3. typescript:S3516, test/fixtures/shift-world.ts line 30: same rule.
4. githubactions:S6505, .github/workflows/tests.yml line 23: run `npm ci --ignore-scripts` so dependency lifecycle scripts don't run in CI; check the tests still pass without them.
