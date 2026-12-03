// Generates sample .glb models inside example/public/models/ so you can test the linter & 3D review UI.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeHeavyGlb, makeTinyGlb } from "../../test/helpers.js";

const dir = fileURLToPath(new URL("../public/models", import.meta.url));
const heavySize = await makeHeavyGlb(join(dir, "hero.glb"), { segments: 32, textureSize: 256 });
const tinySize = await makeTinyGlb(join(dir, "tiny.glb"));
console.log(`Generated example/public/models/hero.glb (${heavySize} B) and tiny.glb (${tinySize} B)`);
