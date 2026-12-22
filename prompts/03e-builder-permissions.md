Fix the Builder's permission failure. In shift 20261222-1308 the crew's Tirion stopped with `permission_fail`: it wanted to run a short inline script to inspect a saved fixture, Tirion asks before any command it cannot analyse, and `fail-on-ask` ends the run at the first ask. Its shell sandbox was also off, because the environment we pass leaves out `LOCALAPPDATA`, which the Windows sandbox needs.

This was tested on the real build in a throwaway clone: with the changes in 1 and 2 the extractor was written and its tests passed.

1. In src/gatekeeper/verdict.ts add `LOCALAPPDATA` to `PASSED_ENV`, so the shell sandbox can start. Keep the verdict call on `fail-on-ask`: reading terms never needs an approval.
2. In src/builder/tirion-build.ts run builds with `--prompt-permission-mode allow-and-record --shell-sandbox required` instead of `fail-on-ask`. Never add `--allow-network`: a build has no reason to use the network.
3. In that test one command still ran outside the sandbox: vitest writes to `node_modules/.vite-temp`, and node_modules is a junction to a folder outside the worktree. In src/builder/prompt.ts give the test command as `npx vitest run --configLoader native <test file>`, which does not write there, and tell Tirion to work inside the sandbox and never ask to run a command outside it.
4. Update the README where it describes the build command and the environment passed to Tirion, and say why the two modes differ.

Update the tests that check the arguments, the environment and the prompt.

Make one commit. Run `npm test` by itself, then `npm run typecheck`, before you finish, and keep the SonarQube checks passing.
