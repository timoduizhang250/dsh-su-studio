// Exercises the shipped classic worker bundle (not the TypeScript source) in a
// minimal worker-shaped VM: preview returns a transferable GLB and quick audit
// without consuming the caller's bytes, and the explicit audit returns the full
// structural report. This guards the asset path used by the sidebar viewer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const WORKER = fileURLToPath(new URL('../lib/skp-worker.js', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/benchmark/hew/Tidewatch_Cottage.skp', import.meta.url));

function loadWorker() {
  const messages = [];
  let listener = null;
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setImmediate,
    queueMicrotask,
    performance,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    atob,
    btoa,
    structuredClone,
    AbortController,
    AbortSignal,
    EventTarget,
    Event,
    CustomEvent,
    Uint8Array,
    Uint8ClampedArray,
    Uint16Array,
    Uint32Array,
    Int8Array,
    Int16Array,
    Int32Array,
    Float32Array,
    Float64Array,
    ArrayBuffer,
    DataView,
    crypto: globalThis.crypto,
    navigator: { userAgent: 'dsh-su-studio-test' },
    addEventListener(type, fn) {
      if (type === 'message') listener = fn;
    },
    postMessage(message, transfer) {
      messages.push({ message, transfer });
    },
  };
  sandbox.self = sandbox;
  vm.runInNewContext(readFileSync(WORKER, 'utf8'), sandbox, { filename: 'lib/skp-worker.js' });
  assert.equal(typeof listener, 'function', 'worker registered its message listener');
  return { deliver: (data) => listener({ data }), messages };
}

test('shipped worker bundle is packaged as a classic script', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.files.includes('lib/skp-worker.js'));
  assert.equal(pkg.scripts.build, 'node build.mjs');
  const code = readFileSync(WORKER, 'utf8');
  assert.match(code, /self\.addEventListener\("message"/);
  assert.ok(code.length > 100_000, 'worker includes the OpenSKP kernel instead of loading it at runtime');
});

test('preview message returns an instanced GLB plus quick report without mutating input bytes', () => {
  const original = readFileSync(FIXTURE);
  const input = Uint8Array.from(original);
  const worker = loadWorker();

  worker.deliver({ id: 1, type: 'preview', bytes: input, byteLength: input.byteLength });
  assert.equal(worker.messages.length, 1);
  const { message, transfer } = worker.messages[0];
  assert.equal(message.id, 1);
  assert.equal(message.type, 'result');
  assert.ok(message.glb instanceof ArrayBuffer);
  assert.ok(message.glb.byteLength > 1000);
  const view = new DataView(message.glb);
  assert.equal(view.getUint32(0, true), 0x46546c67, 'binary glTF magic');
  assert.equal(view.getUint32(4, true), 2, 'glTF version 2');
  assert.equal(view.getUint32(8, true), message.glb.byteLength, 'GLB header length');
  assert.equal(transfer.length, 1);
  assert.equal(transfer[0], message.glb, 'GLB buffer is transferred instead of cloned');

  assert.equal(message.report.quick, true);
  assert.equal(message.report.counts.placedInstances, 43);
  assert.equal(message.report.counts.triangles, 2256);
  assert.equal(message.report.counts.materials, 7);
  assert.equal(message.report.file.bytes, input.byteLength);
  assert.equal(message.report.timings.parseMs, 0);
  assert.equal(message.report.timings.buildMs >= 0, true);
  assert.equal(message.report.timings.glbMs >= 0, true);
  assert.equal(Buffer.compare(Buffer.from(input), original), 0, 'input remains intact for the full audit');
});

test('analyze message performs the full parse in the worker and preserves quick timings', () => {
  const input = Uint8Array.from(readFileSync(FIXTURE));
  const worker = loadWorker();
  worker.deliver({ id: 1, type: 'preview', bytes: input, byteLength: input.byteLength });
  const quick = worker.messages[0].message.report;

  worker.deliver({
    id: 2,
    type: 'analyze',
    bytes: input,
    byteLength: input.byteLength,
    timings: quick.timings,
    triangles: quick.counts.triangles,
    boundsSize: quick.file.boundsSize,
  });
  assert.equal(worker.messages.length, 2);
  const { message } = worker.messages[1];
  assert.equal(message.id, 2);
  assert.equal(message.type, 'result');
  assert.ok(!message.report.quick);
  assert.equal(message.report.counts.placedInstances, 43);
  assert.equal(message.report.counts.groups, 27);
  assert.equal(message.report.counts.components, 1);
  assert.equal(message.report.counts.triangles, 2256);
  assert.equal(message.report.checks.length, 8);
  assert.equal(message.report.warnCount, 2);
  assert.equal(typeof message.report.timings.parseMs, 'number');
  assert.ok(message.report.timings.parseMs >= 0);
});

test('worker ignores messages without an id and reports unsupported task types', () => {
  const worker = loadWorker();
  worker.deliver({ type: 'preview', bytes: new Uint8Array(1) });
  assert.equal(worker.messages.length, 0);
  worker.deliver({ id: 9, type: 'optimize-everything' });
  assert.equal(worker.messages.length, 1);
  assert.equal(worker.messages[0].message.id, 9);
  assert.equal(worker.messages[0].message.type, 'error');
  assert.match(worker.messages[0].message.message, /Unknown SKP worker task/);
});
