// Rule options, defaults, JSON schema, and CLI validation shared across the lint rule and CLI.
export const RULE = "slimmesh/compressible-model";
export const PRESETS = ["safe", "meshopt", "draco", "lossless"];

export const THRESHOLDS = { minSavedBytes: 4096, minSavedPercent: 10 };
export const DEFAULTS = {
  ...THRESHOLDS,
  preset: "safe",
  maxTextureSize: null,
  textureQuality: 85,
  measure: "auto",
  scan: "project",
  unreferenced: "summary",
  exclude: [],
};

export const SCHEMA = [
  {
    type: "object",
    properties: {
      minSavedBytes: { type: "integer", minimum: 0 },
      minSavedPercent: { type: "number", minimum: 0, maximum: 100 },
      preset: { enum: PRESETS },
      maxTextureSize: { anyOf: [{ type: "null" }, { type: "integer", minimum: 64 }] },
      textureQuality: { type: "integer", minimum: 1, maximum: 100 },
      measure: { enum: ["auto", "always", "never"] },
      scan: { enum: ["project", "referenced"] },
      unreferenced: { enum: ["summary", "flag", "error"] },
      exclude: { type: "array", items: { type: "string", minLength: 1 } },
    },
    additionalProperties: false,
  },
];

const percent = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;

const SHAPES = {
  preset: [(value) => PRESETS.includes(value), `one of ${PRESETS.join(", ")}`],
  minSavedBytes: [(value) => Number.isSafeInteger(value) && value >= 0, "a nonnegative integer"],
  minSavedPercent: [percent, "a number from 0 to 100"],
  maxTextureSize: [(value) => value === null || (Number.isSafeInteger(value) && value >= 64), "null or an integer >= 64"],
  textureQuality: [(value) => Number.isSafeInteger(value) && value >= 1 && value <= 100, "an integer from 1 to 100"],
  exclude: [(value) => Array.isArray(value) && value.every((item) => typeof item === "string" && item.length > 0), "an array of non-empty strings"],
};

/** Whether `value` is valid for rule option `name`. */
export function valid(name, value) {
  return SHAPES[name][0](value);
}

/** Human-readable description of what option `name` expects (after "must be"). */
export function must(name) {
  return SHAPES[name][1];
}

/** Normalized engine settings object shared between cache keys, engine runs, and markers. */
export function engineOptions({ preset = DEFAULTS.preset, maxTextureSize = DEFAULTS.maxTextureSize, textureQuality = DEFAULTS.textureQuality } = {}) {
  return {
    preset,
    maxTextureSize: maxTextureSize ?? null,
    textureQuality,
  };
}
