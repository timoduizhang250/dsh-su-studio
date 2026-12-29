// Off-main-thread OpenSKP work for the SKP viewer. The client keeps a
// synchronous fallback for hosts without Web Workers, but browsers normally
// parse, build and analyze here so the sidebar stays responsive on large files.
import { SkpFile, buildInstancedScene, toInstancedGLB } from 'openskp';
import { analyzeSkpModel, analyzeSkpScene } from './analyze.js';

function asInput(bytes) {
  if (bytes instanceof Uint8Array) return bytes;
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  throw new TypeError('SKP worker received an unsupported byte buffer.');
}

function preview(message) {
  const input = asInput(message.bytes);
  const byteLength = typeof message.byteLength === 'number' && message.byteLength > 0 ? message.byteLength : input.byteLength;
  const t0 = performance.now();
  // Keep one copy of each definition's triangles and place it with node
  // transforms. Baking with buildScene() multiplies geometry by placement
  // count and can turn a 26 MB file with repeated components into >1 GB GLB.
  const scene = buildInstancedScene(input, { includeCurveSets: false });
  const t1 = performance.now();
  const glbBytes = toInstancedGLB(scene, { textures: true });
  const t2 = performance.now();
  const report = analyzeSkpScene(scene, {
    scene,
    byteLength,
    timings: { parseMs: 0, buildMs: Math.round(t1 - t0), glbMs: Math.round(t2 - t1) },
  });
  const glb = glbBytes.buffer.byteLength === glbBytes.byteLength && glbBytes.byteOffset === 0
    ? glbBytes.buffer
    : glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength);
  return { report, glb };
}

function analyze(message) {
  const input = asInput(message.bytes);
  const byteLength = typeof message.byteLength === 'number' && message.byteLength > 0 ? message.byteLength : input.byteLength;
  const t0 = performance.now();
  const model = SkpFile.fromBuffer(input).parse();
  const t1 = performance.now();
  const report = analyzeSkpModel(model, {
    byteLength,
    timings: { ...(message.timings || {}), parseMs: Math.round(t1 - t0) },
    triangles: message.triangles,
    boundsSize: message.boundsSize,
  });
  return { report };
}

self.addEventListener('message', (event) => {
  const message = event.data || {};
  if (typeof message.id !== 'number') return;
  try {
    if (message.type === 'preview') {
      const result = preview(message);
      // Transfer the freshly built GLB instead of cloning it. The caller's SKP
      // byte buffer is never transferred and remains available for auditing.
      self.postMessage({ id: message.id, type: 'result', ...result }, [result.glb]);
    } else if (message.type === 'analyze') self.postMessage({ id: message.id, type: 'result', ...analyze(message) });
    else self.postMessage({ id: message.id, type: 'error', message: `Unknown SKP worker task: ${String(message.type)}` });
  } catch (err) {
    self.postMessage({
      id: message.id,
      type: 'error',
      message: err && err.message ? err.message : String(err),
      stack: err && err.stack ? String(err.stack) : undefined,
    });
  }
});
