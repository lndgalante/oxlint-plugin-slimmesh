// Aggregates lint results across files, writes flagged.json for --flagged, and prints a concise
// end-of-run summary table on stderr for interactive CLI lints.
import { dirname } from "node:path";
import { cacheDir, readFirst, reportable } from "./cache.js";
import { writeFlagged } from "./flagged.js";
import { forPeople } from "./linter.js";
import { physical } from "./paths.js";
import { projectRoot } from "./project.js";
import { projectModels } from "./scan.js";
import { compact, count, pathFrom, printable, reviewCommand, shrinkCommand, size, smaller } from "./text.js";

const flagged = new Map(); // physical path -> entry
const referenced = new Set(); // physical paths referenced in linted code
const watched = new Map(); // root -> { options, thresholds, dir, exclude, scan, unreferenced }
let computedTotal = 0;
let keptCount = 0;
let neverHint = null;

export function watch(root, info) {
  if (!watched.has(root)) watched.set(root, info);
}

export function name(file) {
  referenced.add(physical(file));
}

export function flag(file, entry) {
  const key = physical(file);
  if (!flagged.has(key)) flagged.set(key, { file, ...entry });
}

export function keep() {
  keptCount++;
}

export function measured({ computed = 0 } = {}) {
  computedTotal += computed;
}

export function neverLine(command, folder) {
  neverHint ??= `slimmesh: uncached 3D models were skipped (measure: "never"); run ${command} to fill ${folder}`;
}

/** Emits summary table and writes flagged.json at process exit. */
export function summarize(cwd = process.cwd()) {
  // Persist flagged.json per package root so `npx oxlint-plugin-slimmesh --flagged` works
  const byRoot = new Map();
  for (const root of watched.keys()) byRoot.set(root, []);
  for (const item of flagged.values()) {
    const home = projectRoot(dirname(item.file), cwd);
    const list = byRoot.get(home) ?? [];
    list.push({
      file: item.file,
      key: item.key,
      options: item.options,
      cacheDir: item.cacheDir,
      original: item.original,
      compressed: item.compressed,
    });
    byRoot.set(home, list);
  }
  for (const [root, items] of byRoot) {
    if (items.length === 0) continue;
    try {
      writeFlagged(cacheDir(root), items);
    } catch {
      // Read-only cache folder shouldn't fail the lint
    }
  }

  if (!forPeople()) return;
  if (neverHint) process.stderr.write(`${printable(neverHint)}\n`);

  const unreferencedItems = collectUnreferenced();
  const items = [...flagged.values()].sort((a, b) => b.original - b.compressed - (a.original - a.compressed));

  if (items.length === 0 && unreferencedItems.length === 0) {
    if (computedTotal > 0 && keptCount === 0) {
      const sample = [...watched.values()][0];
      if (sample) {
        const { minSavedBytes, minSavedPercent } = sample.thresholds;
        process.stderr.write(
          `slimmesh: ${computedTotal === 1 ? "the model measured" : `the ${computedTotal} models measured`} couldn't be at least ${size(minSavedBytes)} and ${minSavedPercent}% smaller, so ${computedTotal === 1 ? "it isn't" : "none are"} flagged\n`,
        );
      }
    }
    return;
  }

  if (items.length > 0) {
    const totalBefore = items.reduce((sum, x) => sum + x.original, 0);
    const totalAfter = items.reduce((sum, x) => sum + x.compressed, 0);
    const totalSaved = totalBefore - totalAfter;
    process.stderr.write(
      `\nslimmesh: ${count(items.length, "flagged 3D model")} could be ${size(totalSaved)} smaller in all (${size(totalBefore)} → ${size(totalAfter)}, ${smaller(totalBefore, totalAfter)}% smaller):\n`,
    );
    printTable(items, cwd);
    const onlyGlb = items.filter((item) => item.format !== "gltf");
    const sampleOpts = items[0].options;
    const reviewCmd = reviewCommand([], { flagged: true, ...sampleOpts });
    process.stderr.write(`slimmesh: to inspect ${items.length === 1 ? "it" : "them"} before and after in 3D, run: ${reviewCmd} --serve --open\n`);
    if (onlyGlb.length > 0) {
      const shrinkCmd = shrinkCommand([], { flagged: true, ...sampleOpts });
      process.stderr.write(`slimmesh: to optimize the ${count(onlyGlb.length, "flagged .glb model")} in place (commit first), run: ${shrinkCmd}\n`);
    }
  }

  if (unreferencedItems.length > 0) {
    process.stderr.write(
      `slimmesh: ${count(unreferencedItems.length, "other 3D model")} not referenced in linted code could also be smaller:\n`,
    );
    printTable(unreferencedItems, cwd);
  }
}

function printTable(items, cwd) {
  const rows = items.map((item) => ({
    label: printable(pathFrom(cwd, item.file)),
    before: size(item.original),
    after: size(item.compressed),
    saves: size(item.original - item.compressed),
    tris: item.triangles != null ? compact(item.triangles) : "-",
    preset: item.options?.preset ?? item.preset ?? "safe",
  }));
  const nameW = Math.max(5, ...rows.map((r) => r.label.length));
  const beforeW = Math.max(3, ...rows.map((r) => r.before.length));
  const afterW = Math.max(5, ...rows.map((r) => r.after.length));
  const savesW = Math.max(5, ...rows.map((r) => r.saves.length));
  const trisW = Math.max(4, ...rows.map((r) => r.tris.length));
  process.stderr.write(
    `  ${"model".padEnd(nameW)}  ${"now".padStart(beforeW)}   ${"after".padStart(afterW)}  ${"saves".padStart(savesW)}  ${"tris".padStart(trisW)}  preset\n`,
  );
  for (const r of rows) {
    process.stderr.write(
      `  ${r.label.padEnd(nameW)}  ${r.before.padStart(beforeW)} → ${r.after.padStart(afterW)}  ${r.saves.padStart(savesW)}  ${r.tris.padStart(trisW)}  ${r.preset}\n`,
    );
  }
}

function collectUnreferenced() {
  const out = [];
  const seen = new Set();
  for (const [root, info] of watched) {
    if (info.scan !== "project" || info.unreferenced === "off") continue;
    for (const file of projectModels(root, info.thresholds.minSavedBytes, info.exclude)) {
      const disk = physical(file);
      if (referenced.has(disk) || flagged.has(disk) || seen.has(disk)) continue;
      seen.add(disk);
      const entry = readFirst(info.fileKeyFor(file), info.dir, cacheDir(root));
      if (entry && reportable(entry, info.thresholds)) {
        out.push({
          file,
          original: entry.original,
          compressed: entry.compressed,
          triangles: entry.triangles,
          preset: entry.preset,
          options: info.options,
        });
      }
    }
  }
  return out.sort((a, b) => b.original - b.compressed - (a.original - a.compressed));
}
