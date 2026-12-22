/**
 * Runs an extractor file in its own worker thread (extract-worker.ts) and stops it after a time limit.
 * A worker has its own module cache: an extractor and the shared files it imports are always run as
 * they are on disk now, even when the crew merged a change to src/extractors/shared/ earlier in the same
 * process. Nothing the extractor does throws here: every way it can end is an ExtractRun.
 */
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import type { ExtractInput } from "../extractors/contract.ts";
import { targetPath } from "../target-path.ts";
import type { WorkerAnswer } from "./extract-worker.ts";

export const EXTRACT_TIMEOUT_MS = 60_000;

export type ExtractRun = WorkerAnswer | { kind: "missing" };

/**
 * Whether an extractor failed because of the crew's own setup: Node could not find a package it imports
 * (ERR_MODULE_NOT_FOUND for a package, not a relative file). The extractor is not broken then.
 */
export const isMissingPackage = (run: ExtractRun): boolean =>
  run.kind === "error" && run.code === "ERR_MODULE_NOT_FOUND" && /^Cannot find package /.test(run.message);

const WORKER = new URL("./extract-worker.ts", import.meta.url);

/** src/extractors/<id>.ts under the extractors folder. */
export const extractorPath = (extractorsDir: string, targetId: string): string => targetPath(extractorsDir, targetId, ".ts");

/** Whether the target has an extractor file. Never imports it. */
export const hasExtractorFile = (extractorsDir: string, targetId: string): boolean => existsSync(extractorPath(extractorsDir, targetId));

/** Imports the extractor at `path` in a fresh worker and calls `extract(input)`; stops it after `timeoutMs`. */
export function runExtractorFile(path: string, input: ExtractInput, timeoutMs = EXTRACT_TIMEOUT_MS): Promise<ExtractRun> {
  if (!existsSync(path)) return Promise.resolve({ kind: "missing" });
  return new Promise((resolve) => {
    let settled = false;
    let worker: Worker | undefined;
    const done = (answer: ExtractRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(answer);
      void worker?.terminate();
    };
    const timer = setTimeout(() => done({ kind: "error", name: "TimeoutError", message: `extract did not finish within ${Math.round(timeoutMs / 1000)} s` }), timeoutMs);
    try {
      worker = new Worker(WORKER, { workerData: { path, input } });
    } catch (error) {
      clearTimeout(timer);
      resolve({ kind: "error", name: "WorkerError", message: error instanceof Error ? error.message : String(error) });
      return;
    }
    worker.once("message", (answer: WorkerAnswer) => done(answer));
    worker.once("error", (error: unknown) =>
      done(error instanceof Error ? { kind: "error", name: error.name, message: error.message } : { kind: "error", name: "Error", message: String(error) }),
    );
    worker.once("exit", (code) => done({ kind: "error", name: "WorkerExit", message: `the extractor's worker exited ${code} without an answer` }));
  });
}
