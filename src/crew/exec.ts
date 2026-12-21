/**
 * Runs one program (git, gh, node) without a shell and never throws: a missing program, a timeout or a
 * non-zero exit all come back as a result the caller logs. `git push` and `gh` are the crew's only network
 * use outside src/fetch/polite.ts: they talk to GitHub, not to a target.
 */
import { spawn } from "node:child_process";

export interface ExecRequest {
  command: string;
  args: readonly string[];
  cwd: string;
  timeoutMs?: number;
  env?: Readonly<Record<string, string>>;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type Exec = (request: ExecRequest) => Promise<ExecResult>;

const MAX_OUTPUT = 1_000_000;

export const execCommand: Exec = ({ command, args, cwd, timeoutMs = 600_000, env }) =>
  new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const child = spawn(command, [...args], { cwd, env: { ...process.env, ...env }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT) stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT) stderr += chunk.toString();
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr: signal === null ? stderr : `${stderr}\nstopped by ${signal}` });
    });
  });

/** The last lines of a command's output, for the run log. */
export function tail(text: string, lines = 30): string {
  return text.trimEnd().split("\n").slice(-lines).join("\n");
}
