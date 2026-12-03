import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { measureModels } from "../src/check.js";
import { startReviewServer } from "../src/review-server.js";
import { makeExternalGltf, makeHeavyGlb, makeTinyGlb } from "./helpers.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BIN = join(ROOT, "bin", "slimmesh.js");

function cli(args, cwd) {
  return spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", timeout: 60_000 });
}

describe("CLI commands, backups, review server, and init", () => {
  let work;
  let glbPath;

  before(async () => {
    work = mkdtempSync(join(tmpdir(), "slimmesh-cli-"));
    mkdirSync(join(work, "public"), { recursive: true });
    writeFileSync(join(work, "package.json"), JSON.stringify({ name: "cli-test", type: "module", dependencies: { "@react-three/drei": "^10.0.0" } }));
    glbPath = join(work, "public", "hero.glb");
    await makeHeavyGlb(glbPath, { segments: 24, textureSize: 192 });
    await makeTinyGlb(join(work, "public", "tiny.glb"));
    await makeExternalGltf(join(work, "public", "scene"), "crate");
  });

  after(() => {
    rmSync(work, { recursive: true, force: true });
  });

  it("--check --json reports schema 1 findings and exits 1 without modifying files", () => {
    const beforeBytes = readFileSync(glbPath);
    const res = cli(["--check", "--json", "public"], work);
    assert.equal(res.status, 1, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.schema, 1);
    assert.equal(data.preset, "safe");
    assert.equal(data.summary.flagged, 2); // hero.glb + crate.gltf
    assert.ok(data.summary.savedBytes > 20_000);
    assert.deepEqual(readFileSync(glbPath), beforeBytes, "must not modify models");
  });

  it("--check --github prints workflow warning annotations", () => {
    const res = cli(["--check", "--github", "public/hero.glb"], work);
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stdout, /^::warning file=public\/hero\.glb::/m);
  });

  it("--inspect --json prints geometry, texture, and VRAM metadata", () => {
    const res = cli(["--inspect", "--json", "public/hero.glb"], work);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.schema, 1);
    assert.ok(data.triangles > 500);
    assert.ok(data.estimatedVramBytes > 0);
    assert.ok(Array.isArray(data.textures));
  });

  it("--review writes static HTML review page and preview .glb", () => {
    const res = cli(["--review", "public/hero.glb"], work);
    assert.equal(res.status, 0, res.stderr);
    const htmlPath = join(work, "node_modules", ".cache", "slimmesh", "review", "index.html");
    assert.ok(existsSync(htmlPath));
    const html = readFileSync(htmlPath, "utf8");
    assert.ok(html.includes("public/hero.glb"));
    assert.ok(html.includes("OrbitControls"));
  });

  it("refuses overwriting .gltf in place and packs cleanly with -o out.glb", () => {
    const bad = cli(["public/scene/crate.gltf"], work);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /cannot overwrite \.gltf in place/);

    const good = cli(["public/scene/crate.gltf", "-o", "public/scene/crate.glb"], work);
    assert.equal(good.status, 0, good.stderr);
    assert.ok(existsSync(join(work, "public", "scene", "crate.glb")));
    assert.ok(statSync(join(work, "public", "scene", "crate.glb")).size < 40_000);
  });

  it("review server enforces session token, switches presets live, and optimizes with backup", async () => {
    const copyPath = join(work, "public", "server-test.glb");
    writeFileSync(copyPath, readFileSync(glbPath));
    const beforeSize = statSync(copyPath).size;

    const { flagged } = await measureModels([copyPath], {
      cwd: work,
      options: { preset: "safe" },
      thresholds: { minSavedBytes: 4096, minSavedPercent: 10 },
      savePreview: true,
    });
    const srv = await startReviewServer({
      models: flagged,
      options: { preset: "safe" },
      thresholds: { minSavedBytes: 4096, minSavedPercent: 10 },
      cwd: work,
    });
    try {
      const page = await fetch(srv.url);
      assert.equal(page.status, 200);
      assert.ok((await page.text()).includes("slimmesh"));

      // Rejects unauthenticated POST
      const unauth = await fetch(`${srv.url}api/optimize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [0] }),
      });
      assert.equal(unauth.status, 403);

      // Live preset switch to meshopt
      const switched = await fetch(`${srv.url}api/preset`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Slimmesh-Token": srv.token },
        body: JSON.stringify({ preset: "meshopt" }),
      });
      assert.equal(switched.status, 200);
      const switchedJson = await switched.json();
      assert.equal(switchedJson.preset, "meshopt");
      assert.ok(switchedJson.models[0].addedDecoders.includes("MeshoptDecoder"));

      // 1-click optimize
      const opt = await fetch(`${srv.url}api/optimize`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Slimmesh-Token": srv.token },
        body: JSON.stringify({ ids: [0] }),
      });
      assert.equal(opt.status, 200);
      const optJson = await opt.json();
      assert.equal(optJson.results[0].ok, true);
      assert.ok(optJson.results[0].kept, "backs up uncommitted original");
      assert.ok(statSync(copyPath).size < beforeSize);
    } finally {
      await srv.close();
    }
  });

  it("backs up uncommitted original before in-place shrink and then reports clean on re-check", () => {
    const beforeBytes = readFileSync(glbPath);
    const shrinkRes = cli(["public/hero.glb"], work);
    assert.equal(shrinkRes.status, 0, shrinkRes.stderr);
    assert.match(shrinkRes.stdout, /original kept at/);
    const afterBytes = readFileSync(glbPath);
    assert.ok(afterBytes.length < beforeBytes.length * 0.5);

    const recheck = cli(["--check", "public/hero.glb"], work);
    assert.equal(recheck.status, 0, recheck.stderr);
  });

  it("--init --write creates .oxlintrc.json recommending meshopt when @react-three/drei is detected", () => {
    const res = cli(["--init", "--write"], work);
    assert.equal(res.status, 0, res.stderr);
    const cfg = JSON.parse(readFileSync(join(work, ".oxlintrc.json"), "utf8"));
    assert.ok(cfg.jsPlugins.includes("oxlint-plugin-slimmesh"));
    assert.deepEqual(cfg.rules["slimmesh/compressible-model"], ["warn", { preset: "meshopt" }]);
  });
});
