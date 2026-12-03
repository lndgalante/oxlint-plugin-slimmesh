// Auto-detects linter (oxlint, Vite+, ESLint, Biome) and 3D stack (Three.js, R3F/drei, Babylon,
// model-viewer) for `--init` and `--init --write`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RULE } from "./options.js";
import { dependencies, detect3DEcosystem, object } from "./project.js";
import { parseJsonc } from "./tsconfig.js";

/** Detects project linters and 3D frameworks to recommend the cleanest config and preset. */
export function detectSetup(cwd = process.cwd()) {
  const deps = dependencies(cwd);
  const eco = detect3DEcosystem(cwd);
  const hasOxlintConfig = existsSync(join(cwd, ".oxlintrc.json"));
  const hasVitePlus = deps.has("vite-plus") || existsSync(join(cwd, "vite.config.ts")) && hasVitePlusImport(join(cwd, "vite.config.ts"));
  const hasOxlint = hasOxlintConfig || deps.has("oxlint");
  const hasEslint =
    deps.has("eslint") ||
    existsSync(join(cwd, "eslint.config.js")) ||
    existsSync(join(cwd, "eslint.config.mjs")) ||
    existsSync(join(cwd, "eslint.config.ts"));
  const hasBiome = deps.has("@biomejs/biome") || existsSync(join(cwd, "biome.json")) || existsSync(join(cwd, "biome.jsonc"));

  const linter = hasVitePlus ? "vite-plus" : hasOxlint ? "oxlint" : hasEslint ? "eslint" : hasBiome ? "biome" : "oxlint";
  // Recommend "meshopt" when @react-three/drei is present (MeshoptDecoder built in), else "safe"
  const recommendedPreset = eco.hasAutoMeshopt ? "meshopt" : "safe";
  return { linter, recommendedPreset, ecosystem: eco, hasOxlintConfig };
}

/** Builds a tailored setup guide printed by `--init`. */
export function initGuide(cwd = process.cwd()) {
  const { linter, recommendedPreset, ecosystem } = detectSetup(cwd);
  const lines = [];

  if (ecosystem.libraries.length) {
    lines.push(`Detected 3D stack: ${ecosystem.libraries.join(", ")}`);
  }
  if (recommendedPreset === "meshopt") {
    lines.push(`Recommended preset: "meshopt" (@react-three/drei useGLTF decodes Meshopt automatically).`);
  } else {
    lines.push(`Recommended preset: "safe" (drop-in quantization + slot-aware WebP; no extra runtime decoder needed).`);
  }
  lines.push("");

  const ruleValue = recommendedPreset === "safe" ? `"warn"` : `["warn", { "preset": "${recommendedPreset}" }]`;

  if (linter === "vite-plus") {
    lines.push("Add to vite.config.ts:");
    lines.push(`  lint: {`);
    lines.push(`    jsPlugins: ["oxlint-plugin-slimmesh"],`);
    lines.push(`    rules: { "${RULE}": ${ruleValue} },`);
    lines.push(`  }`);
    lines.push("\nThen run: vp lint");
  } else if (linter === "eslint") {
    lines.push("Add to eslint.config.js:");
    lines.push(`  import slimmesh from "oxlint-plugin-slimmesh";`);
    lines.push(`  export default [`);
    lines.push(`    // ...your config`);
    lines.push(
      recommendedPreset === "safe"
        ? `    slimmesh.configs.recommended,`
        : `    { plugins: { slimmesh }, rules: { "${RULE}": ["warn", { preset: "${recommendedPreset}" }] } },`,
    );
    lines.push(`  ];`);
    lines.push("\nThen run: npx eslint .");
  } else if (linter === "biome") {
    lines.push("Biome does not run JS linter plugins directly. Add a script to package.json:");
    lines.push(`  "check:3d": "oxlint-plugin-slimmesh --check${recommendedPreset !== "safe" ? ` --preset ${recommendedPreset}` : ""}"`);
    lines.push("\nRun `--init --write` to add this script automatically.");
  } else {
    lines.push("Add to .oxlintrc.json (or run `--init --write` to create/merge it):");
    lines.push(`{`);
    lines.push(`  "jsPlugins": ["oxlint-plugin-slimmesh"],`);
    lines.push(`  "rules": { "${RULE}": ${ruleValue} }`);
    lines.push(`}`);
    lines.push("\nThen run: npx oxlint");
  }

  return lines.join("\n");
}

/** Applies `--init --write` safely by creating/merging `.oxlintrc.json` or adding `check:3d` for Biome. */
export function writeInit(cwd = process.cwd()) {
  const { linter, recommendedPreset } = detectSetup(cwd);
  const ruleVal = recommendedPreset === "safe" ? "warn" : ["warn", { preset: recommendedPreset }];

  if (linter === "biome") {
    const pkgPath = join(cwd, "package.json");
    if (!existsSync(pkgPath)) throw new Error("no package.json found here to update");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    pkg.scripts = object(pkg.scripts) ?? {};
    const cmd = `oxlint-plugin-slimmesh --check${recommendedPreset !== "safe" ? ` --preset ${recommendedPreset}` : ""}`;
    pkg.scripts["check:3d"] = cmd;
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
    return `Updated package.json with script "check:3d": "${cmd}"`;
  }

  if (linter === "eslint" || linter === "vite-plus") {
    return `${initGuide(cwd)}\n\n(JavaScript/TypeScript configs are not edited automatically — paste the snippet above.)`;
  }

  const configPath = join(cwd, ".oxlintrc.json");
  let config = {};
  if (existsSync(configPath)) {
    config = object(parseJsonc(readFileSync(configPath, "utf8"))) ?? {};
  }
  const jsPlugins = Array.isArray(config.jsPlugins) ? [...config.jsPlugins] : [];
  if (!jsPlugins.includes("oxlint-plugin-slimmesh")) jsPlugins.push("oxlint-plugin-slimmesh");
  config.jsPlugins = jsPlugins;
  config.rules = { ...object(config.rules), [RULE]: ruleVal };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  return `Updated .oxlintrc.json with oxlint-plugin-slimmesh (${RULE}, preset: ${recommendedPreset}).`;
}

function hasVitePlusImport(path) {
  try {
    return readFileSync(path, "utf8").includes("vite-plus");
  } catch {
    return false;
  }
}
