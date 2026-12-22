Make the test suite reliable when the laptop is short of memory. Tests that start git or child processes hit vitest's default 5-second limit: 6 failed in one full run and 16 in another. With `--testTimeout 60000 --hookTimeout 60000 --maxWorkers 4` all 187 passed twice, once with the type check running at the same time.

In vitest.config.ts set `testTimeout: 60_000`, `hookTimeout: 60_000` and `maxWorkers: 4`. Keep the longer limits that single tests set. Change no other file, and add no retries.

Run `npm test` once and `npm run typecheck`, then make one commit.
