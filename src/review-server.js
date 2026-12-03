// Localhost-only HTTP server for `--review --serve`: serves original and optimized .glb previews
// same-origin for WebGL, supports live preset switching, and 1-click optimization with git backups.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { measureModels } from "./check.js";
import { restorable } from "./git.js";
import { engineOptions, PRESETS } from "./options.js";
import { renderReviewPage, serializeModel } from "./review-page.js";
import { shrink } from "./shrink.js";
import { plain } from "./text.js";

/**
 * Starts a local review server bound strictly to 127.0.0.1 on an ephemeral port.
 * Returns `{ server, url, token, close }`.
 */
export async function startReviewServer({ models: initialModels, options: rawOptions, cacheDir, cwd, jobs }) {
  let options = engineOptions(rawOptions);
  let models = initialModels;
  const token = randomBytes(16).toString("hex");

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "GET" && url.pathname === "/") {
        const html = renderReviewPage({ models, options, serve: true, token });
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(html);
        return;
      }

      const modelMatch = /^\/model\/(\d+)\/(original|preview)$/.exec(url.pathname);
      if (req.method === "GET" && modelMatch) {
        const idx = Number(modelMatch[1]);
        const which = modelMatch[2];
        const item = models[idx];
        if (!item) {
          res.writeHead(404).end("Not found");
          return;
        }
        const filePath = which === "original" ? item.file : item.previewPath;
        if (!filePath) {
          res.writeHead(404).end("Preview not available");
          return;
        }
        const bytes = readFileSync(filePath);
        const mime = which === "original" && item.entry.format === "gltf" ? "model/gltf+json" : "model/gltf-binary";
        res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store" });
        res.end(bytes);
        return;
      }

      if (req.method === "POST" && (url.pathname === "/api/optimize" || url.pathname === "/api/preset")) {
        if (req.headers["x-slimmesh-token"] !== token) {
          res.writeHead(403, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "invalid session token" }));
          return;
        }
        const body = await readJson(req);

        if (url.pathname === "/api/preset") {
          if (!PRESETS.includes(body?.preset)) {
            res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: `invalid preset ${body?.preset}` }));
            return;
          }
          options = engineOptions({ ...options, preset: body.preset });
          const files = models.map((m) => m.file);
          const measured = await measureModels(files, {
            cwd,
            options,
            thresholds: { minSavedBytes: 0, minSavedPercent: 0 },
            cacheDir,
            jobs,
            savePreview: true,
          });
          models = [...measured.flagged, ...measured.clean];
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              preset: options.preset,
              models: models.map((m, idx) => serializeModel(m, idx, options, true)),
            }),
          );
          return;
        }

        const ids = Array.isArray(body?.ids) ? body.ids : [];
        const targets = ids.map((id) => ({ id, item: models[id] })).filter((x) => x.item);
        const gitMap = restorable(targets.map((x) => x.item.file));
        const results = [];

        for (const { id, item } of targets) {
          try {
            const committed = gitMap.get(item.file)?.committed;
            const out = await shrink(item.file, item.file, options, null, committed);
            results.push({ id, path: item.rel, ok: true, text: out.text, kept: out.kept ?? null });
          } catch (error) {
            results.push({ id, path: item.rel, ok: false, error: plain(error) });
          }
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ results }));
        return;
      }

      res.writeHead(404).end("Not found");
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: plain(error) }));
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  const address = server.address();
  const url = `http://127.0.0.1:${address.port}/`;
  return {
    server,
    url,
    token,
    close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
  };
}

async function readJson(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new Error("request body too large");
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}
