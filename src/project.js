// Project root resolution, package.json manifest caching, and 3D ecosystem detection.
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const roots = new Map();
const reads = new Map();
const depSets = new WeakMap();

/** Nearest ancestor directory containing a package.json; `fallback` if none. */
export function projectRoot(dir, fallback) {
  const key = `${dir}\0${fallback}`;
  if (!roots.has(key)) {
    const parent = dirname(dir);
    let packageHere = false;
    try {
      packageHere = statSync(join(dir, "package.json")).isFile();
    } catch {
      // keep walking up
    }
    roots.set(key, packageHere ? dir : parent === dir ? fallback : projectRoot(parent, fallback));
  }
  return roots.get(key);
}

/** Reads and parses a project file, refreshing whenever its mtime changes. */
export function readProject(path, parse) {
  const mtimeMs = mtimeOf(path);
  const memo = reads.get(path);
  if (memo && memo.mtimeMs === mtimeMs) return memo.value;
  let text = null;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    // missing or unreadable
  }
  const value = parse(text);
  reads.set(path, { mtimeMs, value });
  return value;
}

/** Parsed package.json at `root`, or null. */
export function manifest(root) {
  return readProject(join(root, "package.json"), (text) => {
    try {
      return object(JSON.parse(text));
    } catch {
      return null;
    }
  });
}

/** Set of dependency + devDependency names in `root/package.json`. */
export function dependencies(root) {
  const pkg = manifest(root);
  if (!pkg) return new Set();
  if (!depSets.has(pkg)) {
    depSets.set(
      pkg,
      new Set(["dependencies", "devDependencies"].flatMap((field) => Object.keys(object(pkg[field]) ?? {}))),
    );
  }
  return depSets.get(pkg);
}

/**
 * Detects 3D rendering libraries in `root/package.json` to tailor loader hints and `--init` advice.
 */
export function detect3DEcosystem(root) {
  const deps = dependencies(root);
  const libraries = [];
  if (deps.has("@react-three/drei")) libraries.push("@react-three/drei");
  if (deps.has("@react-three/fiber")) libraries.push("@react-three/fiber");
  if (deps.has("three")) libraries.push("three");
  if (deps.has("@babylonjs/core") || deps.has("babylonjs")) libraries.push("babylonjs");
  if (deps.has("@google/model-viewer")) libraries.push("@google/model-viewer");
  if (deps.has("playcanvas")) libraries.push("playcanvas");
  if (deps.has("@tresjs/core") || deps.has("@tresjs/cientos")) libraries.push("tresjs");
  return {
    libraries,
    // @react-three/drei's useGLTF enables Draco & Meshopt decoding by default
    hasAutoMeshopt: deps.has("@react-three/drei"),
    hasAutoDraco: deps.has("@react-three/drei") || deps.has("@google/model-viewer"),
  };
}

/** Last modified timestamp in ms, or -1 if missing. */
export function mtimeOf(path) {
  try {
    return statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? -1;
  } catch {
    return -1;
  }
}

/** Returns `value` if it is a plain non-array object, else null. */
export function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}
