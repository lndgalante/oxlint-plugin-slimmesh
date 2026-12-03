// slimmesh/compressible-model: warns on any string literal in JS, TS, JSX, TSX, Vue, Svelte, or
// Astro code referencing a local .glb or .gltf 3D model that can be optimized significantly.
import { basename, dirname, resolve } from "node:path";
import { isatty } from "node:tty";
import { cacheDir, fileKey, read, readFirst, reportable, write } from "./cache.js";
import { disabledAt } from "./directives.js";
import { EDITOR, NO_INLINE_CONFIG } from "./linter.js";
import { DEFAULTS, engineOptions, RULE, SCHEMA } from "./options.js";
import { distinct, physical } from "./paths.js";
import { dependencies, detect3DEcosystem, object, projectRoot } from "./project.js";
import { finder, modelsIn } from "./references.js";
import { excluded, projectModels } from "./scan.js";
import { flag, keep, measured, name, neverLine, summarize, watch } from "./summary.js";
import { fillInBackground, fillSync } from "./sync.js";
import { checkCommand, compact, count, pathFrom, printable, reviewCommand, shrinkCommand, size, smaller } from "./text.js";
import { configAliases } from "./tsconfig.js";

const ALIASES = { "@/": "src/", "~/": "src/" };

const scanned = new Set();
const failed = new Set();
const told = new Set();
const warned = new Map();

const heard = {
  name,
  watch,
  flag,
  keep,
  measured,
  neverLine,
  again(id, from, suppressed) {
    if (!suppressed && !warned.has(id)) warned.set(id, from);
    return warned.has(id) && warned.get(id) !== from;
  },
};

const run = EDITOR ? Object.fromEntries(Object.keys(heard).map((k) => [k, () => undefined])) : heard;
if (!EDITOR) process.once("exit", () => summarize());

const rule = {
  meta: {
    type: "suggestion",
    docs: {
      description: "Flag glTF and GLB 3D models that slimmesh can make significantly smaller locally",
      recommended: true,
      url: "https://github.com/lndgalante/oxlint-plugin-slimmesh#readme",
    },
    messages: {
      compressible:
        "{{name}} could be {{percent}}% smaller ({{before}} → {{after}}{{details}}, preset: {{preset}}).{{decoderNote}} See it in 3D: {{reviewCmd}}; or optimize: {{shrinkCmd}}",
      lossless:
        "{{name}} could be {{percent}}% smaller losslessly ({{before}} → {{after}}{{details}}). Optimize: {{shrinkCmd}}",
      gltfPack:
        "{{name}} (including external buffers/textures) could be {{percent}}% smaller as a .glb ({{before}} → {{after}}{{details}}, preset: {{preset}}).{{decoderNote}} Pack to .glb: {{packCmd}}",
      again:
        "{{name}} could be {{percent}}% smaller ({{before}} → {{after}}), as warned where it's first used. Optimize: {{shrinkCmd}}",
      incomplete:
        "slimmesh stopped measuring after {{after}} with {{left}} not measured yet, so this lint is incomplete. Run it again to continue.",
    },
    schema: SCHEMA,
    defaultOptions: [DEFAULTS],
  },

  create(context) {
    const opts = { ...DEFAULTS, ...context.options[0] };
    const { minSavedBytes, minSavedPercent, measure, scan, unreferenced } = opts;
    const thresholds = { minSavedBytes, minSavedPercent };
    const engOpts = engineOptions(opts);
    const id = context.id ?? RULE;
    const settings = object(context.settings?.slimmesh) ?? {};
    const from = resolve(context.cwd, context.physicalFilename ?? context.filename);
    const root = projectRoot(dirname(from), context.cwd);
    const project = projectFor(root, settings, opts.exclude);
    const { dir, local, lookup } = resultsFor(root, settings.cacheDir, context.cwd);
    const find = finder(from, root, project);
    const ecosystem = detect3DEcosystem(root);
    const shown = (file) => pathFrom(context.cwd, file);
    const wait = measure === "always" || (measure === "auto" && !EDITOR);

    const found = [];
    const reported = new Set();
    let offAt;
    const disabled = (at) => (offAt ??= disabledAt(context.sourceCode, id))(at);
    let keptAt;
    const kept = (at) => (keptAt ??= NO_INLINE_CONFIG ? disabledAt(context.sourceCode, id, false) : disabled)(at);

    run.watch(root, {
      options: engOpts,
      thresholds,
      dir,
      scan,
      unreferenced,
      exclude: project.exclude,
      fileKeyFor: (file) => fileKey(file, engOpts)?.key,
    });

    function check(node, text) {
      for (const { file } of modelsIn(text, find)) {
        if (project.off(file)) continue;
        const model = fileKey(file, engOpts);
        run.name(file);
        if (model && model.payloadSize >= minSavedBytes) {
          found.push({ node, file, k: model.key, format: model.format });
        }
      }
    }

    function report({ node, file, k }, result) {
      if (!reportable(result, thresholds)) return;
      const disk = physical(file);
      if (reported.has(disk)) return;
      const at = node.loc.start;
      const suppressed = disabled(at);
      if (!suppressed) reported.add(disk);

      const home = projectRoot(dirname(file), context.cwd);
      const measuredIn = dir === cacheDir(home) ? undefined : dir;
      if (!kept(at)) {
        run.flag(file, {
          original: result.original,
          compressed: result.compressed,
          triangles: result.triangles,
          format: result.format,
          options: engOpts,
          key: k,
          cacheDir: measuredIn,
        });
      } else {
        run.keep();
      }

      const rel = shown(file);
      const isGltf = result.format === "gltf";
      const shrinkCmd = isGltf
        ? shrinkCommand([rel], { ...engOpts, output: rel.replace(/\.gltf$/i, ".glb") })
        : shrinkCommand([rel], engOpts);
      const reviewCmd = reviewCommand([rel], { ...engOpts, minSavedBytes, minSavedPercent, cacheDir: measuredIn ? settings.cacheDir : undefined });
      const repeat = run.again(`${disk}\0${JSON.stringify(engOpts)}`, from, suppressed);

      const detailParts = [];
      if (result.compressedGzip && engOpts.preset === "meshopt") {
        detailParts.push(`${size(result.compressedGzip)} gzip`);
      }
      if (result.triangles > 0) detailParts.push(`${compact(result.triangles)} tris`);
      const details = detailParts.length ? `, ${detailParts.join(", ")}` : "";

      const decoderNote = formatDecoderNote(result.addedDecoders ?? [], ecosystem);
      const messageId = repeat
        ? "again"
        : isGltf
          ? "gltfPack"
          : result.outcome === "lossless"
            ? "lossless"
            : "compressible";

      context.report({
        node,
        messageId,
        data: {
          name: printable(basename(file)),
          percent: smaller(result.original, result.compressed),
          before: size(result.original),
          after: size(result.compressed),
          details,
          preset: engOpts.preset,
          decoderNote,
          reviewCmd: `${printable(reviewCmd)} --serve --open`,
          shrinkCmd: printable(shrinkCmd),
          packCmd: printable(shrinkCmd),
        },
      });
    }

    function tell(file, result) {
      if (!result?.skipped || (!wait && EDITOR)) return;
      const disk = physical(file);
      if (told.has(disk)) return;
      told.add(disk);
      if (wait) {
        process.stderr.write(`${printable(`slimmesh: ${result.failed ? "" : "skipped "}${shown(file)}: ${result.skipped}`)}\n`);
      }
    }

    const scriptVisitors = {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateLiteral(node) {
        if (node.expressions.length === 0) {
          const text = node.quasis[0].value.cooked ?? node.quasis[0].value.raw;
          check(node, text);
        }
      },
      "Program:exit"() {
        const group = JSON.stringify([root, dir, engOpts, minSavedBytes, scan, project.exclude]);
        const first = scan === "project" && measure !== "never" && !scanned.has(group);
        if (found.length === 0 && !first) return;
        if (first) scanned.add(group);

        const unmeasured = (file) => {
          const model = fileKey(file, engOpts);
          return Boolean(model && !model.marked && !lookup(model.key, file));
        };

        const named = new Set(found.map(({ file }) => file));
        if (measure === "never") {
          const missing = [...named].filter(unmeasured);
          if (missing.length) {
            const cmd = checkCommand([], { ...engOpts, exclude: opts.exclude, minSavedBytes, minSavedPercent, cacheDir: settings.cacheDir });
            run.neverLine(cmd, settings.cacheDir ?? pathFrom(root, local));
          }
        }

        const candidates = first
          ? new Set([...named, ...projectModels(root, minSavedBytes, project.exclude).filter((f) => !project.off(f))])
          : named;
        const files = measure === "never" ? [] : distinct([...candidates].filter(unmeasured));

        if (files.length) {
          if (!wait) {
            const own = files.filter((file) => named.has(file));
            if (own.length && own.length < files.length) fillInBackground({ dir, failures: local, options: engOpts, files: own });
            fillInBackground({ dir, failures: local, options: engOpts, files });
          } else if (!failed.has(root)) {
            measureNow(files, unmeasured);
          }
        }

        for (const ref of found) {
          const result = lookup(ref.k, ref.file);
          tell(ref.file, result);
          report(ref, result);
        }
      },
    };

    if (typeof context.sourceCode?.parserServices?.defineTemplateBodyVisitor === "function") {
      return context.sourceCode.parserServices.defineTemplateBodyVisitor(
        {
          VLiteral(node) {
            if (typeof node.value === "string") check(node, node.value);
          },
          Literal: scriptVisitors.Literal,
          TemplateLiteral: scriptVisitors.TemplateLiteral,
        },
        scriptVisitors,
      );
    }
    return scriptVisitors;

    function measureNow(files, unmeasured) {
      const tty = isatty(2);
      const clear = tty ? "\r\x1b[K" : "";
      const lead = `slimmesh: measuring ${count(files.length, "3D model")} not in the cache yet...`;
      process.stderr.write(tty ? `${clear}${lead}` : `${lead}\n`);
      try {
        const { computed, ms } = fillSync({ dir, failures: local, options: engOpts, files, progress: false });
        run.measured({ computed });
        if (clear) process.stderr.write(clear);
        if (computed) {
          process.stderr.write(`slimmesh: measured ${count(computed, "3D model")} in ${(ms / 1000).toFixed(1)} s; later runs read the cache\n`);
        }
      } catch (error) {
        failed.add(root);
        process.stderr.write(`${clear}${printable(`slimmesh: measuring failed: ${error.message}`)}\n`);
        if (error.after) {
          context.report({
            node: context.sourceCode.ast,
            loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } },
            messageId: "incomplete",
            data: { after: error.after, left: count(files.filter(unmeasured).length, "model") },
          });
        }
      }
    }
  },
};

function formatDecoderNote(addedDecoders, ecosystem) {
  if (addedDecoders.length === 0) return "";
  const notes = [];
  for (const decoder of addedDecoders) {
    if (decoder === "MeshoptDecoder" && ecosystem.hasAutoMeshopt) {
      notes.push("MeshoptDecoder is built into @react-three/drei useGLTF");
    } else if (decoder === "DRACOLoader" && ecosystem.hasAutoDraco) {
      notes.push("DRACOLoader is built into your 3D loader");
    } else {
      notes.push(`requires ${decoder} in your glTF loader`);
    }
  }
  return ` (${notes.join("; ")}.)`;
}

function projectFor(root, settings, excludeOption) {
  const deps = dependencies(root);
  const gatsby = deps.has("gatsby");
  const publicDirs = Array.isArray(settings.publicDirs) ? settings.publicDirs : gatsby ? ["static"] : ["public", "static"];
  const exclude = gatsby && !publicDirs.includes("public") ? [...excludeOption, "public"] : excludeOption;
  let real;
  return {
    publicDirs,
    exclude,
    aliases: object(settings.aliases) ?? configAliases(root) ?? ALIASES,
    off: (file) => excluded(root, file, exclude) || (exclude.length > 0 && excluded((real ??= physical(root)), physical(file), exclude)),
  };
}

function resultsFor(root, custom, cwd) {
  const local = cacheDir(root);
  const dir = typeof custom === "string" && custom ? resolve(root, custom) : local;
  const homes = (file) => {
    const home = projectRoot(dirname(file), cwd);
    return home === root ? [] : [custom ? resolve(home, custom) : cacheDir(home), cacheDir(home)];
  };
  const lookup = (k, file) => {
    const shared = read(dir, k);
    if (shared) return shared;
    const entry = readFirst(k, ...(dir === local ? [] : [local]), ...homes(file));
    if (entry && !entry.failed) {
      try {
        write(dir, k, entry);
      } catch {
        // ignore read-only cache dir
      }
    }
    return entry;
  };
  return { dir, local, lookup };
}

export default rule;
