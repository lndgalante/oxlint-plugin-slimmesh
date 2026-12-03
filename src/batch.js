// Measures uncached 3D models, writes cache entries atomically, and optionally saves preview .glb files.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { isatty } from "node:tty";
import { key, makeDir, readFirst, write } from "./cache.js";
import { optimize } from "./engine.js";
import { matchesMarker, readMarker, totalPayloadBytes, unsupported } from "./models.js";
import { engineOptions } from "./options.js";
import { count, plain } from "./text.js";

/** Preview file name inside `<cacheDir>/previews/`. */
export function previewName(k) {
  return `${k}.glb`;
}

/** Finds a previously written preview `.glb` matching `k` and expected byte length, or null. */
export function findPreview(dirs, k, expectedBytes) {
  for (const dir of new Set(dirs)) {
    const path = join(dir, "previews", previewName(k));
    try {
      const bytes = readFileSync(path);
      if (bytes.length === expectedBytes) return bytes;
    } catch {
      // not found in this dir
    }
  }
  return null;
}

/** Saves preview bytes atomically into `<dir>/previews/<k>.glb`. */
export function writePreview(dir, k, bytes) {
  const folder = join(dir, "previews");
  makeDir(folder);
  const path = join(folder, previewName(k));
  const tmp = join(folder, `.${k}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
  writeFileSync(tmp, bytes);
  try {
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    if (!existsSync(path)) throw error;
  }
  return path;
}

/**
 * Measures one model at `file` with `options`, writing its cache entry to `dir` (or `failures` on error).
 * Returns `{ key, entry, computed, previewPath }`.
 */
export async function measureOne(file, { dir, failures, options: rawOptions, savePreview = false } = {}) {
  const options = engineOptions(rawOptions);
  const failureDir = failures ?? dir;
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    return { key: null, entry: { skipped: plain(error), failed: true }, computed: false };
  }

  const k = key(file, bytes, options);
  const existing = readFirst(k, dir, failureDir);
  if (existing && (!savePreview || existing.outcome === "original" || existing.skipped || existing.failed || findPreview([dir, failureDir], k, existing.compressed))) {
    return { key: k, entry: existing, computed: false };
  }

  // Already stamped by slimmesh at these exact options
  if (matchesMarker(readMarker(bytes), options)) {
    const payload = totalPayloadBytes(file, bytes);
    const entry = {
      original: payload,
      compressed: payload,
      outcome: "original",
      preset: options.preset,
      marked: true,
    };
    return { key: k, entry, computed: false };
  }

  const skipReason = unsupported(file, bytes);
  if (skipReason) {
    const entry = { original: bytes.length, skipped: skipReason };
    write(dir, k, entry);
    return { key: k, entry, computed: false };
  }

  try {
    const res = await optimize(file, options);
    const entry = {
      original: res.before.bytes,
      compressed: res.output ? res.output.length : res.before.bytes,
      originalGzip: res.before.gzipBytes,
      compressedGzip: res.output ? res.after.gzipBytes : res.before.gzipBytes,
      outcome: res.outcome,
      preset: res.preset,
      format: res.before.format,
      triangles: res.before.triangles,
      afterTriangles: res.after.triangles,
      primitives: res.before.primitives,
      afterPrimitives: res.after.primitives,
      textureCount: res.before.textureCount,
      originalTextureBytes: res.before.totalTextureBytes,
      compressedTextureBytes: res.after.totalTextureBytes,
      originalGeometryBytes: res.before.totalGeometryBytes,
      compressedGeometryBytes: res.after.totalGeometryBytes,
      vramBytes: res.before.estimatedVramBytes,
      afterVramBytes: res.after.estimatedVramBytes,
      extensions: res.after.extensions,
      addedExtensions: res.addedExtensions,
      requiredDecoders: res.requiredDecoders,
      addedDecoders: res.addedDecoders,
    };
    write(dir, k, entry);
    let previewPath;
    if (savePreview && res.output && res.output.length < res.before.bytes) {
      previewPath = writePreview(failureDir, k, res.output);
    }
    return { key: k, entry, computed: true, previewPath };
  } catch (error) {
    const entry = { original: bytes.length, skipped: plain(error), failed: true };
    write(failureDir, k, entry);
    return { key: k, entry, computed: false };
  }
}

/**
 * Measures a batch of `files` with bounded async concurrency, reporting progress on stderr when enabled.
 */
export async function fill({
  dir,
  failures,
  files,
  options: rawOptions,
  progress = false,
  savePreview = false,
  jobs,
} = {}) {
  const options = engineOptions(rawOptions);
  const start = Date.now();
  const total = files.length;
  if (total === 0) return { computed: 0, ms: 0, results: new Map() };

  const tty = progress && isatty(2);
  if (progress) {
    const note = `slimmesh: measuring ${count(total, "3D model")} not in the cache yet...`;
    process.stderr.write(tty ? `\r\x1b[K${note}` : `${note}\n`);
  }

  const envJobs = Number(process.env.SLIMMESH_JOBS);
  const defaultJobs = Number.isInteger(envJobs) && envJobs >= 1 ? envJobs : Math.min(4, availableParallelism());
  const maxJobs = Math.max(1, Math.min(total, jobs ?? defaultJobs));
  const results = new Map();
  let next = 0;
  let done = 0;
  let computed = 0;

  async function worker() {
    while (next < total) {
      const file = files[next++];
      const res = await measureOne(file, { dir, failures, options, savePreview });
      results.set(file, res);
      if (res.computed) computed++;
      done++;
      if (tty) {
        process.stderr.write(`\r\x1b[Kslimmesh: measuring ${done}/${total} 3D models...`);
      }
    }
  }

  await Promise.all(Array.from({ length: maxJobs }, () => worker()));
  if (tty) process.stderr.write("\r\x1b[K");
  return { computed, ms: Date.now() - start, results };
}
