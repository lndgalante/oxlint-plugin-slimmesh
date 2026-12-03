import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { readFlagged } from "../src/flagged.js";
import { shrink } from "../src/shrink.js";
import { makeHeavyGlb, makeTinyGlb } from "./helpers.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OXLINT = join(ROOT, "node_modules", "oxlint", "bin", "oxlint");
const ESLINT = join(ROOT, "node_modules", "eslint", "bin", "eslint.js");
const PLUGIN = join(ROOT, "src", "index.js");

describe("oxlint and ESLint rule integration", () => {
  let app;

  before(async () => {
    app = mkdtempSync(join(tmpdir(), "slimmesh-rule-"));
    mkdirSync(join(app, "public", "models"), { recursive: true });
    mkdirSync(join(app, "src", "assets"), { recursive: true });
    writeFileSync(
      join(app, "package.json"),
      JSON.stringify({ name: "demo-3d", type: "module", dependencies: { three: "^0.174.0", "@react-three/drei": "^10.0.0" } }),
    );
    writeFileSync(
      join(app, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
    );
    await makeHeavyGlb(join(app, "public", "models", "robot.glb"), { segments: 24, textureSize: 192 });
    await makeHeavyGlb(join(app, "src", "assets", "crate.glb"), { segments: 20, textureSize: 192 });
    await makeTinyGlb(join(app, "public", "models", "tiny.glb"));

    writeFileSync(
      join(app, "src", "Scene.jsx"),
      [
        'import crateUrl from "@/assets/crate.glb";',
        'export function Scene() {',
        '  const robot = useGLTF("/models/robot.glb");',
        '  const tiny = useGLTF("/models/tiny.glb");',
        '  // oxlint-disable-next-line slimmesh/compressible-model',
        '  const ignored = "/models/robot.glb";',
        '  return <model-viewer src={crateUrl} data-a={robot} data-b={tiny} data-c={ignored} />;',
        '}',
      ].join("\n") + "\n",
    );

    writeFileSync(
      join(app, ".oxlintrc.json"),
      JSON.stringify({
        categories: { correctness: "off" },
        jsPlugins: [PLUGIN],
        rules: { "slimmesh/compressible-model": "warn" },
      }),
    );

    writeFileSync(
      join(app, "eslint.config.js"),
      `import slimmesh from ${JSON.stringify(PLUGIN)};\nexport default [\n  { files: ["**/*.{js,jsx}"], languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } } },\n  slimmesh.configs.recommended,\n];\n`,
    );
  });

  after(() => {
    rmSync(app, { recursive: true, force: true });
  });

  it("warns in oxlint on exact lines for /public and tsconfig alias references, skips tiny models, and writes flagged.json", () => {
    const res = spawnSync(process.execPath, [OXLINT, "--format", "json", "src"], { cwd: app, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    const json = JSON.parse(res.stdout);
    const diags = json.diagnostics.filter((d) => d.code.includes("compressible-model"));
    assert.equal(diags.length, 2, `expected 2 diagnostics (crate + robot), got ${diags.length}: ${JSON.stringify(diags)}`);
    assert.ok(diags.some((d) => d.message.includes("crate.glb")));
    assert.ok(diags.some((d) => d.message.includes("robot.glb")));
    assert.ok(!diags.some((d) => d.message.includes("tiny.glb")));

    // Cache and flagged.json written
    assert.ok(existsSync(join(app, "node_modules", ".cache", "slimmesh", ".gitignore")));
    const flagged = readFlagged(app);
    assert.equal(flagged?.length, 2);
  });

  it("warns in ESLint using the exact same shared cache", () => {
    const res = spawnSync(process.execPath, [ESLINT, "--format", "json", "src/Scene.jsx"], { cwd: app, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    const results = JSON.parse(res.stdout);
    const msgs = results[0].messages.filter((m) => m.ruleId === "slimmesh/compressible-model");
    assert.equal(msgs.length, 2);
    assert.equal(msgs[0].line, 1);
    assert.equal(msgs[1].line, 3);
  });

  it("stops flagging a model after slimmesh optimizes it in place", async () => {
    const robot = join(app, "public", "models", "robot.glb");
    const out = await shrink(robot, robot, { preset: "safe" });
    assert.ok(out.written < out.original);

    const res = spawnSync(process.execPath, [OXLINT, "--format", "json", "src"], { cwd: app, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    const diags = JSON.parse(res.stdout).diagnostics.filter((d) => d.code.includes("compressible-model"));
    assert.equal(diags.length, 1);
    assert.ok(diags[0].message.includes("crate.glb"));
  });
});
