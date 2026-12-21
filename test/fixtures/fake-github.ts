/**
 * Stand-ins for the Builder's outside world: real git (on a temporary repository with a bare `origin`),
 * an in-memory `gh`, and a Tirion that writes files into the worktree. Every call is counted.
 */
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execCommand, type Exec, type ExecRequest } from "../../src/crew/exec.ts";
import type { TirionBuildCall, TirionBuilds } from "../../src/builder/tirion-build.ts";

const git = (cwd: string, ...args: string[]) => execCommand({ command: "git", args: ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], cwd });

/** A repository on `main` with one commit. Its `origin` is simulated by refs/origin/* in the same repository. */
export async function tempRepo(): Promise<{ root: string; repo: string }> {
  const root = await mkdtemp(join(tmpdir(), "tarantula-git-"));
  const repo = join(root, "repo");
  await mkdir(repo);
  await git(repo, "init", "-q", "-b", "main");
  await writeFile(join(repo, ".gitignore"), ".crew/\n");
  await writeFile(join(repo, "README.md"), "demo\n");
  await git(repo, "add", "-A");
  await git(repo, "commit", "-q", "-m", "start");
  await git(repo, "update-ref", "refs/origin/main", "main");
  return { root, repo };
}

/**
 * `git push origin <src>:<dst>` and `git fetch origin main`, simulated with refs/origin/* in the repository.
 * A real push to a local path starts Git's sh, which some sandboxes refuse; the crew pushes to GitHub.
 */
async function originGit(repo: string, request: ExecRequest) {
  const [verb, remote, refspec] = request.args;
  if (remote !== "origin") return null;
  if (verb === "push") {
    const [src, dst] = (refspec ?? "").split(":");
    const sha = (await git(request.cwd, "rev-parse", src ?? "")).stdout.trim();
    return git(repo, "update-ref", `refs/origin/${(dst ?? "").replace(/^refs\/heads\//, "")}`, sha);
  }
  if (verb === "fetch") {
    const sha = (await git(repo, "rev-parse", `refs/origin/${refspec ?? ""}`)).stdout.trim();
    await writeFile(join(repo, ".git", "FETCH_HEAD"), `${sha}\t\tbranch '${refspec ?? ""}' of origin\n`);
    return { code: 0, stdout: "", stderr: "" };
  }
  return null;
}

type FakePr = { number: number; url: string; state: string; head: string; labels: string[]; comments: string[] };

export interface FakeGh {
  exec: Exec;
  prs: FakePr[];
  counts: { create: number; merge: number };
  checks: { name: string; bucket: string }[];
}

/** `gh` in memory; every other program (git) really runs. */
export function fakeGh(repo: string): FakeGh {
  const state: FakeGh = { exec: execCommand, prs: [], counts: { create: 0, merge: 0 }, checks: [{ name: "SonarCloud Code Analysis", bucket: "pass" }, { name: "tests", bucket: "pass" }] };
  const out = (stdout: string, code = 0) => ({ code, stdout, stderr: "" });
  const prOf = (n: string | undefined) => state.prs.find((p) => p.number === Number(n));
  const handlers: Record<string, (args: readonly string[]) => Promise<{ code: number; stdout: string; stderr: string }>> = {
    "label create": async () => out(""),
    "pr list": async (args) => out(JSON.stringify(state.prs.filter((p) => p.head === args[args.indexOf("--head") + 1]).map(({ number, url, state: s }) => ({ number, url, state: s })))),
    "pr create": async (args) => {
      state.counts.create++;
      const number = state.prs.length + 1;
      state.prs.push({ number, url: `https://github.example/pr/${number}`, state: "OPEN", head: args[args.indexOf("--head") + 1] ?? "", labels: ["night-crew"], comments: [] });
      return out(`https://github.example/pr/${number}\n`);
    },
    "pr checks": async () => out(JSON.stringify(state.checks), state.checks.every((c) => c.bucket === "pass") ? 0 : 8),
    "pr view": async (args) => {
      const pr = prOf(args[2]);
      if (args.includes("state")) return out(JSON.stringify({ state: pr?.state }));
      const diff = await git(repo, "diff", "--name-only", `refs/origin/main...refs/origin/${pr?.head ?? ""}`);
      return out(JSON.stringify({ files: diff.stdout.trim().split("\n").filter(Boolean).map((path) => ({ path })) }));
    },
    "pr merge": async (args) => {
      state.counts.merge++;
      const pr = prOf(args[2]);
      await git(repo, "update-ref", "refs/origin/main", `refs/origin/${pr?.head ?? ""}`);
      if (pr !== undefined) pr.state = "MERGED";
      return out("");
    },
    "pr edit": async (args) => {
      prOf(args[2])?.labels.push(args[args.indexOf("--add-label") + 1] ?? "");
      return out("");
    },
    "pr comment": async (args) => {
      prOf(args[2])?.comments.push(args[args.indexOf("--body") + 1] ?? "");
      return out("");
    },
  };
  state.exec = async (request: ExecRequest) => {
    if (request.command === "git") return (await originGit(repo, request)) ?? execCommand(request);
    if (request.command !== "gh") return execCommand(request);
    const handler = handlers[`${request.args[0]} ${request.args[1]}`];
    return handler === undefined ? out(`unknown gh ${request.args.join(" ")}`, 1) : handler(request.args);
  };
  return state;
}

/** A Tirion that writes the given files into the worktree and answers like `--format result-json`. */
export function fakeTirion(files: Readonly<Record<string, string>>, exitCode = 0) {
  const calls: TirionBuildCall[] = [];
  const prompts: string[] = [];
  const tirion: TirionBuilds = {
    run: async (call) => {
      calls.push(call);
      prompts.push(await readFile(call.promptFile, "utf8"));
      for (const [path, contents] of Object.entries(files)) {
        await mkdir(dirname(join(call.worktree, path)), { recursive: true });
        await writeFile(join(call.worktree, path), contents);
      }
      const result = { session_id: call.sessionId, exit_code: exitCode, exit_classification: exitCode === 0 ? "success" : "failure", model_steps: 3, usage: { session: { cost_usd: 0.01 } } };
      return { exitCode, result, sessionArgs: call.continuing ? ["--resume", call.sessionId] : ["--session-id", call.sessionId] };
    },
    dispose: () => undefined,
  };
  return { tirion, calls, prompts };
}
