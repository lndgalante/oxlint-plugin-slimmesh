// Synchronous Atomics.wait bridge for CLI lint runs (ESLint/oxlint rules are synchronous while
// glTF-Transform is async) plus a queued non-blocking background runner for editor language servers.
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";
import { count } from "./text.js";

const TIMEOUT_MS = Number(process.env.SLIMMESH_TIMEOUT_MS) || 15 * 60 * 1000;
const LIMIT = TIMEOUT_MS < 60_000 ? `${TIMEOUT_MS / 1000} s` : count(Math.round(TIMEOUT_MS / 60_000), "minute");

/** Runs `fill(request)` in a worker thread and blocks synchronously until complete or timed out. */
export function fillSync(request) {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(new URL("./fill-worker.js", import.meta.url), {
    workerData: { request, signal, port: port2 },
    transferList: [port2],
  });
  worker.on("error", () => {});
  const status = Atomics.wait(signal, 0, 0, TIMEOUT_MS);
  const reply = receiveMessageOnPort(port1)?.message;
  port1.close();
  if (status === "timed-out" || !reply) {
    worker.terminate();
    const why = status === "timed-out" ? `stopped measuring after ${LIMIT}` : "measuring stopped without an answer (out of memory?)";
    const error = new Error(`${why}; completed models are cached, so the next run will continue`);
    if (status === "timed-out") error.after = LIMIT;
    throw error;
  }
  worker.unref();
  if (reply.error) throw Object.assign(new Error(reply.error), { code: reply.code });
  return reply.result;
}

const queued = new Map();
const pending = new Set();
const failedAt = new Map();
const RETRY_MS = 5 * 60 * 1000;
let running = false;

function drain() {
  const [group, batch] = queued.entries().next().value ?? [];
  if (running || !batch) return;
  queued.delete(group);
  running = true;
  const files = [...batch.files];
  const worker = new Worker(new URL("./fill-worker.js", import.meta.url), {
    workerData: { request: { ...batch, files, jobs: 2 } },
  });
  worker.on("error", () => {});
  worker.on("exit", (code) => {
    if (code !== 0) failedAt.set(group, Date.now());
    for (const file of files) pending.delete(`${group}\0${file}`);
    running = false;
    drain();
  });
  worker.unref();
}

/** Queues `fill(request)` in the background without blocking editor keystrokes. */
export function fillInBackground({ dir, failures, options, files }) {
  const group = `${dir}\0${JSON.stringify(options)}`;
  if (Date.now() - (failedAt.get(group) ?? -Infinity) < RETRY_MS) return;
  const batch = queued.get(group) ?? { dir, failures, options, files: new Set() };
  for (const file of files) {
    if (pending.has(`${group}\0${file}`)) continue;
    pending.add(`${group}\0${file}`);
    batch.files.add(file);
  }
  if (batch.files.size) queued.set(group, batch);
  drain();
}
