import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { execCommand } from "../src/crew/exec.ts";
import { prepareWorktree, removeWorktree, worktreePath } from "../src/builder/worktree.ts";

const git = (cwd: string, ...args: string[]) => execCommand({ command: "git", args: ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], cwd });

/** A real repository on main, with a package in its (ignored) node_modules, and a crew worktree made by prepareWorktree. */
async function repoWithWorktree() {
  const root = await mkdtemp(join(tmpdir(), "tarantula-worktree-"));
  const repo = join(root, "repo");
  await mkdir(join(repo, "node_modules", "zod"), { recursive: true });
  await writeFile(join(repo, ".gitignore"), "node_modules/\n");
  await writeFile(join(repo, "README.md"), "demo\n");
  await git(repo, "init", "-q", "-b", "main");
  await git(repo, "add", "-A");
  await git(repo, "commit", "-q", "-m", "start");
  const pkg = join(repo, "node_modules", "zod", "package.json");
  await writeFile(pkg, '{"name":"zod"}\n');
  const ctx = { exec: execCommand, repoDir: repo };
  const stateDir = join(root, "state");
  const branch = "crew/demo-20261222-0130";
  await prepareWorktree(ctx, stateDir, branch);
  const worktree = worktreePath(stateDir, branch);
  return { ctx, repo, pkg, worktree };
}

const worktrees = async (repo: string) => (await git(repo, "worktree", "list", "--porcelain")).stdout.split("\n").filter((l) => l.startsWith("worktree ")).length;

describe("removing a crew worktree", () => {
  it("removes the node_modules link first, so git never deletes the checkout's packages", async () => {
    const { ctx, repo, pkg, worktree } = await repoWithWorktree();
    expect(existsSync(join(worktree, "node_modules", "zod", "package.json"))).toBe(true);
    expect(await worktrees(repo)).toBe(2);

    const removal = await removeWorktree(ctx, worktree);

    expect(existsSync(pkg) && readFileSync(pkg, "utf8")).toBe('{"name":"zod"}\n');
    expect(existsSync(worktree)).toBe(false);
    expect(removal).toEqual({ removed: true });
    expect(await worktrees(repo)).toBe(1);
  });

  it("leaves the worktree and runs no git command when the link cannot be removed, and says why", async () => {
    const { repo, pkg, worktree } = await repoWithWorktree();
    const commands: string[][] = [];
    const ctx = { repoDir: repo, exec: async (request: Parameters<typeof execCommand>[0]) => {
      commands.push([...request.args]);
      return execCommand(request);
    } };

    const refused = await removeWorktree(ctx, worktree, async () => {
      throw new Error("EPERM: operation not permitted");
    });
    const ignored = await removeWorktree(ctx, worktree, async () => undefined);

    expect(refused).toEqual({ removed: false, reason: expect.stringMatching(/could not remove the node_modules link .*EPERM.*the worktree was left in place/) });
    expect(ignored).toEqual({ removed: false, reason: expect.stringMatching(/still there after removing the link/) });
    expect(commands).toEqual([]);
    expect(existsSync(join(worktree, "README.md"))).toBe(true);
    expect(readFileSync(pkg, "utf8")).toBe('{"name":"zod"}\n');
  });
});
