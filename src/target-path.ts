/**
 * The one place a target id (or a terms hash) becomes a file path. Target ids come from targets.yaml
 * but also from the command line (`npm run approve`), which the crew itself can run, so an id is
 * untrusted until it matches the pattern and its path resolves inside the directory it belongs to.
 */
import { join, resolve, sep } from "node:path";

/** Lowercase letters, digits and hyphens, 1 to 64 characters, starting with a letter or digit. */
export const TARGET_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** A shift's start, as `YYYYMMDD-HHmm`. */
const SHIFT_ID_PATTERN = /^\d{8}-\d{4}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export function isTargetId(value: string): boolean {
  return TARGET_ID_PATTERN.test(value);
}

/** `<dir>/<name>`, refusing (throwing) when it does not resolve to a path strictly inside `dir`. */
function inside(dir: string, name: string): string {
  const base = resolve(dir);
  const path = resolve(join(base, name));
  if (!path.startsWith(base + sep)) throw new Error(`refusing a path outside ${base}: ${name}`);
  return path;
}

/** `<dir>/<target id><suffix>`, e.g. `approvals/<id>.json` or the folder `state/terms/<id>`. Throws on an unsafe id. */
export function targetPath(dir: string, targetId: string, suffix = ""): string {
  if (!isTargetId(targetId)) throw new Error(`invalid target id ${JSON.stringify(targetId)}`);
  return inside(dir, `${targetId}${suffix}`);
}

/** `<dir>/<shift id><suffix>`, for a shift's reports. Throws unless it is a shift id. */
export function shiftPath(dir: string, shiftId: string, suffix = ""): string {
  if (!SHIFT_ID_PATTERN.test(shiftId)) throw new Error(`invalid shift id ${JSON.stringify(shiftId)}`);
  return inside(dir, `${shiftId}${suffix}`);
}

/** `<dir>/<sha256><suffix>`, for files named by a terms hash. Throws unless it is a lowercase hex SHA-256. */
export function hashPath(dir: string, sha256: string, suffix = ""): string {
  if (!SHA256_PATTERN.test(sha256)) throw new Error(`invalid SHA-256 ${JSON.stringify(sha256)}`);
  return inside(dir, `${sha256}${suffix}`);
}
