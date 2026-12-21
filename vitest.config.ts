import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    env: {
      // Tests never write to runs/: anything that falls back to the default log directory lands here.
      RUN_LOG_DIR: join(tmpdir(), "tarantula-test-runs"),
      STATE_DIR: join(tmpdir(), "tarantula-test-state"),
      // A fixed throwaway key for Omega's encrypted file stores, so tests never touch ~/.omega.
      OMEGA_STORE_KEY: "dGFyYW50dWxhLXRlc3Qta2V5LW5vdC1hLXNlY3JldCE=",
    },
  },
});
