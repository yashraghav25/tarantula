/**
 * Git work for the Builder: one worktree per crew branch, under <state>/worktrees/, never main itself.
 */
import { existsSync } from "node:fs";
import { lstat, mkdir, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tail, type Exec } from "../crew/exec.ts";
import { execRetryingConnection } from "./retry.ts";

export interface GitContext {
  exec: Exec;
  repoDir: string;
  /** The first wait before retrying a push or fetch that could not reach GitHub. */
  retryWaitMs?: number | undefined;
}

const BRANCH_PATTERN = /^crew\/[a-z0-9][a-z0-9-]{0,80}$/;

async function git(ctx: GitContext, cwd: string, args: readonly string[], timeoutMs = 120_000) {
  return ctx.exec({ command: "git", args, cwd, timeoutMs });
}

async function gitOk(ctx: GitContext, cwd: string, args: readonly string[], timeoutMs?: number): Promise<string> {
  const result = await git(ctx, cwd, args, timeoutMs);
  if (result.code !== 0) throw new Error(`git ${args[0] ?? ""} exited ${result.code}: ${tail(result.stderr || result.stdout, 8)}`);
  return result.stdout.trim();
}

/** `crew/<target id>-<YYYYMMDD-HHmm>` in local time. */
export function crewBranch(name: string, at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
  return `crew/${name}-${stamp}`;
}

export function worktreePath(stateDir: string, branch: string): string {
  if (!BRANCH_PATTERN.test(branch)) throw new Error(`refusing branch name ${JSON.stringify(branch)}`);
  return resolve(stateDir, "worktrees", branch.slice("crew/".length));
}

/**
 * Makes the branch's worktree at `worktreePath(stateDir, branch)` from local main; an existing one (after a
 * restart) is reused.
 */
export async function prepareWorktree(ctx: GitContext, stateDir: string, branch: string): Promise<void> {
  const path = worktreePath(stateDir, branch);
  if (existsSync(join(path, ".git"))) return;
  await mkdir(dirname(path), { recursive: true });
  const branchExists = (await git(ctx, ctx.repoDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
  const args = branchExists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, "main"];
  await gitOk(ctx, ctx.repoDir, args);
  await linkNodeModules(ctx.repoDir, path);
}

/** The worktree shares the checkout's node_modules through a junction, so its tests run without an install. */
async function linkNodeModules(repoDir: string, worktree: string): Promise<void> {
  const source = join(repoDir, "node_modules");
  const target = join(worktree, "node_modules");
  if (existsSync(source) && !existsSync(target)) await symlink(source, target, "junction");
}

export async function writeFiles(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [relative, contents] of Object.entries(files)) {
    const path = resolve(root, relative);
    if (!path.startsWith(resolve(root))) throw new Error(`refusing to write outside the worktree: ${relative}`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents, "utf8");
  }
}

/** Commits everything changed in the worktree. Returns the commit, or null when nothing changed. */
export async function commitAll(ctx: GitContext, worktree: string, message: string): Promise<string | null> {
  await gitOk(ctx, worktree, ["add", "-A"]);
  const staged = await git(ctx, worktree, ["diff", "--cached", "--quiet"]);
  if (staged.code === 0) {
    const ahead = await gitOk(ctx, worktree, ["rev-list", "--count", "main..HEAD"]);
    return ahead === "0" ? null : gitOk(ctx, worktree, ["rev-parse", "HEAD"]);
  }
  await gitOk(ctx, worktree, ["-c", "user.name=tarantula night crew", "-c", "user.email=night-crew@users.noreply.github.com", "commit", "-q", "-m", message]);
  return gitOk(ctx, worktree, ["rev-parse", "HEAD"]);
}

/** Pushes the branch, retrying a push that could not reach GitHub. Pushing the same commit again is harmless. */
export async function pushBranch(ctx: GitContext, worktree: string, branch: string): Promise<void> {
  const args = ["push", "origin", `${branch}:${branch}`];
  const result = await execRetryingConnection(ctx.exec, { command: "git", args, cwd: worktree, timeoutMs: 300_000 }, ctx.retryWaitMs);
  if (result.code !== 0) throw new Error(`git push exited ${result.code}: ${tail(result.stderr || result.stdout, 8)}`);
}

/** Brings local main up to origin/main after a merge, so the Keeper runs the merged extractor. Fast-forward only. */
export async function fastForwardMain(ctx: GitContext): Promise<{ ok: boolean; detail: string }> {
  const request = { command: "git", args: ["fetch", "origin", "main"], cwd: ctx.repoDir, timeoutMs: 300_000 };
  const fetched = await execRetryingConnection(ctx.exec, request, ctx.retryWaitMs);
  if (fetched.code !== 0) return { ok: false, detail: tail(fetched.stderr, 6) };
  const merged = await git(ctx, ctx.repoDir, ["merge", "--ff-only", "FETCH_HEAD"]);
  return { ok: merged.code === 0, detail: tail(merged.stderr || merged.stdout, 6) };
}

/** What removing a worktree did: removed it, or left it where it is, with the reason. */
export type WorktreeRemoval = { removed: true } | { removed: false; reason: string };

/** Whether `path` itself is a link (a junction or symlink), never following it; null when nothing is there. */
async function isLink(path: string): Promise<boolean | null> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const comparablePath = (path: string): string => {
  const normal = resolve(path).replaceAll("\\", "/").replace(/\/$/, "");
  return process.platform === "win32" ? normal.toLowerCase() : normal;
};

/** Whether git still lists `worktree` as one of the repository's worktrees; true when git cannot say. */
async function isListedWorktree(ctx: GitContext, worktree: string): Promise<boolean> {
  const listed = await git(ctx, ctx.repoDir, ["worktree", "list", "--porcelain"]);
  if (listed.code !== 0) return true;
  const paths = listed.stdout.split("\n").filter((line) => line.startsWith("worktree ")).map((line) => comparablePath(line.slice("worktree ".length).trim()));
  return paths.includes(comparablePath(worktree));
}

/** What deleting a branch did. A branch that is already gone counts as deleted. */
export type BranchDeletion = { deleted: true } | { deleted: false; reason: string };

/** Deletes the local crew branch; run only once its worktree is removed. */
export async function deleteLocalBranch(ctx: GitContext, branch: string): Promise<BranchDeletion> {
  if (!BRANCH_PATTERN.test(branch)) return { deleted: false, reason: `refusing branch name ${JSON.stringify(branch)}` };
  const result = await git(ctx, ctx.repoDir, ["branch", "-D", branch]);
  if (result.code === 0 || /branch '.*' not found/.test(result.stderr)) return { deleted: true };
  return { deleted: false, reason: `git branch -D exited ${result.code}: ${tail(result.stderr || result.stdout, 4)}` };
}

/** Deletes the crew branch on GitHub, retrying a call that could not reach GitHub. */
export async function deleteRemoteBranch(ctx: GitContext, branch: string): Promise<BranchDeletion> {
  if (!BRANCH_PATTERN.test(branch)) return { deleted: false, reason: `refusing branch name ${JSON.stringify(branch)}` };
  const request = { command: "git", args: ["push", "origin", "--delete", branch], cwd: ctx.repoDir, timeoutMs: 300_000 };
  const result = await execRetryingConnection(ctx.exec, request, ctx.retryWaitMs);
  if (result.code === 0 || /remote ref does not exist/.test(result.stderr)) return { deleted: true };
  return { deleted: false, reason: `git push --delete exited ${result.code}: ${tail(result.stderr || result.stdout, 4)}` };
}

/**
 * Removes a crew worktree. Its node_modules is a junction to the checkout's (linkNodeModules), and Git for
 * Windows follows it on `git worktree remove --force` and deletes the checkout's real packages. So the link
 * alone is removed first (`unlink`, never a recursive delete) and checked gone; only then does git remove the
 * worktree. When the link cannot be removed, git is not run: the worktree stays (a leftover folder is
 * harmless) and the reason comes back for the caller to log. A worktree already gone (removed just before a
 * kill, then asked for again by the resumed shift) counts as removed. `unlinkLink` is for tests.
 */
export async function removeWorktree(ctx: GitContext, worktree: string, unlinkLink: (path: string) => Promise<void> = unlink): Promise<WorktreeRemoval> {
  if (!existsSync(worktree) && !(await isListedWorktree(ctx, worktree))) return { removed: true };
  const link = join(worktree, "node_modules");
  try {
    const found = await isLink(link);
    if (found === false) return { removed: false, reason: `${link} is a real folder, not a link to the checkout's node_modules; the worktree was left in place` };
    if (found === true) {
      await unlinkLink(link);
      if ((await isLink(link)) !== null) return { removed: false, reason: `${link} is still there after removing the link; the worktree was left in place` };
    }
  } catch (error) {
    return { removed: false, reason: `could not remove the node_modules link ${link}: ${errorText(error)}; the worktree was left in place` };
  }
  const result = await git(ctx, ctx.repoDir, ["worktree", "remove", "--force", worktree]);
  if (result.code !== 0) return { removed: false, reason: `git worktree remove exited ${result.code}: ${tail(result.stderr || result.stdout, 4)}` };
  return { removed: true };
}
