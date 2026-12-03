// Resolves local .glb and .gltf paths referenced in JS, TS, JSX, TSX, Vue, Svelte, and Astro code:
// relative paths, "/models/hero.glb" from public dirs, and tsconfig/jsconfig path aliases.
import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const MODEL = /\.(?:glb|gltf)$/i;
const REMOTE = /^[a-z][a-z0-9+.-]*:|^\/\//i;

/**
 * Builds a resolver `find(specifier) -> string[]` for references inside `from` within project `root`.
 */
export function finder(from, root, { publicDirs = ["public", "static"], aliases = {} }) {
  let served;
  const servedDirs = () =>
    (served ??= [...between(dirname(from), root), root]
      .flatMap((folder) => publicDirs.map((name) => join(folder, name)))
      .filter(isDirectory));
  const where = { from, root, servedDirs, aliases };
  return (path) => {
    const files = locate(path, where);
    return files.length || !path.includes("%") ? files : locate(decoded(path), where);
  };
}

/**
 * Extracts local 3D model references from a string literal in code, as `[{ file, part }]`.
 */
export function modelsIn(text, find) {
  const trimmed = text.trim();
  const whole = strip(trimmed);
  if (!usable(whole)) return [];
  const files = find(whole);
  return files.map((file) => ({ file, part: null }));
}

/** Directories strictly between `dir` and `root`, nearest first (for monorepo/sub-app public dirs). */
export function between(dir, root) {
  const dirs = [];
  let cur = dir;
  while (cur !== root) {
    dirs.push(cur);
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return dirs;
}

function strip(path) {
  // Remove query (?url, ?raw, ?v=1) and hash (#fragment)
  return path.split(/[?#]/, 1)[0];
}

function usable(path) {
  return Boolean(path && !REMOTE.test(path) && MODEL.test(path));
}

function locate(path, { from, root, servedDirs, aliases }) {
  // 1. Relative path: ./model.glb or ../assets/model.glb
  if (path.startsWith("./") || path.startsWith("../")) {
    const candidate = resolve(dirname(from), path);
    return isFile(candidate) ? [candidate] : [];
  }

  // 2. Root-relative web path: /models/hero.glb -> search publicDirs (and project root fallback)
  if (path.startsWith("/")) {
    const rel = path.slice(1);
    for (const dir of servedDirs()) {
      const candidate = resolve(dir, rel);
      if (isFile(candidate)) return [candidate];
    }
    const atRoot = resolve(root, rel);
    return isFile(atRoot) ? [atRoot] : [];
  }

  // 3. Path aliases (@/models/hero.glb, ~/assets/hero.glb, custom tsconfig paths)
  for (const [prefix, target] of Object.entries(aliases)) {
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    const targets = Array.isArray(target) ? target : [target];
    for (const folder of targets) {
      const candidate = resolve(root, folder, rest);
      if (isFile(candidate)) return [candidate];
    }
  }

  // 4. Bare path relative to publicDirs (common in Three.js: loader.load("models/robot.glb"))
  for (const dir of servedDirs()) {
    const candidate = resolve(dir, path);
    if (isFile(candidate)) return [candidate];
  }
  const fromFile = resolve(dirname(from), path);
  if (isFile(fromFile)) return [fromFile];
  const fromRoot = resolve(root, path);
  return isFile(fromRoot) ? [fromRoot] : [];
}

function decoded(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
