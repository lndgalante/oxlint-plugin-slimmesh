// Reads slimmesh options and settings from an oxlint config file (.oxlintrc.json / JSONC)
// when --config FILE is passed to --check or --review.
import { readFileSync } from "node:fs";
import { RULE, must, valid } from "./options.js";
import { object } from "./project.js";
import { parseJsonc } from "./tsconfig.js";

/** Loads rule options and `settings.slimmesh.cacheDir` from an oxlint config file. */
export function loadConfig(file) {
  let raw;
  try {
    raw = parseJsonc(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`couldn't read config ${file}: ${error.message}`);
  }
  const config = object(raw);
  if (!config) throw new Error(`config ${file} must be a JSON object`);

  const out = {};
  const rules = object(config.rules);
  const entry = rules?.[RULE];
  if (Array.isArray(entry) && object(entry[1])) {
    const opts = entry[1];
    for (const field of ["preset", "minSavedBytes", "minSavedPercent", "maxTextureSize", "textureQuality", "exclude"]) {
      if (field in opts) {
        if (!valid(field, opts[field])) {
          throw new Error(`${file}: ${RULE} option "${field}" must be ${must(field)}`);
        }
        out[field] = opts[field];
      }
    }
  }

  const settings = object(object(config.settings)?.slimmesh);
  if (typeof settings?.cacheDir === "string" && settings.cacheDir) {
    out.cacheDir = settings.cacheDir;
  }
  return out;
}
