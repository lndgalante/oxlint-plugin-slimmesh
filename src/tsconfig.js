// Resolves compilerOptions.paths from tsconfig.json or jsconfig.json (including extends and
// references) so aliased 3D asset paths like "@/models/hero.glb" resolve to real files.
import { readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { mtimeOf } from "./project.js";

const found = new Map();
const told = new Set();

/** Folder aliases relative to `root`, or null if none defined. */
export function configAliases(root) {
  const memo = found.get(root);
  if (memo && [...memo.seen].every(([file, mtime]) => mtimeOf(file) === mtime)) return memo.aliases;
  const seen = new Map();
  let aliases = null;
  try {
    aliases = projectAliases(root, seen);
  } catch {
    // Fall back to default aliases
  }
  found.set(root, { aliases, seen });
  return aliases;
}

function projectAliases(root, seen) {
  const tsconfig = join(root, "tsconfig.json");
  seen.set(tsconfig, mtimeOf(tsconfig));
  const leaf = seen.get(tsconfig) >= 0 ? tsconfig : join(root, "jsconfig.json");
  const options = effective(leaf, dirname(leaf), seen, new Set());
  if (options?.paths !== undefined) return aliasesOf(options, root, dirname(leaf));
  for (const reference of load(leaf, seen)?.references ?? []) {
    if (typeof reference?.path !== "string") continue;
    const file = configFile(resolve(dirname(leaf), reference.path), seen);
    if (!file) continue;
    const referenced = effective(file, dirname(file), seen, new Set());
    const aliases = referenced?.paths !== undefined ? aliasesOf(referenced, root, dirname(file)) : null;
    if (aliases) return aliases;
  }
  return null;
}

function effective(file, configDir, seen, chain) {
  if (chain.has(file)) return {};
  chain.add(file);
  const config = load(file, seen);
  if (!config) return null;
  let options = {};
  const extended = typeof config.extends === "string" ? [config.extends] : Array.isArray(config.extends) ? config.extends : [];
  for (const spec of extended) {
    const base =
      typeof spec === "string" && (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("${configDir}"))
        ? configFile(resolve(dirname(file), expand(spec, configDir)), seen)
        : null;
    if (base) options = { ...options, ...effective(base, configDir, seen, new Set(chain)) };
  }
  const own = config.compilerOptions ?? {};
  if ("baseUrl" in own) options.baseUrl = typeof own.baseUrl === "string" ? resolve(dirname(file), expand(own.baseUrl, configDir)) : undefined;
  if ("paths" in own) {
    options.paths = own.paths && typeof own.paths === "object" ? own.paths : null;
    options.pathsDir = dirname(file);
  }
  return options;
}

function aliasesOf({ paths, pathsDir, baseUrl }, root, configDir) {
  const aliases = {};
  for (const [pattern, targets] of Object.entries(paths ?? {})) {
    if (pattern === "*" || !pattern.endsWith("*") || !Array.isArray(targets)) continue;
    const folders = targets
      .filter((target) => typeof target === "string" && target.endsWith("*"))
      .map((target) => {
        const folder = relative(root, resolve(baseUrl ?? pathsDir, expand(target, configDir).slice(0, -1))).split(sep).join("/");
        return folder ? `${folder}/` : "";
      });
    if (folders.length) aliases[pattern.slice(0, -1)] = folders.length === 1 ? folders[0] : folders;
  }
  return Object.keys(aliases).length ? aliases : null;
}

function load(file, seen) {
  seen.set(file, mtimeOf(file));
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  try {
    return parseJsonc(text);
  } catch (error) {
    if (!told.has(file)) {
      told.add(file);
      process.stderr.write(`slimmesh: couldn't read path aliases from ${file}: ${error.message}\n`);
    }
    return null;
  }
}

function configFile(path, seen) {
  for (const file of [path, `${path}.json`, join(path, "tsconfig.json")]) {
    seen.set(file, mtimeOf(file));
    try {
      if (statSync(file).isFile()) return file;
    } catch {
      // try next
    }
  }
  return null;
}

/** Parses JSONC (BOM, // and /* comments, trailing commas). */
export function parseJsonc(text) {
  const bare = text.replace(/^\uFEFF/, "").replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match) => (match.startsWith('"') ? match : ""));
  return JSON.parse(bare.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (match) => (match === "," ? "" : match)));
}

function expand(path, configDir) {
  return path.replace(/^\$\{configDir\}/, configDir);
}
