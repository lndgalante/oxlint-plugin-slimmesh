// Worker thread entrypoint for synchronous Atomics.wait bridging (CLI lints) and background
// measurement batches (editor language servers).
import { workerData } from "node:worker_threads";
import { fill } from "./batch.js";

const { request, signal, port } = workerData;

try {
  const result = await fill(request);
  if (port) {
    // Strip the Map (not needed across sync boundary; results are persisted in cache files)
    port.postMessage({ result: { computed: result.computed, ms: result.ms } });
  }
} catch (error) {
  if (port) {
    port.postMessage({ error: error?.message ?? String(error), code: error?.code });
  } else {
    process.exitCode = 1;
  }
} finally {
  if (signal) {
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  }
}
