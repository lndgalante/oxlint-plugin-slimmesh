# oxlint-plugin-slimmesh

**Catch heavy glTF and GLB 3D models on the line of code that uses them.**

A 3D asset lint rule for [oxlint](https://oxc.rs/docs/guide/usage/linter) and ESLint, plus a local CLI to inspect, preview before and after in 3D, and optimize `.glb` and `.gltf` models on your machine. Powered by [glTF-Transform](https://gltf-transform.dev/), [meshoptimizer](https://meshoptimizer.org/), [Draco](https://google.github.io/draco/), and [sharp](https://sharp.pixelplumbing.com/).

- **Non-destructive by default:** linting, `--check`, `--inspect`, and `--review` upload nothing and change no files.
- **Drop-in safe default (`preset: "safe"`):** runs `dedup`, `prune` (preserving named leaf anchor nodes and `extras`), `resample`, `sparse`, `KHR_mesh_quantization`, and slot-aware `EXT_texture_webp` — works out of the box in Three.js, React Three Fiber, Babylon.js, `<model-viewer>`, and PlayCanvas with **zero extra runtime decoders**.
- **PBR-aware texture safety:** sRGB color maps (`baseColorTexture`, `emissiveTexture`) convert to WebP when smaller; linear data maps (`normalTexture`, `metallicRoughnessTexture`, `occlusionTexture`) stay **strictly lossless** so lighting and shading never degrade.
- **Interactive 3D review:** `--review --serve --open` launches a local side-by-side Three.js viewer with locked synchronized orbit cameras, wireframe overlay, `Space`-to-flicker, live preset switching, VRAM/triangle stats, and 1-click optimization.
- **Safe in-place backups:** uncommitted or untracked models are durably copied to `node_modules/.cache/slimmesh/originals` before atomic replacement.

## Try it on your 3D models

```bash
# Measure without changing any model
npx oxlint-plugin-slimmesh --check

# Compare before and after side-by-side in an interactive 3D viewer
npx oxlint-plugin-slimmesh --review --serve --open

# Inspect geometry, textures, GPU VRAM, and extensions for one model
npx oxlint-plugin-slimmesh --inspect public/models/robot.glb
```

## Quick start with oxlint

```bash
npm install --save-dev oxlint oxlint-plugin-slimmesh
npx oxlint-plugin-slimmesh --init --write
```

Or add to `.oxlintrc.json`:

```json
{
  "jsPlugins": ["oxlint-plugin-slimmesh"],
  "rules": {
    "slimmesh/compressible-model": "warn"
  }
}
```

Then run `npx oxlint`. On the first run it measures uncached models and writes results to `node_modules/.cache/slimmesh`; later runs read the cache instantly. In editor language servers (`--lsp`), measuring runs in the background so typing is never blocked.

## Quick start with ESLint

```js
// eslint.config.js
import slimmesh from "oxlint-plugin-slimmesh";

export default [
  // ...your config
  slimmesh.configs.recommended,
];
```

## Presets and runtime decoder compatibility

| Preset | What it applies | Extra runtime decoder required? |
|---|---|---|
| **`safe`** *(default)* | `dedup`, `prune`, `resample`, `sparse`, `KHR_mesh_quantization`, slot-aware `EXT_texture_webp` | **None** — works out of the box in Three.js, R3F, Babylon.js, `<model-viewer>`, PlayCanvas |
| **`meshopt`** | Everything in `safe` + `weld` + `EXT_meshopt_compression` | `MeshoptDecoder` *(enabled by default in `@react-three/drei` `useGLTF`)* |
| **`draco`** | Everything in `safe` + `weld` + `KHR_draco_mesh_compression` | `DRACOLoader` *(enabled by default in `@react-three/drei` `useGLTF` and `<model-viewer>`)* |
| **`lossless`** | `dedup`, `prune`, `sparse`, lossless PNG recompression | **None** — zero extensions added |

If your project uses `@react-three/drei`, `npx oxlint-plugin-slimmesh --init` automatically recommends `"meshopt"` because `useGLTF` decodes Meshopt out of the box.

## Rule options

```json
{
  "jsPlugins": ["oxlint-plugin-slimmesh"],
  "rules": {
    "slimmesh/compressible-model": ["warn", {
      "preset": "safe",
      "minSavedBytes": 4096,
      "minSavedPercent": 10,
      "maxTextureSize": null,
      "textureQuality": 85,
      "measure": "auto",
      "scan": "project",
      "exclude": ["public/raw/**"]
    }]
  },
  "settings": {
    "slimmesh": {
      "publicDirs": ["public", "static"],
      "cacheDir": ".slimmesh-cache"
    }
  }
}
```

## CLI reference

```bash
# Check whole project or specific paths (exits 1 when heavy models are found)
npx oxlint-plugin-slimmesh --check [PATH...]
npx oxlint-plugin-slimmesh --check --json
npx oxlint-plugin-slimmesh --check --github --since origin/main
npx oxlint-plugin-slimmesh --check --staged

# Preview before & after in a synchronized 3D viewer
npx oxlint-plugin-slimmesh --review --serve --open
npx oxlint-plugin-slimmesh --review --flagged --serve --open

# Inspect one model's geometry, texture slots, VRAM, and extensions
npx oxlint-plugin-slimmesh --inspect public/hero.glb

# Optimize in place (stamps asset.extras.slimmesh so the rule stops flagging it)
npx oxlint-plugin-slimmesh public/hero.glb
npx oxlint-plugin-slimmesh --flagged
npx oxlint-plugin-slimmesh public/hero.glb --preset meshopt --max-texture-size 2048

# Pack a multi-file .gltf (+ .bin + external textures) into a single optimized .glb
npx oxlint-plugin-slimmesh public/scene/crate.gltf -o public/scene/crate.glb
```

## License

MIT
