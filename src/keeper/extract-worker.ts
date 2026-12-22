/**
 * Runs one extractor in a worker thread (see runExtractorFile in extract-run.ts). A worker has its own
 * module cache, so it always imports the extractor and every file it imports as they are on disk now.
 * It posts back exactly one message: the rows, the error's name and message, or that there is no
 * `extract` export.
 */
import { parentPort, workerData } from "node:worker_threads";
import { pathToFileURL } from "node:url";

type Job = { path: string; input: unknown };
export type WorkerAnswer = { kind: "rows"; rows: unknown[] } | { kind: "error"; name: string; message: string } | { kind: "no_export" };

const errorAnswer = (error: unknown): WorkerAnswer =>
  error instanceof Error ? { kind: "error", name: error.name, message: error.message } : { kind: "error", name: "Error", message: String(error) };

async function run({ path, input }: Job): Promise<WorkerAnswer> {
  try {
    const module = (await import(pathToFileURL(path).href)) as { extract?: unknown };
    if (typeof module.extract !== "function") return { kind: "no_export" };
    const rows: unknown = module.extract(input);
    if (!Array.isArray(rows)) return { kind: "error", name: "TypeError", message: `extract returned ${typeof rows}, not an array` };
    return { kind: "rows", rows };
  } catch (error) {
    return errorAnswer(error);
  }
}

const answer = await run(workerData as Job);
try {
  parentPort?.postMessage(answer);
} catch (error) {
  // Rows that cannot be cloned (a function, say) are the extractor's fault, not the shift's.
  parentPort?.postMessage(errorAnswer(error));
}
