/** The state directory: STATE_DIR when set, else state/ (kept for real night shifts; dev runs use state-dev/). */
export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.STATE_DIR?.trim();
  return configured === undefined || configured === "" ? "state" : configured;
}
