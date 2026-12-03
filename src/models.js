// Fast header inspection, marker reading, Git LFS detection, and external URI resolution for
// glTF 2.0 (.glb and .gltf) files without decoding full buffers or textures.
import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

export const EXTENSIONS = [".glb", ".gltf"];
export const LFS = "a Git LFS pointer, not the 3D model itself";
export const MARKER_VERSION = 1;

// Cap individual models at 256 MiB so a single worker thread cannot exhaust V8/WASM memory.
const MAX_BYTES = 256 * 1024 * 1024;
const POINTER = Buffer.from("version https://git-lfs.github.com/spec/");
const GLB_MAGIC = 0x46546c67; // "glTF" little-endian
const JSON_CHUNK = 0x4e4f534a; // "JSON" little-endian
const REMOTE_OR_DATA = /^(?:data:|[a-z][a-z0-9+.-]*:|\/\/)/i;

/** Whether `bytes` is a Git LFS pointer file. */
export function pointer(bytes) {
  return bytes.length >= POINTER.length && bytes.length < 1024 && bytes.subarray(0, POINTER.length).equals(POINTER);
}

/** "glb", "gltf", or null for anything else. */
export function kind(bytes) {
  if (bytes.length >= 20) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) === GLB_MAGIC) {
      const version = view.getUint32(4, true);
      return version === 2 ? "glb" : null;
    }
  }
  const json = readGltfJson(bytes);
  if (json && typeof json.asset?.version === "string" && json.asset.version.startsWith("2.")) return "gltf";
  return null;
}

/** Reads the parsed root JSON of a GLB's first chunk, or null if invalid/truncated. */
export function readGlbJson(bytes) {
  if (bytes.length < 20) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) return null;
  const totalLength = view.getUint32(8, true);
  if (totalLength > bytes.length) return null;
  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== JSON_CHUNK || 20 + chunkLength > bytes.length) return null;
  try {
    const text = Buffer.from(bytes.buffer, bytes.byteOffset + 20, chunkLength).toString("utf8");
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Reads the parsed JSON of a text .gltf file, or null. */
export function readGltfJson(bytes) {
  if (bytes.length < 2 || bytes.length > 64 * 1024 * 1024) return null;
  // Skip UTF-8 BOM and leading ASCII whitespace
  let start = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  while (start < bytes.length && (bytes[start] === 0x20 || bytes[start] === 0x09 || bytes[start] === 0x0a || bytes[start] === 0x0d)) start++;
  if (bytes[start] !== 0x7b) return null; // '{'
  try {
    const parsed = JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset + start, bytes.length - start).toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Reads the root glTF JSON object from either a .glb or .gltf buffer, or null. */
export function readRootJson(bytes) {
  if (bytes.length >= 20) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) === GLB_MAGIC) return readGlbJson(bytes);
  }
  return readGltfJson(bytes);
}

/**
 * Reads the slimmesh marker stamped in `asset.extras.slimmesh`, or null if absent.
 * Fast: only inspects the JSON header/chunk without decoding buffers or textures.
 */
export function readMarker(bytes) {
  const json = readRootJson(bytes);
  const mark = json?.asset?.extras?.slimmesh;
  if (!mark || typeof mark !== "object") return null;
  if (typeof mark.preset !== "string") return null;
  return {
    preset: mark.preset,
    maxTextureSize: mark.maxTextureSize ?? null,
    textureQuality: mark.textureQuality ?? 85,
    v: mark.v ?? 1,
  };
}

/** Whether a file's marker matches the requested optimization configuration. */
export function matchesMarker(marker, { preset, maxTextureSize = null, textureQuality = 85 } = {}) {
  if (!marker) return false;
  return (
    marker.v === MARKER_VERSION &&
    marker.preset === preset &&
    (marker.maxTextureSize ?? null) === (maxTextureSize ?? null) &&
    marker.textureQuality === textureQuality
  );
}

/**
 * Stamps `asset.extras.slimmesh` on a glTF-Transform Document so future lint runs recognize
 * files already optimized at this configuration.
 */
export function stampDocument(document, { preset, maxTextureSize = null, textureQuality = 85 }) {
  const asset = document.getRoot().getAsset();
  asset.extras = {
    ...(asset.extras && typeof asset.extras === "object" ? asset.extras : {}),
    slimmesh: {
      preset,
      maxTextureSize: maxTextureSize ?? null,
      textureQuality,
      v: MARKER_VERSION,
    },
  };
}

/**
 * Local external files referenced by a `.gltf` JSON file (`buffers[].uri`, `images[].uri`).
 * Returns `{ files: string[], missing: string[], remote: string[] }`.
 */
export function externalResources(file, bytes) {
  const json = readGltfJson(bytes);
  if (!json) return { files: [], missing: [], remote: [] };
  const dir = dirname(file);
  const seen = new Set();
  const files = [];
  const missing = [];
  const remote = [];
  const uris = [
    ...(Array.isArray(json.buffers) ? json.buffers.map((b) => b?.uri) : []),
    ...(Array.isArray(json.images) ? json.images.map((i) => i?.uri) : []),
  ];
  for (const uri of uris) {
    if (typeof uri !== "string" || !uri) continue;
    if (uri.startsWith("data:")) continue;
    if (REMOTE_OR_DATA.test(uri)) {
      remote.push(uri);
      continue;
    }
    let decoded = uri;
    try {
      decoded = decodeURIComponent(uri);
    } catch {
      // Keep raw URI if malformed percent-encoding
    }
    const target = resolve(dir, decoded);
    if (seen.has(target)) continue;
    seen.add(target);
    if (existsSync(target)) files.push(target);
    else missing.push(uri);
  }
  return { files, missing, remote };
}

/** Total on-disk payload size for a model (self + unique local external buffers/images for .gltf). */
export function totalPayloadBytes(file, bytes) {
  if (kind(bytes) !== "gltf") return bytes.length;
  const { files } = externalResources(file, bytes);
  let total = bytes.length;
  for (const dep of files) {
    try {
      total += statSync(dep).size;
    } catch {
      // Missing external dependency is surfaced by unsupported()/refuse()
    }
  }
  return total;
}

/**
 * Returns a human-readable reason why `bytes` at `file` cannot be measured/optimized, or null if valid.
 */
export function unsupported(file, bytes) {
  if (pointer(bytes)) return LFS;
  if (bytes.length === 0) return "file is empty";
  if (bytes.length > MAX_BYTES) return `file exceeds ${Math.round(MAX_BYTES / (1024 * 1024))} MiB limit`;

  if (bytes.length >= 12) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) === GLB_MAGIC) {
      const version = view.getUint32(4, true);
      if (version !== 2) return `glTF ${version}.0 is unsupported; convert to glTF 2.0`;
      const declaredLength = view.getUint32(8, true);
      if (declaredLength > bytes.length) return "truncated GLB file";
      if (!readGlbJson(bytes)) return "corrupted GLB JSON header";
      return null;
    }
  }

  const json = readGltfJson(bytes);
  if (json) {
    const ver = json.asset?.version;
    if (typeof ver !== "string") return "missing glTF asset.version";
    if (!ver.startsWith("2.")) return `glTF ${ver} is unsupported; convert to glTF 2.0`;
    if (file) {
      const { missing, remote } = externalResources(file, bytes);
      if (remote.length) return `references remote URI (${remote[0]})`;
      if (missing.length) return `missing external resource (${missing[0]})`;
    }
    return null;
  }

  return "not a valid glTF 2.0 (.glb or .gltf) file";
}

/** Throws if `bytes` at `file` is unsupported. */
export function refuse(file, bytes) {
  const reason = unsupported(file, bytes);
  if (reason) throw new Error(reason);
}
