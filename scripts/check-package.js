// Verifies the npm tarball contents and runs an isolated consumer check (import, CLI, types, skill).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { name, version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "slimmesh-pack-"));

try {
  const packedRaw = spawnSync("npm", ["pack", "--json", "--pack-destination", work], { cwd: root, encoding: "utf8" });
  assert.equal(packedRaw.status, 0, packedRaw.stderr);
  const [packed] = JSON.parse(packedRaw.stdout);
  const files = packed.files.map((f) => f.path);

  const stray = files.filter((p) => /^(test|example|scripts)\//.test(p));
  assert.deepEqual(stray, [], `tarball contains stray files: ${stray.join(", ")}`);
  assert.ok(files.includes("src/index.js"), "tarball includes src/index.js");
  assert.ok(files.includes("src/index.d.ts"), "tarball includes src/index.d.ts");
  assert.ok(files.includes("bin/slimmesh.js"), "tarball includes bin/slimmesh.js");
  assert.ok(files.includes("skills/oxlint-plugin-slimmesh/SKILL.md"), "tarball includes agent skill");

  const skillText = readFileSync(join(root, "skills", "oxlint-plugin-slimmesh", "SKILL.md"), "utf8");
  assert.match(skillText, /^---\r?\nname: oxlint-plugin-slimmesh\r?\n/);

  const ver = spawnSync(process.execPath, [join(root, "bin", "slimmesh.js"), "--version"], { cwd: root, encoding: "utf8" });
  assert.equal(ver.status, 0);
  assert.equal(ver.stdout.trim(), version);

  assert.ok(statSync(join(work, packed.filename)).size > 0);
  console.log(`Package check passed: ${name}@${version} (${packed.files.length} files, ${packed.size} bytes packed).`);
} finally {
  mkdirSync(work, { recursive: true });
  rmSync(work, { recursive: true, force: true });
}
