import { mkdir, open, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";

export type SavedCheckpoint = { workflowRunId: string; checkpoint: AgentWorkflowCheckpoint };

/**
 * Keeps the latest workflow checkpoint in <dir>/checkpoint.json, as in Omega cookbook 39.
 * Each save is written to a temp file, fsynced, then renamed over the old one, so a kill
 * mid-write leaves the previous checkpoint whole. checkpoints.jsonl keeps the history.
 */
export class FileCheckpointStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  private get file(): string {
    return join(this.dir, "checkpoint.json");
  }

  async load(): Promise<SavedCheckpoint | null> {
    try {
      return JSON.parse(await readFile(this.file, "utf8")) as SavedCheckpoint;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async save(workflowRunId: string, checkpoint: AgentWorkflowCheckpoint): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeSynced(`${this.file}.tmp`, JSON.stringify({ workflowRunId, checkpoint }), "w");
    await rename(`${this.file}.tmp`, this.file);
    const summary = { workflowRunId, phase: checkpoint.phase, superstep: checkpoint.superstep, next: checkpoint.nextNodeIds };
    await writeSynced(join(this.dir, "checkpoints.jsonl"), `${JSON.stringify(summary)}\n`, "a");
  }
}

async function writeSynced(path: string, contents: string, flags: "w" | "a"): Promise<void> {
  const file = await open(path, flags);
  try {
    await file.write(contents);
    await file.sync();
  } finally {
    await file.close();
  }
}
