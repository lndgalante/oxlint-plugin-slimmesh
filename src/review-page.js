// Generates the self-contained interactive 3D before/after review HTML page.
// Features synchronized dual WebGL viewports (Three.js + GLTFLoader + OrbitControls + Meshopt + Draco),
// wireframe & studio lighting toggles, Space-to-flicker, 3D stats, and optional --serve 1-click optimize.
import { PRESETS } from "./options.js";
import { compact, size, smaller } from "./text.js";

/** Formats one measured model for the review page payload and live `/api/preset` responses. */
export function serializeModel(m, idx, options, serve = false) {
  return {
    id: idx,
    path: m.rel,
    format: m.entry.format ?? "glb",
    originalBytes: m.entry.original,
    compressedBytes: m.entry.compressed,
    savedPercent: smaller(m.entry.original, m.entry.compressed),
    originalGzipBytes: m.entry.originalGzip ?? null,
    compressedGzipBytes: m.entry.compressedGzip ?? null,
    triangles: m.entry.triangles ?? 0,
    primitives: m.entry.primitives ?? 0,
    textureCount: m.entry.textureCount ?? 0,
    vramBytes: m.entry.vramBytes ?? 0,
    afterVramBytes: m.entry.afterVramBytes ?? m.entry.vramBytes ?? 0,
    addedExtensions: m.entry.addedExtensions ?? [],
    addedDecoders: m.entry.addedDecoders ?? [],
    preset: m.entry.preset ?? options.preset,
    originalUrl: serve ? `/model/${idx}/original` : m.originalHref,
    previewUrl: serve ? `/model/${idx}/preview` : m.previewHref,
    sizeLabel: `${size(m.entry.original)} → ${size(m.entry.compressed)}`,
    trisLabel: compact(m.entry.triangles ?? 0),
    vramLabel: m.entry.vramBytes ? size(m.entry.vramBytes) : "0 B",
    canOptimizeInPlace: (m.entry.format ?? "glb") === "glb",
  };
}

/** Renders the complete HTML document for the 3D review UI. */
export function renderReviewPage({ models, options, serve = false, token = "", command = "" }) {
  const payload = JSON.stringify({
    models: models.map((m, idx) => serializeModel(m, idx, options, serve)),
    options,
    presets: PRESETS,
    serve,
    token,
    command,
  }).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>slimmesh — 3D Model Review</title>
<style>
  :root {
    --bg: #0f1115;
    --panel: #171a21;
    --panel-2: #1e222b;
    --border: #2a303c;
    --text: #e6eaf2;
    --muted: #8b95a7;
    --accent: #6ee7b7;
    --accent-dim: rgba(110, 231, 183, 0.14);
    --warn: #fbbf24;
    --warn-dim: rgba(251, 191, 36, 0.14);
    --danger: #f87171;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text); font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  body { display: grid; grid-template-rows: auto 1fr auto; overflow: hidden; }
  header {
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
    padding: 12px 18px; background: var(--panel); border-bottom: 1px solid var(--border);
  }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 600; letter-spacing: -0.01em; }
  .pill { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: var(--accent-dim); color: var(--accent); font-weight: 500; }
  .pill.warn { background: var(--warn-dim); color: var(--warn); }
  .toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  button, select {
    background: var(--panel-2); color: var(--text); border: 1px solid var(--border);
    border-radius: 6px; padding: 6px 10px; font: inherit; font-size: 13px; cursor: pointer;
  }
  button:hover, select:hover { border-color: #465066; }
  button.active { background: var(--accent-dim); border-color: var(--accent); color: var(--accent); }
  button.primary { background: var(--accent); color: #0a1410; border-color: var(--accent); font-weight: 600; }
  button.primary:disabled { opacity: 0.45; cursor: not-allowed; }
  main { display: grid; grid-template-columns: 290px 1fr; min-height: 0; }
  aside {
    border-right: 1px solid var(--border); background: var(--panel); overflow-y: auto; padding: 10px;
    display: flex; flex-direction: column; gap: 6px;
  }
  .item {
    display: grid; grid-template-columns: auto 1fr; gap: 10px; align-items: start;
    padding: 10px; border-radius: 8px; border: 1px solid transparent; cursor: pointer; background: transparent;
  }
  .item:hover { background: var(--panel-2); }
  .item.selected { background: var(--panel-2); border-color: var(--accent); }
  .item.done { opacity: 0.6; }
  .item input[type="checkbox"] { margin-top: 3px; accent-color: var(--accent); cursor: pointer; }
  .item-path { font-weight: 500; word-break: break-all; font-size: 13px; }
  .item-meta { font-size: 12px; color: var(--muted); margin-top: 2px; display: flex; gap: 8px; flex-wrap: wrap; }
  .savings { color: var(--accent); font-weight: 600; }
  .workspace { display: grid; grid-template-rows: auto 1fr; min-height: 0; }
  .stats-bar {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    padding: 10px 16px; border-bottom: 1px solid var(--border); background: #13161c; font-size: 13px;
  }
  .stats-group { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
  .stat-label { color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; display: block; }
  .stat-val { font-weight: 600; }
  .viewports { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; background: var(--border); min-height: 0; position: relative; }
  .viewports.flicker { grid-template-columns: 1fr; }
  .viewport { position: relative; background: #14171f; overflow: hidden; min-height: 0; }
  .viewport canvas { display: block; width: 100%; height: 100%; }
  .vp-badge {
    position: absolute; top: 12px; left: 12px; z-index: 2; padding: 4px 10px; border-radius: 6px;
    background: rgba(15, 17, 21, 0.82); border: 1px solid var(--border); font-size: 12px; font-weight: 600;
    backdrop-filter: blur(6px); pointer-events: none;
  }
  .vp-status {
    position: absolute; inset: 0; display: grid; place-items: center; color: var(--muted);
    font-size: 13px; text-align: center; padding: 24px; pointer-events: none;
  }
  footer {
    display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
    padding: 12px 18px; background: var(--panel); border-top: 1px solid var(--border);
  }
  .cmd-box {
    display: flex; align-items: center; gap: 8px; flex: 1; max-width: 680px;
    background: #0b0d11; border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px;
  }
  .cmd-box code { flex: 1; overflow-x: auto; white-space: nowrap; font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: #cbd5e1; }
  #toast { font-size: 13px; color: var(--accent); }
  @media (max-width: 820px) {
    main { grid-template-columns: 1fr; grid-template-rows: 180px 1fr; }
    aside { border-right: 0; border-bottom: 1px solid var(--border); }
  }
</style>
<script type="importmap">
{
  "imports": {
    "three": "https://esm.sh/three@0.174.0",
    "three/addons/": "https://esm.sh/three@0.174.0/examples/jsm/"
  }
}
</script>
</head>
<body>
<header>
  <div class="brand">
    <span>slimmesh</span>
    <span class="pill" id="presetBadge"></span>
    <span id="decoderBadge"></span>
  </div>
  <div class="toolbar">
    <select id="presetSelect" title="Switch optimization preset" style="display:none"></select>
    <button id="btnViewMode" title="Switch between side-by-side and Space-to-flicker">Side-by-side</button>
    <button id="btnWireframe" title="Toggle wireframe overlay">Wireframe</button>
    <button id="btnRotate" title="Toggle auto-rotate">Auto-rotate</button>
    <button id="btnBg" title="Cycle studio background">Bg: Dark</button>
    <button id="btnReset" title="Reset camera">Reset view</button>
  </div>
</header>

<main>
  <aside id="modelList"></aside>
  <section class="workspace">
    <div class="stats-bar" id="statsBar"></div>
    <div class="viewports" id="viewports">
      <div class="viewport" id="vpBefore">
        <div class="vp-badge" id="badgeBefore">Original</div>
        <div class="vp-status" id="statusBefore">Loading 3D preview...</div>
      </div>
      <div class="viewport" id="vpAfter">
        <div class="vp-badge" id="badgeAfter">Optimized</div>
        <div class="vp-status" id="statusAfter">Loading 3D preview...</div>
      </div>
    </div>
  </section>
</main>

<footer>
  <div>
    <strong id="summaryText"></strong>
    <span id="toast"></span>
  </div>
  <div class="cmd-box">
    <code id="cmdText"></code>
    <button id="btnCopy">Copy</button>
    <button id="btnApply" class="primary" style="display:none">Optimize selected</button>
  </div>
</footer>

<script id="slimmesh-data" type="application/json">${payload}</script>
<script type="module">
const DATA = JSON.parse(document.getElementById("slimmesh-data").textContent);
let models = DATA.models;
let currentIdx = 0;
const ticked = new Set(models.filter((m) => m.canOptimizeInPlace).map((m) => m.id));
const applied = new Set();

let wireframe = false;
let autoRotate = false;
let flickerMode = false;
let showingOriginalInFlicker = false;
const BG_MODES = [
  { name: "Dark", hex: 0x14171f },
  { name: "Gray", hex: 0x3b4252 },
  { name: "Light", hex: 0xe5e9f0 },
];
let bgIndex = 0;

const elList = document.getElementById("modelList");
const elStats = document.getElementById("statsBar");
const elSummary = document.getElementById("summaryText");
const elCmd = document.getElementById("cmdText");
const elToast = document.getElementById("toast");
const elPresetBadge = document.getElementById("presetBadge");
const elDecoderBadge = document.getElementById("decoderBadge");
const elPresetSelect = document.getElementById("presetSelect");
const elBtnApply = document.getElementById("btnApply");
const elViewports = document.getElementById("viewports");
const elVpBefore = document.getElementById("vpBefore");
const elVpAfter = document.getElementById("vpAfter");

function fmtSize(b) {
  if (b < 1000) return b + " B";
  const kb = b / 1000;
  if (kb < 10) return kb.toFixed(1) + " kB";
  if (kb < 1000) return Math.round(kb) + " kB";
  return (b / 1e6).toFixed(1) + " MB";
}

function quoteArg(p) {
  return /^[\\w@+:,./-]+$/.test(p) ? p : "'" + p.replace(/'/g, "'\\\\''") + "'";
}

function renderList() {
  elList.innerHTML = "";
  for (const m of models) {
    const row = document.createElement("div");
    row.className = "item" + (m.id === currentIdx ? " selected" : "") + (applied.has(m.id) ? " done" : "");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = ticked.has(m.id);
    cb.disabled = !m.canOptimizeInPlace || applied.has(m.id);
    cb.addEventListener("click", (e) => e.stopPropagation());
    cb.addEventListener("change", () => {
      if (cb.checked) ticked.add(m.id);
      else ticked.delete(m.id);
      renderFooter();
    });
    const info = document.createElement("div");
    info.innerHTML =
      '<div class="item-path"></div>' +
      '<div class="item-meta"><span class="savings">-' + m.savedPercent + '%</span>' +
      '<span>' + m.sizeLabel + '</span>' +
      '<span>' + m.trisLabel + ' tris</span>' +
      (applied.has(m.id) ? '<span class="savings">optimized</span>' : '') +
      (!m.canOptimizeInPlace ? '<span>.gltf (use -o .glb)</span>' : '') +
      '</div>';
    info.querySelector(".item-path").textContent = m.path;
    row.append(cb, info);
    row.addEventListener("click", () => selectModel(m.id));
    elList.appendChild(row);
  }
}

function renderStats(m) {
  elPresetBadge.textContent = "preset: " + m.preset;
  if (m.addedDecoders.length) {
    elDecoderBadge.className = "pill warn";
    elDecoderBadge.textContent = "Requires " + m.addedDecoders.join(" + ");
  } else {
    elDecoderBadge.className = "pill";
    elDecoderBadge.textContent = "Drop-in safe (no extra decoder)";
  }
  const gzipLine = m.originalGzipBytes && m.compressedGzipBytes
    ? fmtSize(m.originalGzipBytes) + " → " + fmtSize(m.compressedGzipBytes)
    : "-";
  const exts = m.addedExtensions.length ? m.addedExtensions.join(", ") : "none";
  elStats.innerHTML = \`
    <div class="stats-group">
      <div><span class="stat-label">File size</span><span class="stat-val">\${m.sizeLabel} <span class="savings">(-\${m.savedPercent}%)</span></span></div>
      <div><span class="stat-label">Gzipped</span><span class="stat-val">\${gzipLine}</span></div>
      <div><span class="stat-label">Geometry</span><span class="stat-val">\${m.trisLabel} tris · \${m.primitives} draws</span></div>
      <div><span class="stat-label">Textures / VRAM</span><span class="stat-val">\${m.textureCount} · ~\${m.vramLabel}</span></div>
      <div><span class="stat-label">Added extensions</span><span class="stat-val">\${exts}</span></div>
    </div>
  \`;
  document.getElementById("badgeBefore").textContent = "Original · " + fmtSize(m.originalBytes);
  document.getElementById("badgeAfter").textContent = "Optimized (" + m.preset + ") · " + fmtSize(m.compressedBytes) + " (-" + m.savedPercent + "%)";
}

function renderFooter() {
  const chosen = models.filter((m) => ticked.has(m.id) && !applied.has(m.id));
  const before = chosen.reduce((s, m) => s + m.originalBytes, 0);
  const after = chosen.reduce((s, m) => s + m.compressedBytes, 0);
  const saved = before - after;
  const pct = before > 0 ? Math.round((100 * saved) / before) : 0;
  elSummary.textContent = chosen.length
    ? chosen.length + " of " + models.length + " ticked: saves " + fmtSize(saved) + " (" + fmtSize(before) + " → " + fmtSize(after) + ", " + pct + "% smaller)"
    : "No models ticked";

  const presetFlag = DATA.options.preset !== "safe" ? " --preset " + DATA.options.preset : "";
  const texFlag = DATA.options.maxTextureSize ? " --max-texture-size " + DATA.options.maxTextureSize : "";
  const cmd = chosen.length
    ? "npx oxlint-plugin-slimmesh" + presetFlag + texFlag + " " + chosen.map((m) => quoteArg(m.path)).join(" ")
    : "(tick a .glb model to build the command)";
  elCmd.textContent = cmd;
  elBtnApply.disabled = chosen.length === 0;
}

if (DATA.serve) {
  elBtnApply.style.display = "";
  elPresetSelect.style.display = "";
  for (const p of DATA.presets) {
    const opt = document.createElement("option");
    opt.value = p;
    opt.textContent = "Preset: " + p;
    opt.selected = p === DATA.options.preset;
    elPresetSelect.appendChild(opt);
  }
  elPresetSelect.addEventListener("change", async () => {
    const preset = elPresetSelect.value;
    elToast.textContent = " Re-optimizing with " + preset + "...";
    elPresetSelect.disabled = true;
    try {
      const res = await fetch("/api/preset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Slimmesh-Token": DATA.token },
        body: JSON.stringify({ preset }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "failed");
      DATA.options.preset = preset;
      models = json.models;
      renderList();
      renderFooter();
      await selectModel(currentIdx);
      elToast.textContent = " Switched to " + preset;
    } catch (err) {
      elToast.textContent = " Error: " + err.message;
    } finally {
      elPresetSelect.disabled = false;
    }
  });
  elBtnApply.addEventListener("click", async () => {
    const ids = [...ticked].filter((id) => !applied.has(id));
    if (!ids.length) return;
    elBtnApply.disabled = true;
    elToast.textContent = " Optimizing " + ids.length + " model(s)...";
    try {
      const res = await fetch("/api/optimize", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Slimmesh-Token": DATA.token },
        body: JSON.stringify({ ids }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "failed");
      for (const r of json.results) {
        if (r.ok) applied.add(r.id);
      }
      renderList();
      renderFooter();
      elToast.textContent = " Done: optimized " + json.results.filter((r) => r.ok).length + " model(s)";
    } catch (err) {
      elToast.textContent = " Error: " + err.message;
      renderFooter();
    }
  });
}

document.getElementById("btnCopy").addEventListener("click", async () => {
  await navigator.clipboard?.writeText(elCmd.textContent);
  elToast.textContent = " Copied command";
  setTimeout(() => { elToast.textContent = ""; }, 1800);
});

// --- Three.js synchronized before/after viewer ---
let THREE, GLTFLoader, OrbitControls, RoomEnvironment, MeshoptDecoder, DRACOLoader;
let viewers = null;
let loadToken = 0;

async function initThree() {
  try {
    THREE = await import("three");
    ({ GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js"));
    ({ OrbitControls } = await import("three/addons/controls/OrbitControls.js"));
    ({ RoomEnvironment } = await import("three/addons/environments/RoomEnvironment.js"));
    ({ MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js"));
    ({ DRACOLoader } = await import("three/addons/loaders/DRACOLoader.js"));
  } catch (err) {
    const msg = DATA.serve
      ? "3D WebGL viewer unavailable offline (stats and optimize controls still work)."
      : "Open with --review --serve --open for live interactive 3D rendering.";
    document.getElementById("statusBefore").textContent = msg;
    document.getElementById("statusAfter").textContent = msg;
    return false;
  }

  function makeViewer(container) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BG_MODES[bgIndex].hex);
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;

    const root = new THREE.Group();
    scene.add(root);
    return { container, renderer, scene, camera, controls, root };
  }

  const before = makeViewer(elVpBefore);
  const after = makeViewer(elVpAfter);

  let syncing = false;
  function sync(src, dst) {
    src.controls.addEventListener("change", () => {
      if (syncing) return;
      syncing = true;
      dst.camera.position.copy(src.camera.position);
      dst.camera.quaternion.copy(src.camera.quaternion);
      dst.controls.target.copy(src.controls.target);
      dst.controls.update();
      syncing = false;
    });
  }
  sync(before, after);
  sync(after, before);

  function resize() {
    for (const v of [before, after]) {
      const w = Math.max(1, v.container.clientWidth);
      const h = Math.max(1, v.container.clientHeight);
      v.camera.aspect = w / h;
      v.camera.updateProjectionMatrix();
      v.renderer.setSize(w, h, false);
    }
  }
  window.addEventListener("resize", resize);
  resize();

  function animate() {
    requestAnimationFrame(animate);
    for (const v of [before, after]) {
      if (autoRotate) v.root.rotation.y += 0.008;
      v.controls.update();
      v.renderer.render(v.scene, v.camera);
    }
  }
  animate();

  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const draco = new DRACOLoader();
  draco.setDecoderPath("https://www.gstatic.com/draco/versioned/decoders/1.5.7/");
  loader.setDRACOLoader(draco);

  viewers = { before, after, loader, resize };
  return true;
}

function clearGroup(group) {
  while (group.children.length) group.remove(group.children[0]);
}

function applyWireframe(group, enabled) {
  group.traverse((obj) => {
    if (obj.isMesh && obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) mat.wireframe = enabled;
    }
  });
}

function frameModel(root, camera, controls) {
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const radius = Math.max(sphere.radius, 0.001);
  root.position.sub(center);
  const dist = radius * 2.5;
  camera.position.set(dist * 0.7, dist * 0.45, dist * 0.9);
  camera.near = Math.max(radius / 100, 0.001);
  camera.far = Math.max(radius * 100, 100);
  camera.updateProjectionMatrix();
  controls.target.set(0, 0, 0);
  controls.update();
}

async function loadInto(viewer, statusEl, url, token) {
  clearGroup(viewer.root);
  viewer.root.position.set(0, 0, 0);
  viewer.root.rotation.set(0, 0, 0);
  statusEl.textContent = "Loading...";
  try {
    const gltf = await viewers.loader.loadAsync(url);
    if (token !== loadToken) return;
    viewer.root.add(gltf.scene);
    applyWireframe(viewer.root, wireframe);
    frameModel(viewer.root, viewer.camera, viewer.controls);
    statusEl.textContent = "";
  } catch (err) {
    if (token !== loadToken) return;
    statusEl.textContent = "Could not load 3D preview (" + (err?.message || "use --serve") + ")";
  }
}

async function selectModel(id) {
  currentIdx = id;
  const m = models.find((x) => x.id === id) || models[0];
  if (!m) return;
  renderList();
  renderStats(m);
  if (!viewers) return;
  const myToken = ++loadToken;
  await Promise.all([
    loadInto(viewers.before, document.getElementById("statusBefore"), m.originalUrl, myToken),
    loadInto(viewers.after, document.getElementById("statusAfter"), m.previewUrl, myToken),
  ]);
}

function updateFlickerLayout() {
  if (!flickerMode) {
    elViewports.classList.remove("flicker");
    elVpBefore.style.display = "";
    elVpAfter.style.display = "";
  } else {
    elViewports.classList.add("flicker");
    elVpBefore.style.display = showingOriginalInFlicker ? "" : "none";
    elVpAfter.style.display = showingOriginalInFlicker ? "none" : "";
  }
  viewers?.resize();
}

document.getElementById("btnViewMode").addEventListener("click", (e) => {
  flickerMode = !flickerMode;
  e.target.classList.toggle("active", flickerMode);
  e.target.textContent = flickerMode ? "Hold Space: Before" : "Side-by-side";
  updateFlickerLayout();
});
window.addEventListener("keydown", (e) => {
  if (e.code === "Space" && flickerMode && !showingOriginalInFlicker && e.target === document.body) {
    e.preventDefault();
    showingOriginalInFlicker = true;
    updateFlickerLayout();
  }
});
window.addEventListener("keyup", (e) => {
  if (e.code === "Space" && flickerMode && showingOriginalInFlicker) {
    showingOriginalInFlicker = false;
    updateFlickerLayout();
  }
});
document.getElementById("btnWireframe").addEventListener("click", (e) => {
  wireframe = !wireframe;
  e.target.classList.toggle("active", wireframe);
  if (viewers) {
    applyWireframe(viewers.before.root, wireframe);
    applyWireframe(viewers.after.root, wireframe);
  }
});
document.getElementById("btnRotate").addEventListener("click", (e) => {
  autoRotate = !autoRotate;
  e.target.classList.toggle("active", autoRotate);
});
document.getElementById("btnBg").addEventListener("click", (e) => {
  bgIndex = (bgIndex + 1) % BG_MODES.length;
  e.target.textContent = "Bg: " + BG_MODES[bgIndex].name;
  if (viewers) {
    viewers.before.scene.background = new THREE.Color(BG_MODES[bgIndex].hex);
    viewers.after.scene.background = new THREE.Color(BG_MODES[bgIndex].hex);
  }
});
document.getElementById("btnReset").addEventListener("click", () => {
  if (!viewers) return;
  frameModel(viewers.before.root, viewers.before.camera, viewers.before.controls);
  frameModel(viewers.after.root, viewers.after.camera, viewers.after.controls);
});

renderList();
renderFooter();
if (models.length) renderStats(models[0]);
const ok = await initThree();
if (ok && models.length) await selectModel(models[0].id);
</script>
</body>
</html>
`;
}
