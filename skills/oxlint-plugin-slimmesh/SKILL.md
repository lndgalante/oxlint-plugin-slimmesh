---
name: oxlint-plugin-slimmesh
description: Audit, inspect, preview in 3D, and safely optimize glTF and GLB 3D models in a web project using oxlint-plugin-slimmesh without modifying files until the user approves.
---

# oxlint-plugin-slimmesh

Use this skill when checking, auditing, or optimizing `.glb` and `.gltf` 3D assets in a JavaScript/TypeScript project, or setting up the `slimmesh/compressible-model` lint rule.

## Workflow

1. **Measure without changing files:**
   ```bash
   npx --yes oxlint-plugin-slimmesh --check --json
   ```
   - Exit code `1` means heavy models were found (not a tool failure).
   - Exit code `0` means all models are already tight.

2. **Summarize the findings clearly:**
   - Total current size vs projected size, total saved bytes and percent, and active preset (`safe` by default).
   - List the biggest savings (up to 10): path, before → after size, triangles, estimated GPU VRAM, and whether any runtime decoder (`MeshoptDecoder` / `DRACOLoader`) would be needed.
   - Note any `.gltf` files with external `.bin`/textures (those should be packed with `-o model.glb` instead of overwritten in place).

3. **Inspect or preview before mutating:**
   - For detailed geometry/texture/VRAM breakdown on a single model:
     ```bash
     npx --yes oxlint-plugin-slimmesh --inspect path/to/model.glb
     ```
   - To let the user inspect before and after side-by-side in 3D:
     ```bash
     npx --yes oxlint-plugin-slimmesh --review --serve
     ```
     Share the local URL it prints and wait for user approval before overwriting any model.

4. **Optimize only approved models:**
   - Never run in-place optimization without user approval.
   - Uncommitted files are automatically backed up to `node_modules/.cache/slimmesh/originals` before replacement.
   - When setting up the lint rule, run `npx oxlint-plugin-slimmesh --init` first to check the detected linter and 3D stack (`@react-three/drei` supports `meshopt` automatically; plain `three` defaults safely to `safe`).
