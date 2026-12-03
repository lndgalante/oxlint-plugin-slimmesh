// Content-hashed measurement cache in node_modules/.cache/slimmesh (or a committed cacheDir).
// One small JSON file per entry written atomically so concurrent workers never collide.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ENGINE } from "./engine.js";
import { externalResources, kind, matchesMarker, readMarker, totalPayloadBytes } from "./models.js";
import { engineOptions } from "./options.js";

const FORMAT = 1;
const keys = new Map();
const IGNORED = new Set();
const GITIGNORE = "# oxlint-plugin-slimmesh local cache, review previews, and kept originals\n*\n";

/** Default local cache directory for a package. */
export function cacheDir(cwd) {
  return join(cwd, "node_modules", ".cache", "slimmesh");
}

/** Creates `dir` and writes a `*` .gitignore inside default local cache folders. */
export function makeDir(dir) {
  const made = mkdirSync(dir, { recursive: true });
  const top = localCache(dir);
  if (top === undefined) return;
  if (IGNORED.has(top) && (made === undefined || made.length > top.length)) return;
  IGNORED.add(top);
  try {
    writeFileSync(join(top, ".gitignore"), GITIGNORE, { flag: "wx" });
  } catch {
    // already exists
  }
}

/** Returns the default local cache root if `path` is inside one, else undefined. */
export function localCache(path) {
  return /^(.*[/\\]node_modules[/\\]\.cache[/\\]slimmesh)(?:[/\\]|$)/.exec(resolve(path))?.[1];
}

/**
 * Deterministic SHA-256 cache key for a model's bytes (plus local external .bin/image files for .gltf)
 * and normalized engine options.
 */
export function key(file, bytes, rawOptions = {}) {
  const { preset, maxTextureSize, textureQuality } = engineOptions(rawOptions);
  const hash = createHash("sha256");
  hash.update(bytes);
  if (file && kind(bytes) === "gltf") {
    const { files } = externalResources(file, bytes);
    for (const dep of [...files].sort()) {
      try {
        hash.update("\0dep\0").update(dep).update("\0").update(readFileSync(dep));
      } catch {
        hash.update("\0missing\0").update(dep);
      }
    }
  }
  return hash.update(`\0${ENGINE}\0${preset}\0${maxTextureSize ?? "none"}\0${textureQuality}\0${FORMAT}`).digest("hex");
}

/** Reads a cache entry by key, or null if absent/invalid JSON. */
export function read(dir, k) {
  try {
    const entry = JSON.parse(readFileSync(join(dir, `${k}.json`), "utf8"));
    delete entry.ms;
    return entry;
  } catch {
    return null;
  }
}

/** Reads `k` from the first directory in `dirs` that contains it. */
export function readFirst(k, ...dirs) {
  for (const dir of new Set(dirs)) {
    const entry = read(dir, k);
    if (entry) return entry;
  }
  return null;
}

/** Classifies a cache entry: "measured", "skipped", "failed", or null. */
export function entryKind(entry) {
  if (!entry) return null;
  if (entry.failed) return "failed";
  if (entry.skipped) return "skipped";
  return "measured";
}

/** Whether `entry` is a valid measurement for a model of `original` bytes. */
export function valid(entry, original) {
  return (
    entryKind(entry) === "measured" &&
    ["optimized", "lossless", "original"].includes(entry.outcome) &&
    entry.original === original &&
    Number.isFinite(entry.compressed) &&
    entry.compressed >= 0
  );
}

/** Whether an optimization outcome produced a smaller file worth writing. */
export function saves(outcome) {
  return outcome === "optimized" || outcome === "lossless";
}

/** Whether a cached entry clears both saving thresholds (`minSavedBytes` and `minSavedPercent`). */
export function reportable(entry, { minSavedBytes, minSavedPercent }) {
  if (entryKind(entry) !== "measured" || !saves(entry.outcome)) return false;
  const saved = entry.original - entry.compressed;
  return saved > 0 && saved >= minSavedBytes && (100 * saved) / entry.original >= minSavedPercent;
}

/**
 * Stat-memoized descriptor for `file` at `options`: `{ size, payloadSize, format, key, marked }`.
 * Returns null if `file` cannot be read.
 */
export function fileKey(file, rawOptions = {}) {
  const options = engineOptions(rawOptions);
  const optSig = `${options.preset}\0${options.maxTextureSize ?? "none"}\0${options.textureQuality}`;
  try {
    const { size, mtimeMs, ctimeMs, dev, ino } = statSync(file);
    const memo = keys.get(file);
    if (
      memo &&
      memo.format === "glb" &&
      memo.size === size &&
      memo.mtimeMs === mtimeMs &&
      memo.ctimeMs === ctimeMs &&
      memo.dev === dev &&
      memo.ino === ino &&
      memo.optSig === optSig
    ) {
      return memo;
    }
    const bytes = readFileSync(file);
    const format = kind(bytes);
    const payloadSize = totalPayloadBytes(file, bytes);
    const marked = matchesMarker(readMarker(bytes), options);
    const descriptor = {
      size,
      payloadSize,
      format,
      mtimeMs,
      ctimeMs,
      dev,
      ino,
      optSig,
      key: key(file, bytes, options),
      marked,
    };
    keys.set(file, descriptor);
    return descriptor;
  } catch {
    return null;
  }
}

/** Atomically writes a Prettier-formatted JSON cache entry. */
export function write(dir, k, entry) {
  makeDir(dir);
  const path = join(dir, `${k}.json`);
  const tmp = join(dir, `${k}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(entry, null, 2)}\n`);
  try {
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    if (!existsSync(path)) throw error;
  }
}
