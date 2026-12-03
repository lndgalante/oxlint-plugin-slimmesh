// Safe, atomic on-disk optimization of a single 3D model, with cached preview reuse and
// automatic original backups in node_modules/.cache/slimmesh/originals for files git can't restore.
import { createHash } from "node:crypto";
import { accessSync, chmodSync, closeSync, constants, fsyncSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { findPreview } from "./batch.js";
import { cacheDir, key, localCache, makeDir, readFirst, saves, valid } from "./cache.js";
import { optimize } from "./engine.js";
import { externalResources, kind, matchesMarker, readMarker, refuse, totalPayloadBytes } from "./models.js";
import { engineOptions } from "./options.js";
import { inside, physical } from "./paths.js";
import { projectRoot } from "./project.js";
import { pathFrom, plain, size, smaller } from "./text.js";

export const KEPT = "a copy of an original this command kept";

/**
 * Optimizes `input` and writes the resulting `.glb` to `output`.
 * - Reuses verified previews written by `--review` when available.
 * - Never modifies a `.gltf` with external buffers/textures in place (requires `-o out.glb`).
 * - Copies uncommitted/untracked originals to `node_modules/.cache/slimmesh/originals` first.
 */
export async function shrink(input, output, rawOptions = {}, lint = null, committed = null) {
  const options = engineOptions(rawOptions);
  const originals = join(home(input), "originals");
  const refused = cached(input);
  input = realpathSync(input);
  const named = output;
  try {
    output = realpathSync(output);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const inPlace = output === input;
  if (inPlace && refused) return { text: `${refused}; left as is` };

  const bytes = readFileSync(input);
  refuse(input, bytes);
  const format = kind(bytes);

  if (inPlace && format === "gltf") {
    const suggested = `${input.replace(/\.gltf$/i, "")}.glb`;
    throw new Error(`cannot overwrite .gltf in place (may have external .bin/textures); write a .glb instead with -o ${basename(suggested)}`);
  }

  if (!inPlace && extname(output).toLowerCase() !== ".glb") {
    throw new Error(`output path ${named} must end in .glb`);
  }

  if (matchesMarker(readMarker(bytes), options)) {
    if (inPlace) return { text: `already optimized by slimmesh (preset: ${options.preset}); left as is` };
    save(output, bytes);
    return { text: `already optimized by slimmesh (preset: ${options.preset}); copied as is` };
  }

  const k = key(input, bytes, options);
  if (lint?.key && k !== lint.key) {
    throw new Error("changed since the last lint here; left as is (lint again to check it)");
  }

  const payloadBytes = totalPayloadBytes(input, bytes);
  const folders = [...new Set([home(input), cacheDir(projectRoot(process.cwd(), process.cwd()))])];
  const reused = cachedPreview(k, payloadBytes, folders);

  let result;
  let outcome;
  let addedDecoders = [];

  if (reused) {
    result = reused.result;
    outcome = reused.outcome;
    addedDecoders = reused.addedDecoders;
  } else {
    const res = await optimize(input, options);
    result = res.output;
    outcome = res.outcome;
    addedDecoders = res.addedDecoders;
  }

  if (!result || result.length >= payloadBytes) {
    if (inPlace) return { text: "slimmesh couldn't make it smaller; left as is" };
    if (format === "glb") {
      save(output, bytes);
      return { text: "slimmesh couldn't make it smaller; copied as is" };
    }
    return { text: "slimmesh couldn't make it smaller; skipped" };
  }

  // Re-check disk bytes before in-place replacement in case a fresh export landed mid-run
  if (inPlace && !readFileSync(input).equals(bytes)) {
    throw new Error("changed while optimizing; left as is");
  }
  if (inPlace) writable(input);

  const kept = inPlace ? keepOriginal(bytes, basename(physical(input)), originals, committed) : undefined;
  try {
    save(output, result);
  } catch (error) {
    throw inPlace || !error.code ? error : new Error(`can't write ${named}: ${plain(error)}`);
  }

  const decoderSuffix = addedDecoders.length ? `, requires ${addedDecoders.join(" + ")}` : "";
  const extraDeps = format === "gltf" ? externalResources(input, bytes).files.length : 0;
  const gltfNote = format === "gltf" && extraDeps > 0 ? ` (packed ${extraDeps + 1} files into 1 .glb)` : "";
  const mode = outcome === "lossless" ? "lossless" : `preset: ${options.preset}`;
  const text = `${size(payloadBytes)} → ${size(result.length)} (${smaller(payloadBytes, result.length)}% smaller, ${mode}${decoderSuffix})${gltfNote}`;
  return { text, original: payloadBytes, written: result.length, ...(kept && { kept }) };
}

/** Returns a reason why `path` should never be shrunk in place (inside cache/originals), or undefined. */
export function cached(path, followLinks = true) {
  const disk = followLinks ? physical(resolve(path)) : resolve(path);
  const folder = [localCache(disk), physical(home(path))].find((dir) => dir !== undefined && inside(dir, disk));
  if (folder === undefined) return undefined;
  return inside(join(folder, "originals"), disk) ? KEPT : "in slimmesh's cache folder";
}

function home(path) {
  return cacheDir(projectRoot(dirname(resolve(path)), process.cwd()));
}

function cachedPreview(k, payloadBytes, folders) {
  const entry = readFirst(k, ...folders);
  if (!entry || !valid(entry, payloadBytes) || !saves(entry.outcome) || entry.compressed >= payloadBytes) return null;
  const result = findPreview(folders, k, entry.compressed);
  if (!result) return null;
  return { result, outcome: entry.outcome, addedDecoders: entry.addedDecoders ?? [] };
}

function keepOriginal(bytes, name, dir, committed) {
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hash === committed) return undefined;
  const path = join(dir, hash.slice(0, 16), name);
  try {
    if (readFileSync(path).equals(bytes)) return path;
  } catch {
    // not backed up yet
  }
  try {
    makeDir(dirname(path));
    save(path, bytes, true);
  } catch (error) {
    const why = error.code === "EEXIST" || error.code === "ENOTDIR" ? "a file is in the way" : plain(error);
    throw new Error(`can't keep a copy of the original in ${pathFrom(process.cwd(), dir)} (${why}), so it's left as is`);
  }
  return path;
}

/** Atomic whole-file write with optional fsync durability and mode preservation. */
export function save(path, bytes, durable = false) {
  writable(path);
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
  try {
    if (durable) {
      const fd = openSync(tmp, "w");
      try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } else {
      writeFileSync(tmp, bytes);
    }
    try {
      chmodSync(tmp, statSync(path).mode & 0o7777);
    } catch {
      // new file keeps default mode
    }
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    if (error.code === "ENOENT") throw new Error(`can't write ${path}: its folder doesn't exist`);
    throw error;
  }
  if (durable) for (const dir of [dirname(path), dirname(dirname(path))]) syncFolder(dir);
}

function syncFolder(dir) {
  if (process.platform === "win32") return;
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // ignore filesystems that don't support directory fsync
  }
}

function writable(path) {
  try {
    accessSync(path, constants.W_OK);
    if ((statSync(path).mode & 0o222) === 0) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  try {
    accessSync(dirname(path), constants.W_OK);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
