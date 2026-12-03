import type { Linter, Rule } from "eslint";

export type Preset = "safe" | "meshopt" | "draco" | "lossless";

export interface CompressibleModelOptions {
  /** Minimum saving in bytes before a model is flagged. Default: `4096`. */
  minSavedBytes?: number;
  /** Minimum saving percentage (0–100) before a model is flagged. Default: `10`. */
  minSavedPercent?: number;
  /** Optimization preset. Default: `"safe"` (no extra runtime decoder required). */
  preset?: Preset;
  /** Optional max width/height in pixels for embedded textures (`>= 64`), or `null` to keep dimensions. Default: `null`. */
  maxTextureSize?: number | null;
  /** WebP quality (1–100) for sRGB color textures (baseColor, emissive). Normal/ORM maps remain lossless. Default: `85`. */
  textureQuality?: number;
  /** When the lint rule measures uncached models: `"auto"` (sync in CLI, background in editors), `"always"`, or `"never"`. Default: `"auto"`. */
  measure?: "auto" | "always" | "never";
  /** `"project"` measures all project models in one batch; `"referenced"` only measures models named in linted files. Default: `"project"`. */
  scan?: "project" | "referenced";
  /** How to report unreferenced project models. Default: `"summary"`. */
  unreferenced?: "summary" | "flag" | "error";
  /** Files, folders, or glob patterns to exclude. Default: `[]`. */
  exclude?: string[];
}

export interface SlimmeshSettings {
  /** Folders that serve root-relative `/` paths. Default: `["public", "static"]`. */
  publicDirs?: string[];
  /** Custom path alias map, overriding tsconfig/jsconfig `compilerOptions.paths`. */
  aliases?: Record<string, string | string[]>;
  /** Custom cache directory relative to project root (e.g. for committed CI caches). */
  cacheDir?: string;
}

declare const plugin: {
  meta: {
    name: "slimmesh";
    version: string;
  };
  rules: {
    "compressible-model": Rule.RuleModule;
  };
  configs: {
    recommended: Linter.Config;
  };
};

export default plugin;
