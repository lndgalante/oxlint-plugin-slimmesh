// Persists and reads the list of models flagged by the last lint run (flagged.json)
// so `--flagged` and `--review --flagged` operate on the exact set and options the linter checked.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cacheDir, makeDir } from "./cache.js";
import { engineOptions } from "./options.js";

const FILENAME = "flagged.json";
const VERSION = 1;

/** Writes the manifest of flagged models to `dir/flagged.json` atomically. */
export function writeFlagged(dir, entries) {
  makeDir(dir);
  const path = join(dir, FILENAME);
  const payload = { version: VERSION, models: entries };
  const tmp = join(dir, `.flagged.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`);
  try {
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    if (!existsSync(path)) throw error;
  }
}

/** Reads `flagged.json` from `cwd`'s cache dir (or `customDir`), returning entries or null. */
export function readFlagged(cwd, customDir) {
  const dir = customDir ? resolve(cwd, customDir) : cacheDir(cwd);
  const path = join(dir, FILENAME);
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (!data || data.version !== VERSION || !Array.isArray(data.models)) return null;
    return data.models.map((item) => ({
      file: resolve(item.file),
      key: item.key,
      options: engineOptions(item.options),
      cacheDir: item.cacheDir ? resolve(item.cacheDir) : dirname(path),
      original: item.original,
      compressed: item.compressed,
    }));
  } catch {
    return null;
  }
}
