// Programmatic glTF / GLB fixture builders for tests (zero large committed test binaries).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Document, Logger, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import sharp from "sharp";

const SILENT = new Logger(Logger.Verbosity.SILENT);

/** Builds a rich procedural RGBA buffer with smooth gradients + fine detail (compresses realistically). */
async function proceduralPng(width, height, kind = "color") {
  const raw = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (kind === "normal") {
        // Tangent-space normal map centered around (128, 128, 255)
        const nx = Math.round(128 + 30 * Math.sin(x * 0.15) * Math.cos(y * 0.15));
        const ny = Math.round(128 + 30 * Math.cos(x * 0.15) * Math.sin(y * 0.15));
        raw[i] = nx;
        raw[i + 1] = ny;
        raw[i + 2] = 245;
        raw[i + 3] = 255;
      } else if (kind === "orm") {
        // Occlusion (R), Roughness (G), Metallic (B)
        raw[i] = 220;
        raw[i + 1] = Math.round(100 + 80 * Math.sin((x + y) * 0.05));
        raw[i + 2] = x > width / 2 ? 240 : 15;
        raw[i + 3] = 255;
      } else {
        // Photo-like colorful albedo texture with subtle texture variation
        const wave = Math.sin(x * 0.07) * Math.cos(y * 0.09);
        const grain = ((x * 73856093) ^ (y * 19349663)) & 15;
        raw[i] = Math.min(255, Math.max(0, Math.round(60 + (180 * x) / width + 20 * wave + grain)));
        raw[i + 1] = Math.min(255, Math.max(0, Math.round(40 + (170 * y) / height - 15 * wave + grain)));
        raw[i + 2] = Math.min(255, Math.max(0, Math.round(130 + 60 * Math.sin((x - y) * 0.03) + grain)));
        raw[i + 3] = 255;
      }
    }
  }
  // Deliberately write uncompressed PNG (compressionLevel: 0) to simulate unoptimized DCC exports
  return sharp(raw, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 0 })
    .toBuffer();
}

/** Builds a subdivided UV sphere mesh with Float32 positions, normals, UVs, and Uint32 indices. */
function buildSphereGeometry(segments = 32) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let y = 0; y <= segments; y++) {
    const v = y / segments;
    const phi = v * Math.PI;
    for (let x = 0; x <= segments; x++) {
      const u = x / segments;
      const theta = u * Math.PI * 2;
      const nx = Math.cos(theta) * Math.sin(phi);
      const ny = Math.cos(phi);
      const nz = Math.sin(theta) * Math.sin(phi);
      positions.push(nx, ny, nz);
      normals.push(nx, ny, nz);
      uvs.push(u, v);
    }
  }

  for (let y = 0; y < segments; y++) {
    for (let x = 0; x < segments; x++) {
      const a = y * (segments + 1) + x;
      const b = a + segments + 1;
      indices.push(a, b, a + 1);
      indices.push(b, b + 1, a + 1);
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
  };
}

/**
 * Generates an unoptimized textured `.glb` fixture (Float32 geometry + uncompressed PNG textures +
 * optional normal/ORM data maps + duplicate accessors).
 */
export async function makeHeavyGlb(
  outputPath,
  { segments = 32, textureSize = 256, includeNormal = true, includeOrm = true, duplicate = true } = {},
) {
  mkdirSync(dirname(outputPath), { recursive: true });
  const doc = new Document().setLogger(SILENT);
  const buffer = doc.createBuffer();
  const geom = buildSphereGeometry(segments);

  const posAcc = doc.createAccessor("pos").setType("VEC3").setArray(geom.positions).setBuffer(buffer);
  const normAcc = doc.createAccessor("norm").setType("VEC3").setArray(geom.normals).setBuffer(buffer);
  const uvAcc = doc.createAccessor("uv").setType("VEC2").setArray(geom.uvs).setBuffer(buffer);
  const idxAcc = doc.createAccessor("idx").setType("SCALAR").setArray(geom.indices).setBuffer(buffer);

  const colorPng = await proceduralPng(textureSize, textureSize, "color");
  const colorTex = doc.createTexture("albedo").setImage(new Uint8Array(colorPng)).setMimeType("image/png");
  const mat = doc.createMaterial("robotMat").setBaseColorTexture(colorTex);

  if (includeNormal) {
    const normPng = await proceduralPng(Math.max(64, Math.floor(textureSize / 2)), Math.max(64, Math.floor(textureSize / 2)), "normal");
    const normTex = doc.createTexture("normal").setImage(new Uint8Array(normPng)).setMimeType("image/png");
    mat.setNormalTexture(normTex);
  }
  if (includeOrm) {
    const ormPng = await proceduralPng(Math.max(64, Math.floor(textureSize / 2)), Math.max(64, Math.floor(textureSize / 2)), "orm");
    const ormTex = doc.createTexture("orm").setImage(new Uint8Array(ormPng)).setMimeType("image/png");
    mat.setMetallicRoughnessTexture(ormTex);
  }

  const prim = doc
    .createPrimitive()
    .setIndices(idxAcc)
    .setAttribute("POSITION", posAcc)
    .setAttribute("NORMAL", normAcc)
    .setAttribute("TEXCOORD_0", uvAcc)
    .setMaterial(mat);
  const mesh = doc.createMesh("sphere").addPrimitive(prim);
  const rootNode = doc.createNode("HeroRoot").setMesh(mesh);
  const anchorNode = doc.createNode("SpawnAnchor").setTranslation([0, 2, 0]);
  rootNode.addChild(anchorNode);
  const scene = doc.createScene("Main").addChild(rootNode);

  // Add duplicate geometry & unused texture to exercise dedup() and prune()
  if (duplicate) {
    const dupPos = doc.createAccessor("pos_dup").setType("VEC3").setArray(new Float32Array(geom.positions)).setBuffer(buffer);
    const dupPrim = doc.createPrimitive().setIndices(idxAcc).setAttribute("POSITION", dupPos).setMaterial(mat);
    const dupMesh = doc.createMesh("sphere_dup").addPrimitive(dupPrim);
    scene.addChild(doc.createNode("Second").setMesh(dupMesh).setTranslation([3, 0, 0]));
    doc.createTexture("unused_tex").setImage(new Uint8Array(colorPng)).setMimeType("image/png");
  }

  const io = new NodeIO().setLogger(SILENT).registerExtensions(ALL_EXTENSIONS);
  const glb = await io.writeBinary(doc);
  writeFileSync(outputPath, glb);
  return glb.byteLength;
}

/** Generates a tiny single-triangle `.glb` that cannot clear default saving thresholds. */
export async function makeTinyGlb(outputPath) {
  mkdirSync(dirname(outputPath), { recursive: true });
  const doc = new Document().setLogger(SILENT);
  const buffer = doc.createBuffer();
  const pos = doc.createAccessor().setType("VEC3").setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer);
  const prim = doc.createPrimitive().setAttribute("POSITION", pos);
  const node = doc.createNode("tri").setMesh(doc.createMesh("tri").addPrimitive(prim));
  doc.createScene("s").addChild(node);
  const io = new NodeIO().setLogger(SILENT).registerExtensions(ALL_EXTENSIONS);
  const glb = await io.writeBinary(doc);
  writeFileSync(outputPath, glb);
  return glb.byteLength;
}

/** Generates a `.gltf` JSON + external `.bin` + external `.png` texture in `dir`. */
export async function makeExternalGltf(dir, name = "scene") {
  mkdirSync(dir, { recursive: true });
  const doc = new Document().setLogger(SILENT);
  const buffer = doc.createBuffer(`${name}.bin`);
  const geom = buildSphereGeometry(24);
  const pos = doc.createAccessor().setType("VEC3").setArray(geom.positions).setBuffer(buffer);
  const uv = doc.createAccessor().setType("VEC2").setArray(geom.uvs).setBuffer(buffer);
  const idx = doc.createAccessor().setType("SCALAR").setArray(geom.indices).setBuffer(buffer);
  const png = await proceduralPng(192, 192, "color");
  const tex = doc.createTexture("albedo").setURI(`${name}_albedo.png`).setImage(new Uint8Array(png)).setMimeType("image/png");
  const mat = doc.createMaterial("mat").setBaseColorTexture(tex);
  const prim = doc.createPrimitive().setIndices(idx).setAttribute("POSITION", pos).setAttribute("TEXCOORD_0", uv).setMaterial(mat);
  doc.createScene("Main").addChild(doc.createNode("Root").setMesh(doc.createMesh("Mesh").addPrimitive(prim)));

  const io = new NodeIO().setLogger(SILENT).registerExtensions(ALL_EXTENSIONS);
  const gltfPath = join(dir, `${name}.gltf`);
  await io.write(gltfPath, doc);
  return gltfPath;
}
