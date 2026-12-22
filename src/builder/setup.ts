/**
 * Whether the checkout can run a build's tests: the packages every extractor and its test need must be in its
 * node_modules (which each worktree links to). A build without them fails for the crew's own reasons, so the
 * shift checks before paying Tirion for one.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

export const REQUIRED_PACKAGES = ["zod", "vitest"] as const;

/** The required packages missing from `<repoDir>/node_modules`. */
export function missingPackages(repoDir: string): string[] {
  return REQUIRED_PACKAGES.filter((name) => !existsSync(join(repoDir, "node_modules", name)));
}

/** What is wrong with the checkout's setup for a build, or null when nothing is. */
export function checkoutSetupProblem(repoDir: string): string | null {
  const missing = missingPackages(repoDir);
  return missing.length === 0 ? null : `the checkout's node_modules lacks ${missing.join(", ")} (run npm install)`;
}
