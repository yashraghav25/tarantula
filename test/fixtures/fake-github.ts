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
  if (verb === "push" && refspec === "--delete") {
    const branch = request.args[3] ?? "";
    if ((await git(repo, "rev-parse", "--verify", "--quiet", `refs/origin/${branch}`)).code !== 0) {
      return { code: 1, stdout: "", stderr: `error: unable to delete '${branch}': remote ref does not exist\nerror: failed to push some refs to 'https://github.com/yashraghav25/tarantula.git'` };
    }
    return git(repo, "update-ref", "-d", `refs/origin/${branch}`);
  }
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

type FakePr = { number: number; url: string; state: string; head: string; labels: string[]; comments: string[]; reopens?: number };

export interface FakeGh {
  exec: Exec;
  prs: FakePr[];
  counts: { create: number; merge: number };
  checks: { name: string; bucket: string }[];
  /** Checks of the n-th head commit a PR's branch has had (0: the first push); `checks` for any later one. */
  checksByHead: { name: string; bucket: string }[][];
  /** Checks of a PR's newest head once the PR has been reopened n times (index n - 1, the last one for more). */
  checksAfterReopens: { name: string; bucket: string }[][];
  /** How many polls of the PR's head checks still show the previous head commit after a push, as GitHub may. */
  staleViews: number;
  /** How many times the PR's head checks were polled. */
  headPolls: number;
  /** Calls made, keyed like "git push" or "pr create". */
  calls: Record<string, number>;
  /**
   * Makes the next `times` calls of `key` fail to connect. With "after", the call reaches GitHub (its
   * effect happens) and only the answer is lost.
   */
  drop: (key: string, times: number, when?: "before" | "after") => void;
}

const DROPPED_GIT = "fatal: unable to access 'https://github.com/yashraghav25/tarantula.git/': Failed to connect to github.com port 443 after 21040 ms: Could not connect to server";
const DROPPED_GH = "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com";

/** `gh` in memory; every other program (git) really runs. */
export function fakeGh(repo: string): FakeGh {
  const drops = new Map<string, { times: number; when: "before" | "after" }>();
  const state: FakeGh = {
    exec: execCommand,
    prs: [],
    counts: { create: 0, merge: 0 },
    checks: [{ name: "SonarCloud Code Analysis", bucket: "pass" }, { name: "tests", bucket: "pass" }],
    checksByHead: [],
    checksAfterReopens: [],
    staleViews: 0,
    headPolls: 0,
    calls: {},
    drop: (key, times, when = "before") => {
      drops.set(key, { times, when });
    },
  };
  const out = (stdout: string, code = 0) => ({ code, stdout, stderr: "" });
  const prOf = (n: string | undefined) => state.prs.find((p) => p.number === Number(n));
  /** Every head commit each branch has had, in push order. */
  const heads = new Map<string, string[]>();
  const headsOf = async (branch: string): Promise<string[]> => {
    const sha = (await git(repo, "rev-parse", `refs/origin/${branch}`)).stdout.trim();
    const seen = heads.get(branch) ?? [];
    if (!seen.includes(sha)) seen.push(sha);
    heads.set(branch, seen);
    return seen;
  };
  const checksOf = (index: number, pr?: FakePr, newest = index) => {
    const reopens = pr?.reopens ?? 0;
    const afterReopen = reopens > 0 && index === newest ? state.checksAfterReopens[Math.min(reopens, state.checksAfterReopens.length) - 1] : undefined;
    return afterReopen ?? state.checksByHead[index] ?? state.checks;
  };
  const ROLLUP: Readonly<Record<string, { status: string; conclusion: string }>> = {
    pass: { status: "COMPLETED", conclusion: "SUCCESS" },
    fail: { status: "COMPLETED", conclusion: "FAILURE" },
    cancel: { status: "COMPLETED", conclusion: "CANCELLED" },
    pending: { status: "IN_PROGRESS", conclusion: "" },
  };
  const headView = async (pr: FakePr | undefined) => {
    state.headPolls++;
    const seen = await headsOf(pr?.head ?? "");
    let index = seen.length - 1;
    if (state.staleViews > 0 && index > 0) {
      state.staleViews--;
      index--;
    }
    const statusCheckRollup = checksOf(index, pr, seen.length - 1).map((c) => ({ __typename: "CheckRun", name: c.name, ...ROLLUP[c.bucket] }));
    return out(JSON.stringify({ headRefOid: seen[index], statusCheckRollup }));
  };
  const handlers: Record<string, (args: readonly string[]) => Promise<{ code: number; stdout: string; stderr: string }>> = {
    "label create": async () => out(""),
    "pr list": async (args) => out(JSON.stringify(state.prs.filter((p) => p.head === args[args.indexOf("--head") + 1]).map(({ number, url, state: s }) => ({ number, url, state: s })))),
    "pr create": async (args) => {
      state.counts.create++;
      const number = state.prs.length + 1;
      state.prs.push({ number, url: `https://github.example/pr/${number}`, state: "OPEN", head: args[args.indexOf("--head") + 1] ?? "", labels: ["night-crew"], comments: [] });
      return out(`https://github.example/pr/${number}\n`);
    },
    "pr checks": async (args) => {
      const pr = prOf(args[2]);
      const seen = await headsOf(pr?.head ?? "");
      const checks = checksOf(seen.length - 1, pr);
      return out(JSON.stringify(checks), checks.every((c) => c.bucket === "pass") ? 0 : 8);
    },
    "pr view": async (args) => {
      const pr = prOf(args[2]);
      if (args.includes("state")) return out(JSON.stringify({ state: pr?.state }));
      if (args.includes("headRefOid,statusCheckRollup")) return headView(pr);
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
    "pr close": async (args) => {
      const pr = prOf(args[2]);
      if (pr?.state === "OPEN") pr.state = "CLOSED";
      return out("");
    },
    "pr reopen": async (args) => {
      const pr = prOf(args[2]);
      if (pr?.state === "CLOSED") {
        pr.state = "OPEN";
        pr.reopens = (pr.reopens ?? 0) + 1;
      }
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
  const run = async (request: ExecRequest) => {
    if (request.command === "git") return (await originGit(repo, request)) ?? execCommand(request);
    if (request.command !== "gh") return execCommand(request);
    const handler = handlers[`${request.args[0]} ${request.args[1]}`];
    return handler === undefined ? out(`unknown gh ${request.args.join(" ")}`, 1) : handler(request.args);
  };
  state.exec = async (request: ExecRequest) => {
    const key = request.command === "git" ? `git ${request.args[0]}` : `${request.args[0]} ${request.args[1]}`;
    state.calls[key] = (state.calls[key] ?? 0) + 1;
    const drop = drops.get(key);
    if (drop === undefined || drop.times === 0) return run(request);
    drop.times--;
    if (drop.when === "after") await run(request);
    return { code: request.command === "git" ? 128 : 1, stdout: "", stderr: request.command === "git" ? DROPPED_GIT : DROPPED_GH };
  };
  return state;
}

/** A Tirion that writes the given files into the worktree and answers like `--format result-json`. */
export function fakeTirion(files: Readonly<Record<string, string>>, exitCode = 0, classification = exitCode === 0 ? "success" : "failure") {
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
      const result = { session_id: call.sessionId, exit_code: exitCode, exit_classification: classification, model_steps: 3, usage: { session: { cost_usd: 0.01 } } };
      return { exitCode, result, sessionArgs: call.continuing ? ["--resume", call.sessionId] : ["--session-id", call.sessionId] };
    },
    dispose: () => undefined,
  };
  return { tirion, calls, prompts };
}
