// Cross-platform filesystem path helpers.
import { realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";

export const CASELESS = process.platform === "darwin" || process.platform === "win32";

/** Canonical path on disk (symlinks resolved, disk casing), or as given if unreadable. */
export function physical(path) {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/** Whether `path` equals `folder` or is inside it at any depth. */
export function within(folder, path) {
  const rest = relative(folder, path);
  return rest === "" || (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest));
}

/** Whether `path` is strictly inside `folder`. */
export function inside(folder, path) {
  return relative(folder, path) !== "" && within(folder, path);
}

/** Deduplicates file paths by canonical filesystem identity. */
export function distinct(files) {
  const paths = new Set();
  return files.filter((file) => {
    const path = physical(file);
    if (paths.has(path)) return false;
    paths.add(path);
    return true;
  });
}
