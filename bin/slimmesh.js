#!/usr/bin/env node
// CLI for oxlint-plugin-slimmesh: check, inspect, review in 3D, or optimize .glb and .gltf models locally.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runCheck } from "../src/check.js";
import { loadConfig } from "../src/config.js";
import { readFlagged } from "../src/flagged.js";
import { changedModels, restorable } from "../src/git.js";
import { runInspect } from "../src/inspect.js";
import { DEFAULTS, must, PRESETS, THRESHOLDS, valid } from "../src/options.js";
import { runReview } from "../src/review.js";
import { initGuide, writeInit } from "../src/setup.js";
import { shrink } from "../src/shrink.js";
import { count, pathFrom, plain, printable, restoreCommand, size, smaller, underVitePlus } from "../src/text.js";
import { VERSION } from "../src/version.js";

const HELP = `usage: oxlint-plugin-slimmesh MODEL... [options]
       oxlint-plugin-slimmesh MODEL -o OUT.glb [options]
       oxlint-plugin-slimmesh --flagged [options]
       oxlint-plugin-slimmesh --check [PATH...] [--json|--github] [options]
       oxlint-plugin-slimmesh --review [PATH...] [--flagged] [--serve] [--open] [options]
       oxlint-plugin-slimmesh --inspect MODEL [--json]
       oxlint-plugin-slimmesh --init [--write]

Optimizes glTF 2.0 (.glb and .gltf) 3D assets locally with glTF-Transform, meshoptimizer, Draco,
and slot-aware texture compression (keeping normal and metallic-roughness maps lossless).
Models git can't restore are backed up to node_modules/.cache/slimmesh/originals first.

Modes:
  --check                   measure models without changing them; warms the lint cache
  --json                    with --check or --inspect, print structured JSON on stdout
  --github                  with --check, emit GitHub Actions ::warning annotations
  --review                  build a 3D before/after comparison page (changes no model)
  --serve                   with --review, serve over localhost for live WebGL & 1-click optimize
  --open                    with --review, open the review page in your browser
  --inspect MODEL           print geometry, texture, VRAM, and extension breakdown for one model
  --flagged                 use the models flagged by the last oxlint/ESLint run here
  --init                    print setup instructions for oxlint, Vite+, ESLint, or Biome
  --write                   with --init, create or merge .oxlintrc.json (or Biome script)

Optimization options:
  --preset P                ${PRESETS.join(" | ")} (default: ${DEFAULTS.preset})
                              safe:     quantize + slot-aware WebP (no extra runtime decoder)
                              meshopt:  EXT_meshopt_compression (fast decode + animations)
                              draco:    KHR_draco_mesh_compression (smallest static geometry)
                              lossless: dedup + prune + sparse + lossless PNG recompression
  --max-texture-size N      cap texture width/height in pixels (e.g. 1024, 2048; default: keep)
  --texture-quality N       WebP quality 1-100 for sRGB color textures (default: ${DEFAULTS.textureQuality})
  -o OUT.glb                write optimized .glb to OUT.glb (required for .gltf inputs)

Check & review options:
  --min-saved-bytes N       minimum saving in bytes (default: ${THRESHOLDS.minSavedBytes})
  --min-saved-percent N     minimum saving in percent (default: ${THRESHOLDS.minSavedPercent})
  --exclude PATTERN         exclude file, folder, or glob (repeatable)
  --cache-dir PATH          cache folder from each package (default: node_modules/.cache/slimmesh)
  --config FILE             read preset, thresholds, exclude, and cacheDir from .oxlintrc.json
  --staged                  check/review only models staged in git
  --since REF               check/review only models added or modified since git REF
  --stdin                   read model or folder paths from stdin (newline- or NUL-separated)
  --jobs N                  max parallel workers (or set SLIMMESH_JOBS)

  -v, --version
  -h, --help`;

const SWITCHES = {
  "--check": "check",
  "--review": "review",
  "--inspect": "inspect",
  "--flagged": "flagged",
  "--json": "json",
  "--github": "github",
  "--open": "open",
  "--serve": "serve",
  "--init": "init",
  "--write": "write",
  "--staged": "staged",
  "--stdin": "stdin",
};

const NO_LIST = `no list of flagged 3D models here: run your linter first (${underVitePlus() ? "vp lint" : "npx oxlint"} or npx eslint .)`;

function parseArgs(argv) {
  const o = {
    files: [],
    preset: undefined,
    maxTextureSize: undefined,
    textureQuality: undefined,
    minSavedBytes: undefined,
    minSavedPercent: undefined,
    exclude: [],
    cacheDir: undefined,
    config: undefined,
    output: undefined,
    since: undefined,
    jobs: undefined,
  };
  let restAreFiles = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (restAreFiles) {
      o.files.push(arg);
      continue;
    }
    if (arg === "--") {
      restAreFiles = true;
      continue;
    }
    if (arg === "-h" || arg === "--help") {
      o.help = true;
      continue;
    }
    if (arg === "-v" || arg === "--version") {
      o.version = true;
      continue;
    }
    if (arg === "--dry-run") {
      o.check = true;
      continue;
    }
    if (Object.hasOwn(SWITCHES, arg)) {
      o[SWITCHES[arg]] = true;
      continue;
    }

    let opt = arg;
    let val;
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq > 0) {
      opt = arg.slice(0, eq);
      val = arg.slice(eq + 1);
    }

    const needVal = () => {
      if (val !== undefined) return val;
      if (i + 1 >= argv.length) throw new Error(`${opt} requires a value`);
      return argv[++i];
    };

    if (opt === "-o" || opt === "--output") {
      o.output = needVal();
    } else if (opt === "--preset") {
      const v = needVal().toLowerCase();
      if (!valid("preset", v)) throw new Error(`--preset must be ${must("preset")}, not ${v}`);
      o.preset = v;
    } else if (opt === "--max-texture-size") {
      const raw = needVal();
      const v = raw === "none" || raw === "null" ? null : Number(raw);
      if (!valid("maxTextureSize", v)) throw new Error(`--max-texture-size must be ${must("maxTextureSize")}, not ${raw}`);
      o.maxTextureSize = v;
    } else if (opt === "--texture-quality") {
      const raw = needVal();
      const v = Number(raw);
      if (!valid("textureQuality", v)) throw new Error(`--texture-quality must be ${must("textureQuality")}, not ${raw}`);
      o.textureQuality = v;
    } else if (opt === "--min-saved-bytes") {
      const raw = needVal();
      const v = Number(raw);
      if (!valid("minSavedBytes", v)) throw new Error(`--min-saved-bytes must be ${must("minSavedBytes")}, not ${raw}`);
      o.minSavedBytes = v;
    } else if (opt === "--min-saved-percent") {
      const raw = needVal();
      const v = Number(raw);
      if (!valid("minSavedPercent", v)) throw new Error(`--min-saved-percent must be ${must("minSavedPercent")}, not ${raw}`);
      o.minSavedPercent = v;
    } else if (opt === "--exclude") {
      const v = needVal();
      if (!v) throw new Error("--exclude cannot be empty");
      o.exclude.push(v);
    } else if (opt === "--cache-dir") {
      o.cacheDir = needVal();
    } else if (opt === "--config") {
      o.config = needVal();
    } else if (opt === "--since") {
      o.since = needVal();
    } else if (opt === "--jobs") {
      const raw = needVal();
      const v = Number(raw);
      if (!Number.isSafeInteger(v) || v < 1) throw new Error(`--jobs must be a positive integer, not ${raw}`);
      o.jobs = v;
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option ${arg} (run with --help to see options)`);
    } else {
      o.files.push(arg);
    }
  }
  return o;
}

function readStdinPaths() {
  const raw = readFileSync(0, "utf8");
  const sep = raw.includes("\0") ? "\0" : /\r?\n/;
  return raw
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`slimmesh: ${error.message}\n`);
    process.exit(2);
  }

  if (o.help) {
    process.stdout.write(`${HELP}\n`);
    return;
  }
  if (o.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const cwd = process.cwd();

  if (o.init) {
    try {
      const text = o.write ? writeInit(cwd) : initGuide(cwd);
      process.stdout.write(`${text}\n`);
      return;
    } catch (error) {
      process.stderr.write(`slimmesh: ${plain(error)}\n`);
      process.exit(2);
    }
  }

  let fromConfig = {};
  if (o.config) {
    try {
      fromConfig = loadConfig(resolve(cwd, o.config));
    } catch (error) {
      process.stderr.write(`slimmesh: ${plain(error)}\n`);
      process.exit(2);
    }
  }

  const options = {
    preset: o.preset ?? fromConfig.preset ?? DEFAULTS.preset,
    maxTextureSize: o.maxTextureSize !== undefined ? o.maxTextureSize : (fromConfig.maxTextureSize ?? DEFAULTS.maxTextureSize),
    textureQuality: o.textureQuality ?? fromConfig.textureQuality ?? DEFAULTS.textureQuality,
  };
  const thresholds = {
    minSavedBytes: o.minSavedBytes ?? fromConfig.minSavedBytes ?? THRESHOLDS.minSavedBytes,
    minSavedPercent: o.minSavedPercent ?? fromConfig.minSavedPercent ?? THRESHOLDS.minSavedPercent,
  };
  const exclude = [...(fromConfig.exclude ?? []), ...o.exclude];
  const cacheDir = o.cacheDir ?? fromConfig.cacheDir;

  if (o.inspect) {
    if (o.files.length !== 1) {
      process.stderr.write("slimmesh: --inspect takes exactly one .glb or .gltf file\n");
      process.exit(2);
    }
    try {
      const code = await runInspect(resolve(cwd, o.files[0]), { json: Boolean(o.json), cwd });
      process.exit(code);
    } catch (error) {
      process.stderr.write(`slimmesh: ${printable(o.files[0])}: ${plain(error)}\n`);
      process.exit(2);
    }
  }

  let inputs = [...o.files];
  if (o.stdin) inputs.push(...readStdinPaths());

  if (o.staged && o.since) {
    process.stderr.write("slimmesh: use either --staged or --since, not both\n");
    process.exit(2);
  }
  if (o.staged || o.since) {
    const changed = changedModels(cwd, { staged: Boolean(o.staged), since: o.since, inputs });
    if (changed.error) {
      process.stderr.write(`slimmesh: ${changed.error}\n`);
      process.exit(2);
    }
    if (changed.files.length === 0) {
      if (o.check && o.json) {
        process.stdout.write(
          `${JSON.stringify({ schema: 1, version: VERSION, preset: options.preset, thresholds, summary: { checked: 0, flagged: 0, clean: 0, skipped: 0, failed: 0, originalBytes: 0, compressedBytes: 0, savedBytes: 0, savedPercent: 0 }, models: [], skipped: [], errors: [] }, null, 2)}\n`,
        );
      } else {
        process.stdout.write("slimmesh: no changed .glb or .gltf files.\n");
      }
      return;
    }
    inputs = changed.files;
  }

  if (o.check) {
    const code = await runCheck(inputs, {
      cwd,
      json: Boolean(o.json),
      github: Boolean(o.github),
      exclude,
      thresholds,
      options,
      cacheDir,
      jobs: o.jobs,
    });
    process.exit(code);
  }

  if (o.review) {
    let explicitFiles = null;
    if (o.flagged) {
      const items = readFlagged(cwd, cacheDir);
      if (!items || items.length === 0) {
        process.stderr.write(`slimmesh: ${NO_LIST}\n`);
        process.exit(2);
      }
      explicitFiles = items.map((x) => x.file);
    }
    const code = await runReview(inputs, {
      cwd,
      exclude,
      thresholds,
      options,
      cacheDir,
      jobs: o.jobs,
      open: Boolean(o.open),
      serve: Boolean(o.serve),
      explicitFiles,
    });
    process.exit(code);
  }

  // Optimization mode: explicit files or --flagged
  let targets = [];
  if (o.flagged) {
    if (inputs.length > 0 || o.output) {
      process.stderr.write("slimmesh: --flagged cannot be combined with explicit paths or -o\n");
      process.exit(2);
    }
    const items = readFlagged(cwd, cacheDir);
    if (!items || items.length === 0) {
      process.stderr.write(`slimmesh: ${NO_LIST}\n`);
      process.exit(2);
    }
    targets = items.map((item) => ({
      input: item.file,
      output: item.file,
      options: o.preset ? options : item.options,
      lint: item,
    }));
  } else {
    if (inputs.length === 0) {
      process.stderr.write(`${HELP}\n`);
      process.exit(2);
    }
    if (o.output && inputs.length > 1) {
      process.stderr.write("slimmesh: -o takes one input model at a time\n");
      process.exit(2);
    }
    targets = inputs.map((file) => {
      const abs = resolve(cwd, file);
      return {
        input: abs,
        output: o.output ? resolve(cwd, o.output) : abs,
        options,
        lint: null,
      };
    });
  }

  const inPlaceFiles = targets.filter((t) => t.input === t.output).map((t) => t.input);
  const gitMap = inPlaceFiles.length ? restorable(inPlaceFiles) : new Map();

  let totalOriginal = 0;
  let totalWritten = 0;
  let writtenCount = 0;
  let hadError = false;

  for (const target of targets) {
    const label = printable(pathFrom(cwd, target.input));
    const committed = gitMap.get(target.input)?.committed;
    try {
      const res = await shrink(target.input, target.output, target.options, target.lint, committed);
      const arrow = target.output !== target.input ? ` → ${printable(pathFrom(cwd, target.output))}` : "";
      process.stdout.write(`${label}${arrow}: ${res.text}\n`);
      if (res.kept) {
        const keptRel = pathFrom(cwd, res.kept);
        const origRel = pathFrom(cwd, target.input);
        process.stdout.write(`  original kept at ${printable(keptRel)} (restore: ${restoreCommand(keptRel, origRel)})\n`);
      }
      if (res.original && res.written) {
        totalOriginal += res.original;
        totalWritten += res.written;
        writtenCount++;
      }
    } catch (error) {
      hadError = true;
      process.stderr.write(`slimmesh: ${label}: ${plain(error)}\n`);
    }
  }

  if (writtenCount > 1) {
    process.stdout.write(
      `slimmesh: optimized ${count(writtenCount, "3D model")}: ${size(totalOriginal)} → ${size(totalWritten)} (${smaller(totalOriginal, totalWritten)}% smaller, saved ${size(totalOriginal - totalWritten)})\n`,
    );
  }
  if (hadError) process.exit(1);
}

main().catch((error) => {
  process.stderr.write(`slimmesh: ${plain(error)}\n`);
  process.exit(1);
});
