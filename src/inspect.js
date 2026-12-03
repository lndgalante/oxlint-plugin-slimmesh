// Formats detailed 3D inspection output for `oxlint-plugin-slimmesh --inspect MODEL [--json]`.
import { inspectModel } from "./engine.js";
import { compact, pathFrom, printable, size } from "./text.js";

/** Inspects `file` and prints either JSON or a human-readable 3D asset breakdown. */
export async function runInspect(file, { json = false, cwd = process.cwd() } = {}) {
  const info = await inspectModel(file);
  const rel = pathFrom(cwd, file);
  if (json) {
    process.stdout.write(`${JSON.stringify({ schema: 1, model: rel, ...info }, null, 2)}\n`);
    return 0;
  }

  const geomPct = info.bytes > 0 ? Math.round((100 * info.totalGeometryBytes) / info.bytes) : 0;
  const texPct = info.bytes > 0 ? Math.round((100 * info.totalTextureBytes) / info.bytes) : 0;

  process.stdout.write(`${printable(rel)} (${info.format.toUpperCase()})\n`);
  process.stdout.write(`  Size:       ${size(info.bytes)} (${size(info.gzipBytes)} gzipped)\n`);
  process.stdout.write(`  Geometry:   ${compact(info.triangles)} triangles, ${info.meshes} meshes, ${info.primitives} primitives (${size(info.totalGeometryBytes)}, ~${geomPct}%)\n`);
  process.stdout.write(`  Scene:      ${info.nodes} nodes, ${info.materials} materials, ${info.animations} animations\n`);
  process.stdout.write(`  Textures:   ${info.textureCount} (${size(info.totalTextureBytes)}, ~${texPct}% of file; ~${size(info.estimatedVramBytes)} GPU VRAM)\n`);
  process.stdout.write(`  Extensions: ${info.extensions.length ? info.extensions.join(", ") : "none"}\n`);
  if (info.requiredDecoders.length) {
    process.stdout.write(`  Decoders:   ${info.requiredDecoders.join(", ")}\n`);
  }

  if (info.textures.length > 0) {
    process.stdout.write("\n  Textures:\n");
    for (const tex of info.textures) {
      const dims = tex.width && tex.height ? `${tex.width}x${tex.height}` : "?";
      const kindTag = tex.isDataMap ? "data (lossless)" : "color (sRGB)";
      const slots = tex.slots.length ? tex.slots.join(", ") : "unassigned";
      process.stdout.write(
        `    - ${printable(tex.name)} [${slots}] (${kindTag}): ${tex.mimeType}, ${dims}, ${size(tex.bytes)}, ~${size(tex.vramBytes)} VRAM\n`,
      );
    }
  }
  return 0;
}
