// Formatting, shell-safe quoting, and runnable command builders for warnings, CLI output, and summaries.
import { relative, sep } from "node:path";
import { DEFAULTS, THRESHOLDS } from "./options.js";

/** Human-readable decimal byte size (B, kB, MB, GB). */
export function size(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1000) return `${Math.round(bytes)} B`;
  const kB = bytes / 1000;
  if (Number(kB.toFixed(1)) < 10) return `${kB.toFixed(1)} kB`;
  if (Number(kB.toFixed(0)) < 1000) return `${kB.toFixed(0)} kB`;
  if (Number((bytes / 1e6).toFixed(1)) < 1000) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

/** Compact triangle/number formatting (e.g. 12.4k, 1.2M). */
export function compact(n) {
  if (!Number.isFinite(n)) return "0";
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(1)}M`;
}

/** Whole-percent reduction from `before` to `after` (clamped 1..99 when strictly smaller). */
export function smaller(before, after) {
  if (!before) return 0;
  const percent = Math.round(100 - (100 * after) / before);
  return after > 0 && after < before ? Math.min(99, Math.max(1, percent)) : percent;
}

/** Forward-slash relative path from `cwd` to `file`. */
export function pathFrom(cwd, file) {
  return relative(cwd, file).split(sep).join("/");
}

/** One-line human-readable error description. */
export function plain(error) {
  if (error?.code === "ENOENT") return "no such file or folder";
  if (error?.code === "EACCES" || error?.code === "EPERM") return "permission denied";
  if (error?.code === "EISDIR") return "a folder, not a 3D model";
  return String(error?.message ?? error);
}

/** "1 model", "5 models". */
export function count(n, noun) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** Replaces ASCII/Unicode control characters with U+FFFD so filenames cannot inject ANSI escapes. */
export function printable(text) {
  return String(text).replace(/\p{Cc}/gu, "\uFFFD");
}

/** Quotes a file path safely for shell copy-paste. */
export function quote(arg, platform = process.platform) {
  return literal(arg.startsWith("-") ? `./${arg}` : arg, platform);
}

/** Quotes an arbitrary CLI argument safely for shell copy-paste. */
export function literal(arg, platform = process.platform) {
  if (platform !== "win32" && /\p{Cc}/u.test(arg)) {
    return arg
      .split(/(\p{Cc}+)/u)
      .map((part, i) => (i % 2 ? `$'${Buffer.from(part).toString("hex").replace(/../g, "\\x$&")}'` : part && literal(part, platform)))
      .join("");
  }
  if (platform === "win32" || process.platform === "win32") arg = arg.replaceAll("\\", "/");
  const safe = platform === "win32" ? /^[\w+=:./-][\w@+=:./-]*$/ : /^[\w@+:,./-][\w@+=:,./-]*$/;
  if (safe.test(arg)) return arg;
  return platform === "win32" ? `'${arg.replace(/['\u2018-\u201b]/g, "$&$&")}'` : `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** Whether Vite+ started this process (`VP_USER_AGENT` starts with "vp/"). */
export function underVitePlus(env = process.env) {
  return (env.VP_USER_AGENT ?? "").startsWith("vp/");
}

/** Command runner prefix (`npx oxlint-plugin-slimmesh` or `vp exec oxlint-plugin-slimmesh`). */
export function runner(env = process.env) {
  return `${underVitePlus(env) ? "vp exec" : "npx"} oxlint-plugin-slimmesh`;
}

/** Builds a copy-pasteable shrink command for `files` at `options`. */
export function shrinkCommand(files, options = {}, platform = process.platform) {
  return buildCommand([], files, options, platform);
}

/** Builds a copy-pasteable `--review` command. */
export function reviewCommand(files = [], options = {}, platform = process.platform) {
  return buildCommand(["--review"], files, options, platform);
}

/** Builds a copy-pasteable `--check` command. */
export function checkCommand(files = [], options = {}, platform = process.platform) {
  return buildCommand(["--check"], files, options, platform);
}

/** Builds a copy-pasteable `--inspect` command. */
export function inspectCommand(file, platform = process.platform) {
  return `${runner()} --inspect ${quote(file, platform)}`;
}

/** Restore command to copy a backed-up original back over `target`. */
export function restoreCommand(kept, target, platform = process.platform) {
  const cmd = platform === "win32" ? "Copy-Item" : "cp";
  return `${cmd} ${quote(kept, platform)} ${quote(target, platform)}`;
}

function buildCommand(lead, files, options = {}, platform = process.platform) {
  const parts = [runner(), ...lead];
  if (options.flagged) parts.push("--flagged");
  if (options.preset && options.preset !== DEFAULTS.preset) parts.push("--preset", literal(options.preset, platform));
  if (options.maxTextureSize != null) parts.push("--max-texture-size", String(options.maxTextureSize));
  if (options.textureQuality != null && options.textureQuality !== DEFAULTS.textureQuality) {
    parts.push("--texture-quality", String(options.textureQuality));
  }
  if (options.minSavedBytes != null && options.minSavedBytes !== THRESHOLDS.minSavedBytes) {
    parts.push("--min-saved-bytes", String(options.minSavedBytes));
  }
  if (options.minSavedPercent != null && options.minSavedPercent !== THRESHOLDS.minSavedPercent) {
    parts.push("--min-saved-percent", String(options.minSavedPercent));
  }
  if (options.cacheDir) parts.push("--cache-dir", literal(options.cacheDir, platform));
  for (const pattern of options.exclude ?? []) parts.push("--exclude", literal(pattern, platform));
  if (options.output) parts.push("-o", quote(options.output, platform));
  for (const file of files) parts.push(quote(file, platform));
  return parts.join(" ");
}
