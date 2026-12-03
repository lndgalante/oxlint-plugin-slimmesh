// 3D inspection and optimization engine powered by glTF-Transform, meshoptimizer, draco3dgltf, and sharp.
// Keeps PBR non-color data maps (normal, metallicRoughness, occlusion) lossless so lighting and
// shading never degrade, while converting sRGB color maps to WebP (EXT_texture_webp) when smaller.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { Logger, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS, EXTTextureWebP } from "@gltf-transform/extensions";
import {
  dedup,
  draco,
  getGLPrimitiveCount,
  listTextureSlots,
  meshopt,
  prune,
  quantize,
  resample,
  sparse,
  weld,
} from "@gltf-transform/functions";
import draco3d from "draco3dgltf";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import sharp from "sharp";
import { externalResources, kind, refuse, stampDocument, totalPayloadBytes } from "./models.js";
import { engineOptions } from "./options.js";

// Bump whenever the optimization output changes so cached measurements regenerate automatically.
export const ENGINE = "gltf-transform-4.5.1-v1";

// PBR texture slots that encode linear vector/scalar data rather than sRGB color imagery.
// Lossy chroma-subsampled compression causes shading seams, inverted normals, or channel bleed.
export const DATA_SLOTS = new Set([
  "normalTexture",
  "metallicRoughnessTexture",
  "occlusionTexture",
  "clearcoatNormalTexture",
  "clearcoatRoughnessTexture",
  "thicknessTexture",
  "transmissionTexture",
  "specularTexture",
  "anisotropyTexture",
  "iridescenceTexture",
  "iridescenceThicknessTexture",
  "sheenRoughnessTexture",
]);

// glTF extensions that require explicit runtime decoder registration in Three.js / Babylon.js.
export const EXTENSION_DECODERS = {
  EXT_meshopt_compression: "MeshoptDecoder",
  KHR_draco_mesh_compression: "DRACOLoader",
  KHR_texture_basisu: "KTX2Loader",
};

const SILENT_LOGGER = new Logger(Logger.Verbosity.SILENT);

let ioPromise = null;

async function getIO() {
  if (!ioPromise) {
    ioPromise = (async () => {
      await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
      const [decoder, encoder] = await Promise.all([
        draco3d.createDecoderModule(),
        draco3d.createEncoderModule(),
      ]);
      return new NodeIO()
        .setLogger(SILENT_LOGGER)
        .registerExtensions(ALL_EXTENSIONS)
        .registerDependencies({
          "meshopt.decoder": MeshoptDecoder,
          "meshopt.encoder": MeshoptEncoder,
          "draco3d.decoder": decoder,
          "draco3d.encoder": encoder,
        });
    })();
  }
  return ioPromise;
}

/**
 * Inspects a `.glb` or `.gltf` file on disk and returns detailed geometry, texture, VRAM,
 * and extension statistics.
 */
export async function inspectModel(file) {
  const bytes = readFileSync(file);
  refuse(file, bytes);
  const io = await getIO();
  const format = kind(bytes);
  const document = format === "glb" ? await io.readBinary(bytes) : await io.read(file);
  document.setLogger(SILENT_LOGGER);
  const payloadBytes = totalPayloadBytes(file, bytes);
  const gzipBytes = totalGzipBytes(file, bytes, format);
  return summarizeDocument(document, payloadBytes, gzipBytes, format);
}

/**
 * Optimizes a `.glb` or `.gltf` file in memory and returns the resulting `.glb` bytes plus
 * before/after inspection metrics. Never modifies any file on disk.
 */
export async function optimize(file, rawOptions = {}) {
  const options = engineOptions(rawOptions);
  const bytes = readFileSync(file);
  refuse(file, bytes);
  const format = kind(bytes);
  const io = await getIO();

  const document = format === "glb" ? await io.readBinary(bytes) : await io.read(file);
  document.setLogger(SILENT_LOGGER);

  const payloadBytes = totalPayloadBytes(file, bytes);
  const beforeGzip = totalGzipBytes(file, bytes, format);
  const before = summarizeDocument(document, payloadBytes, beforeGzip, format);

  await runPipeline(document, options);
  stampDocument(document, options);

  const output = Buffer.from(await io.writeBinary(document));
  const afterGzip = gzipSync(output, { level: 6 }).length;
  const after = summarizeDocument(document, output.length, afterGzip, "glb");

  const beforeExts = new Set(before.extensions);
  const addedExtensions = after.extensions.filter((ext) => !beforeExts.has(ext));
  const requiredDecoders = requiredDecodersFor(after.extensions);
  const addedDecoders = requiredDecodersFor(addedExtensions);

  const smaller = output.length < payloadBytes;
  const outcome = smaller ? (options.preset === "lossless" ? "lossless" : "optimized") : "original";

  return {
    outcome,
    output: smaller ? output : null,
    before,
    after,
    preset: options.preset,
    addedExtensions,
    requiredDecoders,
    addedDecoders,
  };
}

async function runPipeline(document, { preset, maxTextureSize, textureQuality }) {
  const hasGeometry = document.getRoot().listMeshes().length > 0;
  const transforms = [
    dedup(),
    prune({ keepLeaves: true, keepExtras: true, keepAttributes: false, keepIndices: false }),
  ];

  if (preset !== "lossless") {
    transforms.push(resample());
  }
  transforms.push(sparse());

  if (hasGeometry) {
    if (preset === "safe") {
      transforms.push(quantize());
    } else if (preset === "meshopt") {
      transforms.push(weld(), meshopt({ encoder: MeshoptEncoder, level: "medium" }));
    } else if (preset === "draco") {
      transforms.push(weld(), draco({ method: "edgebreaker" }));
    }
  }

  await document.transform(...transforms);
  await optimizeTextures(document, { preset, maxTextureSize, textureQuality });

  // Clean up any buffers or extensions left unused after texture replacement
  await document.transform(prune({ keepLeaves: true, keepExtras: true }));
}

/**
 * Slot-aware texture optimization:
 * - Color maps (baseColor, emissive, etc.): WebP (lossy) in safe/meshopt/draco; lossless PNG in lossless.
 * - Data maps (normal, metallicRoughness, occlusion, etc.): lossless WebP or max-effort PNG only.
 * - KTX2 / already-WebP / AVIF textures are left untouched unless maxTextureSize shrinks them.
 * Replaces a texture only when the encoded bytes are strictly smaller (or resized).
 */
async function optimizeTextures(document, { preset, maxTextureSize, textureQuality }) {
  const textures = document.getRoot().listTextures();
  if (textures.length === 0) return;

  let usedWebP = false;

  for (const texture of textures) {
    const raw = texture.getImage();
    if (!raw || raw.byteLength === 0) continue;
    const mime = texture.getMimeType();
    if (mime === "image/ktx2") continue;

    const slots = listTextureSlots(texture);
    const isDataMap = slots.some((slot) => DATA_SLOTS.has(slot));

    let meta;
    try {
      meta = await sharp(raw).metadata();
    } catch {
      continue;
    }
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    const needsResize = Boolean(maxTextureSize && (width > maxTextureSize || height > maxTextureSize));

    // Skip already-modern formats unless we're resizing them down
    if ((mime === "image/webp" || mime === "image/avif") && !needsResize) {
      if (mime === "image/webp") usedWebP = true;
      continue;
    }

    const base = () => {
      const instance = sharp(raw);
      return needsResize
        ? instance.resize({ width: maxTextureSize, height: maxTextureSize, fit: "inside", withoutEnlargement: true })
        : instance;
    };

    const candidates = [];

    if (preset === "lossless") {
      if (mime === "image/png" || needsResize) {
        try {
          const png = await base().png({ compressionLevel: 9, effort: 8, adaptiveFiltering: true }).toBuffer();
          candidates.push({ bytes: png, mime: "image/png" });
        } catch {
          // Ignore individual encode errors and keep original texture
        }
      }
    } else if (isDataMap) {
      // Never apply lossy chroma-subsampled compression to normal/ORM/occlusion maps.
      // Try both lossless WebP and max-compression PNG and keep whichever is smallest.
      if (mime === "image/png" || mime === "image/webp" || needsResize) {
        try {
          const webpLossless = await base().webp({ lossless: true, effort: 4 }).toBuffer();
          candidates.push({ bytes: webpLossless, mime: "image/webp" });
        } catch {
          // fallback to PNG candidate
        }
        try {
          const png = await base().png({ compressionLevel: 9, effort: 8, adaptiveFiltering: true }).toBuffer();
          candidates.push({ bytes: png, mime: "image/png" });
        } catch {
          // ignore
        }
      }
    } else {
      // sRGB color map: WebP at textureQuality (preserves alpha cleanly)
      try {
        const webp = await base().webp({ quality: textureQuality, effort: 4 }).toBuffer();
        candidates.push({ bytes: webp, mime: "image/webp" });
      } catch {
        // ignore
      }
      if (mime === "image/png") {
        try {
          const png = await base().png({ compressionLevel: 9, effort: 8, palette: false }).toBuffer();
          candidates.push({ bytes: png, mime: "image/png" });
        } catch {
          // ignore
        }
      }
    }

    if (candidates.length === 0) continue;
    candidates.sort((a, b) => a.bytes.length - b.bytes.length);
    const best = candidates[0];

    if (needsResize || best.bytes.length < raw.byteLength) {
      texture.setImage(new Uint8Array(best.bytes));
      texture.setMimeType(best.mime);
      if (best.mime === "image/webp") usedWebP = true;
    }
  }

  if (usedWebP) {
    document.createExtension(EXTTextureWebP).setRequired(true);
  }
}

function summarizeDocument(document, totalBytes, gzipBytes, format) {
  const root = document.getRoot();
  const meshes = root.listMeshes();
  let primitives = 0;
  let triangles = 0;
  for (const mesh of meshes) {
    for (const prim of mesh.listPrimitives()) {
      primitives++;
      triangles += getGLPrimitiveCount(prim);
    }
  }

  let totalGeometryBytes = 0;
  const seenAccessors = new Set();
  for (const mesh of meshes) {
    for (const prim of mesh.listPrimitives()) {
      const indices = prim.getIndices();
      if (indices && !seenAccessors.has(indices)) {
        seenAccessors.add(indices);
        totalGeometryBytes += indices.getByteLength();
      }
      for (const attr of prim.listAttributes()) {
        if (!seenAccessors.has(attr)) {
          seenAccessors.add(attr);
          totalGeometryBytes += attr.getByteLength();
        }
      }
      for (const target of prim.listTargets()) {
        for (const attr of target.listAttributes()) {
          if (!seenAccessors.has(attr)) {
            seenAccessors.add(attr);
            totalGeometryBytes += attr.getByteLength();
          }
        }
      }
    }
  }

  const textures = [];
  let totalTextureBytes = 0;
  let estimatedVramBytes = 0;

  for (const texture of root.listTextures()) {
    const image = texture.getImage();
    const bytes = image ? image.byteLength : 0;
    const size = texture.getSize() ?? [0, 0];
    const [width, height] = size;
    const mimeType = texture.getMimeType() || "unknown";
    const slots = listTextureSlots(texture);
    const isDataMap = slots.some((slot) => DATA_SLOTS.has(slot));
    // GPU VRAM: PNG/JPEG/WebP decompress to RGBA8 (4 B/px * ~1.33 with mipmaps); KTX2 stays compressed (~1 B/px * 1.33)
    const bpp = mimeType === "image/ktx2" ? 1 : 4;
    const vramBytes = width > 0 && height > 0 ? Math.round(width * height * bpp * 1.33) : 0;

    totalTextureBytes += bytes;
    estimatedVramBytes += vramBytes;
    textures.push({
      name: texture.getName() || "(unnamed)",
      mimeType,
      width,
      height,
      bytes,
      vramBytes,
      slots,
      isDataMap,
    });
  }

  const extensions = root.listExtensionsUsed().map((ext) => ext.extensionName).sort();
  const requiredExtensions = root.listExtensionsRequired().map((ext) => ext.extensionName).sort();

  return {
    format,
    bytes: totalBytes,
    gzipBytes,
    triangles,
    meshes: meshes.length,
    primitives,
    nodes: root.listNodes().length,
    materials: root.listMaterials().length,
    animations: root.listAnimations().length,
    textureCount: textures.length,
    textures,
    totalTextureBytes,
    totalGeometryBytes,
    estimatedVramBytes,
    extensions,
    requiredExtensions,
    requiredDecoders: requiredDecodersFor(extensions),
  };
}

/** Lists runtime decoder names needed for the given glTF extension names. */
export function requiredDecodersFor(extensions = []) {
  const decoders = [];
  for (const ext of extensions) {
    if (Object.hasOwn(EXTENSION_DECODERS, ext)) decoders.push(EXTENSION_DECODERS[ext]);
  }
  return decoders;
}

function totalGzipBytes(file, bytes, format) {
  let gzip = gzipSync(bytes, { level: 6 }).length;
  if (format === "gltf") {
    const { files } = externalResources(file, bytes);
    for (const dep of files) {
      try {
        gzip += gzipSync(readFileSync(dep), { level: 6 }).length;
      } catch {
        // ignore
      }
    }
  }
  return gzip;
}
