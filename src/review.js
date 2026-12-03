// Coordinates `--review`: generates cached preview .glb files, writes the static HTML review page,
// optionally starts the local HTTP server (`--serve`), and opens the browser (`--open`).
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { cacheDir, makeDir } from "./cache.js";
import { collectModels, measureModels } from "./check.js";
import { engineOptions } from "./options.js";
import { projectRoot } from "./project.js";
import { renderReviewPage } from "./review-page.js";
import { startReviewServer } from "./review-server.js";
import { count, pathFrom, printable, size, smaller } from "./text.js";

/** Runs `--review` on `inputs` (or explicit `fileList` from `--flagged`). Returns exit code. */
export async function runReview(inputs, config) {
  const {
    cwd = process.cwd(),
    exclude = [],
    thresholds,
    options: rawOptions = {},
    cacheDir: customCacheDir,
    jobs,
    open = false,
    serve = false,
    explicitFiles = null,
  } = config;
  const options = engineOptions(rawOptions);

  let files;
  let errors = [];
  if (explicitFiles) {
    files = explicitFiles;
  } else {
    ({ files, errors } = collectModels(inputs, { cwd, exclude }));
  }

  for (const err of errors) {
    process.stderr.write(`slimmesh: ${printable(err.file)}: ${err.error}\n`);
  }

  const { flagged, skipped, failed } = await measureModels(files, {
    cwd,
    options,
    thresholds,
    cacheDir: customCacheDir,
    jobs,
    progress: true,
    savePreview: true,
  });

  for (const fail of failed) {
    process.stderr.write(`slimmesh: ${printable(fail.rel)}: ${fail.entry.skipped}\n`);
  }
  for (const skip of skipped) {
    process.stderr.write(`slimmesh: skipped ${printable(skip.rel)}: ${skip.entry.skipped}\n`);
  }

  if (flagged.length === 0) {
    if (errors.length || failed.length) return 2;
    process.stdout.write(`slimmesh: nothing to review (no model clears ${size(thresholds.minSavedBytes)} and ${thresholds.minSavedPercent}% savings).\n`);
    return 0;
  }

  const totalBefore = flagged.reduce((s, x) => s + x.entry.original, 0);
  const totalAfter = flagged.reduce((s, x) => s + x.entry.compressed, 0);

  if (serve) {
    const { url, close } = await startReviewServer({
      models: flagged,
      options,
      cacheDir: customCacheDir,
      cwd,
      jobs,
    });
    process.stdout.write(
      `slimmesh: reviewing ${count(flagged.length, "3D model")} (${size(totalBefore)} → ${size(totalAfter)}, ${smaller(totalBefore, totalAfter)}% smaller) at ${url}\n`,
    );
    process.stdout.write("slimmesh: press Ctrl+C to stop the review server.\n");
    if (open) openBrowser(url);
    await new Promise((resolveStop) => {
      const stop = () => {
        close().then(resolveStop);
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return 0;
  }

  const reviewDir = join(cacheDir(projectRoot(cwd, cwd)), "review");
  makeDir(reviewDir);
  const htmlPath = join(reviewDir, "index.html");
  const modelsForStatic = flagged.map((m) => ({
    ...m,
    originalHref: pathToFileURL(m.file).href,
    previewHref: m.previewPath ? pathToFileURL(m.previewPath).href : "",
  }));
  writeFileSync(htmlPath, renderReviewPage({ models: modelsForStatic, options, serve: false }));

  const fileUrl = pathToFileURL(htmlPath).href;
  process.stdout.write(
    `slimmesh: wrote review page for ${count(flagged.length, "3D model")} (${size(totalBefore)} → ${size(totalAfter)}, ${smaller(totalBefore, totalAfter)}% smaller):\n  ${pathFrom(cwd, htmlPath)}\n`,
  );
  process.stdout.write("slimmesh: tip: pass --serve --open for live interactive 3D rendering and 1-click optimization.\n");
  if (open) openBrowser(fileUrl);
  return errors.length || failed.length ? 2 : 0;
}

function openBrowser(target) {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [target]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", target]]
        : ["xdg-open", [target]];
  const child = spawn(cmd, args, { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}
