// Finds every .glb and .gltf file in a project, skipping dependencies, build output, and excluded patterns.
import { readdirSync, realpathSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { EXTENSIONS } from "./models.js";
import { CASELESS, physical } from "./paths.js";

const SKIP = new Set([
  "node_modules", "dist", "build", "out", "coverage", "target", "vendor",
  "__snapshots__", "__fixtures__", "test-results", "playwright-report", "storybook-static",
]);
const patterns = new Map();

/** Whether a root-relative path matches any glob in `exclude`. */
export function excluded(root, file, exclude = []) {
  if (exclude.length === 0) return false;
  const path = relative(root, file).split(sep).join("/");
  return exclude.some((pattern) => {
    if (!patterns.has(pattern)) patterns.set(pattern, glob(pattern));
    const match = patterns.get(pattern);
    return match.test(path) || match.test(`${path}/`);
  });
}

/** Finds all `.glb` and `.gltf` models under `root` above `minSize` bytes. */
export function projectModels(root, minSize = 0, exclude = [], options = {}) {
  return projectFiles(root, EXTENSIONS, minSize, Infinity, exclude, options);
}

/** Walks `root` for files matching `extensions` and size bounds, respecting `exclude` and nested packages. */
export function projectFiles(
  root,
  extensions,
  minSize = 0,
  maxSize = Infinity,
  exclude = [],
  { base = root, top, nested = false, onError = () => {} } = {},
) {
  const found = [];
  const anchors = (from) => (top === undefined ? [from] : [from, top]);
  const out = (from, path) => anchors(from).some((anchor) => excluded(anchor, path, exclude));
  const real = new Map();

  const leadsOut = (from, path) => {
    if (exclude.length === 0) return false;
    try {
      const target = realpathSync.native(path);
      return anchors(from).some((anchor) => {
        if (!real.has(anchor)) real.set(anchor, physical(anchor));
        return excluded(real.get(anchor), target, exclude);
      });
    } catch {
      return false;
    }
  };

  const walk = (dir, from) => {
    if (out(from, dir)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      onError(dir, error);
      return;
    }
    if (dir !== root && entries.some((entry) => entry.name === "package.json" && entry.isFile())) {
      if (!nested) return;
      from = dir;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (out(from, path)) continue;
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name) && !entry.name.endsWith("-snapshots")) walk(path, from);
      } else if ((entry.isFile() || entry.isSymbolicLink()) && extensions.includes(extname(entry.name).toLowerCase())) {
        if (entry.isSymbolicLink() && leadsOut(from, path)) continue;
        const ext = extname(entry.name).toLowerCase();
        const bytes = fileSize(path, onError);
        // .gltf JSON files can be tiny while referencing multi-megabyte external .bin/texture files
        if (bytes >= 0 && (ext === ".gltf" || bytes >= minSize) && bytes <= maxSize) found.push(path);
      }
    }
  };

  walk(root, base);
  return found;
}

function glob(pattern) {
  const trimmed = pattern.replace(/\\/g, "/").replace(/\/+$/g, "");
  if (trimmed === "." || /^(?:\.\/)+\.?$/.test(trimmed)) return /^/;
  const path = trimmed.replace(/^(?:\.\/)+|^\/+/g, "");
  if (!path) return /(?!)/;
  let source = "";
  for (let i = 0; i < path.length; i++) {
    const char = path[i];
    if (char === "*" && path[i + 1] === "*") {
      i++;
      if (path[i + 1] === "/") {
        source += "(?:[^/]+/)*";
        i++;
      } else source += ".*";
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}(?:/|$)`, CASELESS ? "i" : "");
}

function fileSize(path, onError) {
  try {
    const stat = statSync(path);
    return stat.isFile() ? stat.size : -1;
  } catch (error) {
    onError(path, error);
    return -1;
  }
}
