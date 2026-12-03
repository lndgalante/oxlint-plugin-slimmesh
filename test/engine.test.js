import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import draco3d from "draco3dgltf";
import { MeshoptDecoder } from "meshoptimizer";
import { inspectModel, optimize } from "../src/engine.js";
import { externalResources, kind, matchesMarker, readMarker, totalPayloadBytes, unsupported } from "../src/models.js";
import { makeExternalGltf, makeHeavyGlb, makeTinyGlb } from "./helpers.js";

describe("3D engine, presets, and model utilities", () => {
  let work;
  let heavy;
  let tiny;
  let extGltf;

  before(async () => {
    work = mkdtempSync(join(tmpdir(), "slimmesh-engine-"));
    heavy = join(work, "hero.glb");
    tiny = join(work, "tiny.glb");
    await makeHeavyGlb(heavy, { segments: 28, textureSize: 256, includeNormal: true, includeOrm: true, duplicate: true });
    await makeTinyGlb(tiny);
    extGltf = await makeExternalGltf(join(work, "ext"), "crate");
  });

  after(() => {
    rmSync(work, { recursive: true, force: true });
  });

  it("inspects geometry, textures, VRAM, and slots accurately", async () => {
    const info = await inspectModel(heavy);
    assert.equal(info.format, "glb");
    assert.ok(info.triangles > 1000, "counts triangles");
    assert.equal(info.textureCount, 4); // albedo, normal, orm, unused_tex
    assert.ok(info.estimatedVramBytes > 0);
    const normalTex = info.textures.find((t) => t.slots.includes("normalTexture"));
    const ormTex = info.textures.find((t) => t.slots.includes("metallicRoughnessTexture"));
    const albedoTex = info.textures.find((t) => t.slots.includes("baseColorTexture"));
    assert.equal(normalTex?.isDataMap, true);
    assert.equal(ormTex?.isDataMap, true);
    assert.equal(albedoTex?.isDataMap, false);
  });

  it("safe preset shrinks significantly with zero extra runtime decoders and preserves named anchor nodes", async () => {
    const res = await optimize(heavy, { preset: "safe" });
    assert.equal(res.outcome, "optimized");
    assert.ok(res.output.length < res.before.bytes * 0.5, `expected >50% saving, got ${res.before.bytes} -> ${res.output.length}`);
    assert.deepEqual(res.requiredDecoders, []);
    assert.deepEqual(res.addedDecoders, []);
    assert.ok(res.after.extensions.includes("KHR_mesh_quantization"));
    assert.ok(res.after.extensions.includes("EXT_texture_webp"));
    // unused_tex was pruned
    assert.equal(res.after.textureCount, 3);

    // Marker stamped in asset.extras.slimmesh
    const marker = readMarker(res.output);
    assert.equal(matchesMarker(marker, { preset: "safe", maxTextureSize: null, textureQuality: 85 }), true);
    assert.equal(matchesMarker(marker, { preset: "meshopt", maxTextureSize: null, textureQuality: 85 }), false);

    // Named empty leaf node "SpawnAnchor" is preserved by prune({ keepLeaves: true })
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
    const parsed = await io.readBinary(res.output);
    assert.ok(parsed.getRoot().listNodes().some((n) => n.getName() === "SpawnAnchor"));
  });

  it("meshopt preset applies EXT_meshopt_compression and reports MeshoptDecoder requirement", async () => {
    const res = await optimize(heavy, { preset: "meshopt" });
    assert.equal(res.outcome, "optimized");
    assert.ok(res.after.extensions.includes("EXT_meshopt_compression"));
    assert.ok(res.addedDecoders.includes("MeshoptDecoder"));
    assert.ok(res.after.gzipBytes < res.before.gzipBytes * 0.4);

    // Verify output decodes cleanly with MeshoptDecoder
    await MeshoptDecoder.ready;
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
    const parsed = await io.readBinary(res.output);
    assert.ok(parsed.getRoot().listMeshes().length > 0);
  });

  it("draco preset applies KHR_draco_mesh_compression and reports DRACOLoader requirement", async () => {
    const res = await optimize(heavy, { preset: "draco" });
    assert.equal(res.outcome, "optimized");
    assert.ok(res.after.extensions.includes("KHR_draco_mesh_compression"));
    assert.ok(res.addedDecoders.includes("DRACOLoader"));

    // Verify re-reading an already-Draco model works cleanly
    const dracoPath = join(work, "already-draco.glb");
    writeFileSync(dracoPath, res.output);
    const reRead = await inspectModel(dracoPath);
    assert.ok(reRead.triangles > 1000);
    const decoder = await draco3d.createDecoderModule();
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "draco3d.decoder": decoder });
    const parsed = await io.readBinary(res.output);
    assert.ok(parsed.getRoot().listMeshes().length > 0);
  });

  it("lossless preset shrinks without adding lossy geometry or WebP extensions", async () => {
    const res = await optimize(heavy, { preset: "lossless" });
    assert.equal(res.outcome, "lossless");
    assert.ok(res.output.length < res.before.bytes);
    assert.deepEqual(res.after.extensions, []);
    assert.deepEqual(res.addedDecoders, []);
  });

  it("maxTextureSize resizes oversized textures and cuts estimated GPU VRAM", async () => {
    const res = await optimize(heavy, { preset: "safe", maxTextureSize: 128 });
    assert.equal(res.outcome, "optimized");
    assert.ok(res.after.estimatedVramBytes < res.before.estimatedVramBytes);
    for (const tex of res.after.textures) {
      assert.ok(tex.width <= 128 && tex.height <= 128, `expected <=128px, got ${tex.width}x${tex.height}`);
    }
  });

  it("handles external .gltf + .bin + .png payload accounting and packs to .glb", async () => {
    const gltfBytes = readFileSync(extGltf);
    assert.equal(kind(gltfBytes), "gltf");
    const ext = externalResources(extGltf, gltfBytes);
    assert.equal(ext.missing.length, 0);
    assert.equal(ext.files.length, 2); // .bin + .png
    const total = totalPayloadBytes(extGltf, gltfBytes);
    assert.ok(total > gltfBytes.length * 10);

    const res = await optimize(extGltf, { preset: "safe" });
    assert.equal(res.outcome, "optimized");
    assert.equal(res.before.format, "gltf");
    assert.equal(res.before.bytes, total);
    assert.ok(res.output.length < total * 0.5);
  });

  it("does not flag tiny models as smaller when overhead exceeds savings", async () => {
    const res = await optimize(tiny, { preset: "safe" });
    assert.ok(res.outcome === "original" || res.before.bytes - res.after.bytes < 4096);
  });

  it("refuses Git LFS pointers and glTF 1.0 files with clear messages", () => {
    const lfs = Buffer.from("version https://git-lfs.github.com/spec/v1\noid sha256:0000\nsize 12345\n");
    assert.match(unsupported("hero.glb", lfs), /Git LFS pointer/);

    const v1 = Buffer.from(JSON.stringify({ asset: { version: "1.0" } }));
    assert.match(unsupported("old.gltf", v1), /glTF 1\.0 is unsupported/);

    const garbage = Buffer.from("hello world");
    assert.match(unsupported("bad.glb", garbage), /not a valid glTF 2\.0/);
  });
});
