// Implements `--check` (and `--check --json` / `--github`): discovers 3D models, measures them
// into the shared cache without modifying any files, and reports savings + actionable commands.
import { statSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { fill } from "./batch.js";
import { cacheDir, entryKind, reportable } from "./cache.js";
import { EXTENSIONS } from "./models.js";
import { engineOptions } from "./options.js";
import { distinct } from "./paths.js";
import { detect3DEcosystem, projectRoot } from "./project.js";
import { excluded, projectModels } from "./scan.js";
import { cached } from "./shrink.js";
import { compact, count, pathFrom, plain, printable, reviewCommand, shrinkCommand, size, smaller } from "./text.js";
import { VERSION } from "./version.js";

/**
 * Discovers all target `.glb` / `.gltf` files from `inputs` (files or directories; defaults to `cwd`).
 */
export function collectModels(inputs, { cwd = process.cwd(), exclude = [] } = {}) {
  const roots = inputs.length ? inputs : ["."];
  const files = [];
  const errors = [];

  for (const input of roots) {
    const abs = resolve(cwd, input);
    let stat;
    try {
      stat = statSync(abs);
    } catch (error) {
      errors.push({ file: input, error: plain(error) });
      continue;
    }
    if (stat.isDirectory()) {
      const found = projectModels(abs, 0, exclude, {
        base: abs,
        top: cwd,
        nested: true,
        onError: (p, err) => errors.push({ file: pathFrom(cwd, p), error: plain(err) }),
      });
      for (const file of found) {
        if (!cached(file)) files.push(file);
      }
    } else if (stat.isFile()) {
      if (!EXTENSIONS.includes(extname(abs).toLowerCase())) {
        errors.push({ file: input, error: "not a .glb or .gltf file" });
        continue;
      }
      if (!excluded(cwd, abs, exclude) && !cached(abs)) files.push(abs);
    } else {
      errors.push({ file: input, error: "not a file or directory" });
    }
  }

  return { files: distinct(files), errors };
}

/**
 * Measures collected models into each package's cache dir (or `customCacheDir`) and returns
 * structured results suitable for `--check`, `--json`, `--github`, and `--review`.
 */
export async function measureModels(
  files,
  {
    cwd = process.cwd(),
    options: rawOptions = {},
    thresholds,
    cacheDir: customCacheDir,
    jobs,
    progress = false,
    savePreview = false,
  } = {},
) {
  const options = engineOptions(rawOptions);
  const byDir = new Map();
  for (const file of files) {
    const home = projectRoot(dirname(file), cwd);
    const dir = customCacheDir ? resolve(home, customCacheDir) : cacheDir(home);
    const local = cacheDir(home);
    const group = byDir.get(dir) ?? { dir, failures: local, files: [] };
    group.files.push(file);
    byDir.set(dir, group);
  }

  const entries = [];
  for (const group of byDir.values()) {
    const { results } = await fill({
      dir: group.dir,
      failures: group.failures,
      files: group.files,
      options,
      progress,
      savePreview,
      jobs,
    });
    for (const file of group.files) {
      const res = results.get(file);
      entries.push({
        file,
        rel: pathFrom(cwd, file),
        key: res?.key ?? null,
        entry: res?.entry ?? null,
        previewPath: res?.previewPath ?? null,
        cacheDir: group.dir,
      });
    }
  }

  const flagged = [];
  const clean = [];
  const skipped = [];
  const failed = [];

  for (const item of entries) {
    const kind = entryKind(item.entry);
    if (kind === "failed") failed.push(item);
    else if (kind === "skipped") skipped.push(item);
    else if (reportable(item.entry, thresholds)) flagged.push(item);
    else clean.push(item);
  }

  flagged.sort((a, b) => b.entry.original - b.entry.compressed - (a.entry.original - a.entry.compressed));
  return { flagged, clean, skipped, failed, options };
}

/** Executes `--check` and prints terminal, `--json`, or `--github` output. Returns exit code 0, 1, or 2. */
export async function runCheck(inputs, config) {
  const { cwd = process.cwd(), json = false, github = false, exclude = [], thresholds, options: rawOptions, cacheDir: customCacheDir, jobs } = config;
  const options = engineOptions(rawOptions);
  const { files, errors } = collectModels(inputs, { cwd, exclude });

  const { flagged, clean, skipped, failed } = await measureModels(files, {
    cwd,
    options,
    thresholds,
    cacheDir: customCacheDir,
    jobs,
    progress: !json && !github,
    savePreview: false,
  });

  const totalBefore = flagged.reduce((s, x) => s + x.entry.original, 0);
  const totalAfter = flagged.reduce((s, x) => s + x.entry.compressed, 0);
  const totalSaved = totalBefore - totalAfter;

  if (json) {
    const doc = {
      schema: 1,
      version: VERSION,
      preset: options.preset,
      maxTextureSize: options.maxTextureSize,
      textureQuality: options.textureQuality,
      thresholds,
      summary: {
        checked: files.length,
        flagged: flagged.length,
        clean: clean.length,
        skipped: skipped.length,
        failed: failed.length + errors.length,
        originalBytes: totalBefore,
        compressedBytes: totalAfter,
        savedBytes: totalSaved,
        savedPercent: totalBefore > 0 ? smaller(totalBefore, totalAfter) : 0,
      },
      models: flagged.map((item) => ({
        path: item.rel,
        format: item.entry.format ?? "glb",
        originalBytes: item.entry.original,
        compressedBytes: item.entry.compressed,
        savedBytes: item.entry.original - item.entry.compressed,
        savedPercent: smaller(item.entry.original, item.entry.compressed),
        originalGzipBytes: item.entry.originalGzip ?? null,
        compressedGzipBytes: item.entry.compressedGzip ?? null,
        triangles: item.entry.triangles ?? 0,
        primitives: item.entry.primitives ?? 0,
        textureCount: item.entry.textureCount ?? 0,
        vramBytes: item.entry.vramBytes ?? 0,
        addedExtensions: item.entry.addedExtensions ?? [],
        addedDecoders: item.entry.addedDecoders ?? [],
        preset: item.entry.preset ?? options.preset,
      })),
      skipped: skipped.map((item) => ({ path: item.rel, reason: item.entry.skipped })),
      errors: [
        ...errors.map((e) => ({ path: e.file, error: e.error })),
        ...failed.map((f) => ({ path: f.rel, error: f.entry.skipped })),
      ],
    };
    process.stdout.write(`${JSON.stringify(doc, null, 2)}\n`);
    if (errors.length || failed.length) return 2;
    return flagged.length > 0 ? 1 : 0;
  }

  if (github) {
    for (const item of flagged) {
      const e = item.entry;
      const pct = smaller(e.original, e.compressed);
      const msg = `${item.rel} could be ${pct}% smaller (${size(e.original)} -> ${size(e.compressed)}, preset: ${options.preset})`;
      process.stdout.write(`::warning file=${item.rel}::${msg}\n`);
    }
    for (const err of errors) {
      process.stdout.write(`::error file=${err.file}::${err.error}\n`);
    }
    for (const fail of failed) {
      process.stdout.write(`::error file=${fail.rel}::${fail.entry.skipped}\n`);
    }
    if (errors.length || failed.length) return 2;
    return flagged.length > 0 ? 1 : 0;
  }

  for (const err of errors) {
    process.stderr.write(`slimmesh: ${printable(err.file)}: ${err.error}\n`);
  }
  for (const fail of failed) {
    process.stderr.write(`slimmesh: ${printable(fail.rel)}: ${fail.entry.skipped}\n`);
  }
  for (const skip of skipped) {
    process.stderr.write(`slimmesh: skipped ${printable(skip.rel)}: ${skip.entry.skipped}\n`);
  }

  if (files.length === 0 && errors.length === 0) {
    process.stdout.write("slimmesh: no .glb or .gltf files found.\n");
    return 0;
  }

  if (flagged.length === 0) {
    if (errors.length === 0 && failed.length === 0) {
      process.stdout.write(
        `slimmesh: checked ${count(files.length, "3D model")}; none could be at least ${size(thresholds.minSavedBytes)} and ${thresholds.minSavedPercent}% smaller (preset: ${options.preset}). Models unchanged.\n`,
      );
      return 0;
    }
    return 2;
  }

  const ecosystem = detect3DEcosystem(projectRoot(cwd, cwd));
  for (const item of flagged) {
    const e = item.entry;
    const pct = smaller(e.original, e.compressed);
    const tris = e.triangles > 0 ? `, ${compact(e.triangles)} tris` : "";
    const vram = e.vramBytes > 0 ? `, ~${size(e.vramBytes)} VRAM` : "";
    const decoders = e.addedDecoders?.length
      ? ` [${e.addedDecoders.join("+")}${ecosystem.hasAutoMeshopt && e.addedDecoders.every((d) => d === "MeshoptDecoder" || d === "DRACOLoader") ? " built into drei" : " required"}]`
      : "";
    process.stdout.write(
      `${printable(item.rel)}: could be ${pct}% smaller (${size(e.original)} → ${size(e.compressed)}${tris}${vram})${decoders}\n`,
    );
  }

  process.stdout.write(
    `slimmesh: ${count(flagged.length, "3D model")} could be ${size(totalSaved)} smaller (${size(totalBefore)} → ${size(totalAfter)}, ${smaller(totalBefore, totalAfter)}% smaller, preset: ${options.preset}). Models unchanged.\n`,
  );

  const reviewCmd = reviewCommand(inputs, { ...options, minSavedBytes: thresholds.minSavedBytes, minSavedPercent: thresholds.minSavedPercent, cacheDir: customCacheDir, exclude });
  process.stdout.write(`slimmesh: preview in 3D before changing anything: ${reviewCmd} --serve --open\n`);

  const glbTargets = flagged.filter((x) => x.entry.format !== "gltf").map((x) => x.rel);
  if (glbTargets.length > 0) {
    const shrinkCmd = shrinkCommand(glbTargets, options);
    process.stdout.write(`slimmesh: optimize in place (commit first): ${shrinkCmd}\n`);
  }

  return errors.length || failed.length ? 2 : 1;
}
