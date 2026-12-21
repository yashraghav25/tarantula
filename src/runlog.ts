import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { isoWithOffset, localDate } from "./time.ts";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type RunLogEntry = {
  agent: string;
  step: string;
  target: string | null;
  outcome: string;
  detail: JsonValue;
  cost_usd: number;
};

export type RunLogLine = { timestamp: string } & RunLogEntry;

export interface RunLogOptions {
  dir?: string;
  now?: () => Date;
}

export type RunLog = (entry: RunLogEntry) => Promise<RunLogLine>;

/**
 * Appends one JSON line per step to runs/<YYYY-MM-DD>.jsonl and fsyncs it before returning,
 * so a killed process loses nothing it has already logged.
 */
export function createRunLog({ dir = "runs", now = () => new Date() }: RunLogOptions = {}): RunLog {
  return async (entry) => {
    const at = now();
    const line: RunLogLine = { timestamp: isoWithOffset(at), ...entry };
    await mkdir(dir, { recursive: true });
    const file = await open(join(dir, `${localDate(at)}.jsonl`), "a");
    try {
      await file.write(`${JSON.stringify(line)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    return line;
  };
}

export const runLog: RunLog = createRunLog();
