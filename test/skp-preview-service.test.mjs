// Exercises the keyless host-side preview service without running the heavy
// OpenSKP worker: job coalescing, canonical cache identity, manifest checks,
// cache reuse and cleanup all remain the production code paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSkpPreviewService } from '../lib/skp-preview-service.mjs';

const silent = { info() {}, warn() {} };

async function waitForState(service, sourcePath, expected, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = service.status(sourcePath);
    if (last.state === expected) return last;
    if (last.state === 'error') assert.fail(`service failed: ${last.error}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`timed out waiting for ${expected}; last=${JSON.stringify(last)}`);
}

test('preview service coalesces work, canonicalizes junctions, and reuses the manifest-backed cache', { timeout: 15000 }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'skp-preview-service-'));
  const sourceDir = path.join(root, 'models');
  const linkDir = path.join(root, 'linked-models');
  const cacheDir = path.join(root, 'cache');
  await mkdir(sourceDir);
  const source = path.join(sourceDir, 'sample.skp');
  await writeFile(source, Buffer.alloc(128, 0x51));
  if (process.platform === 'win32') await fs.promises.symlink(sourceDir, linkDir, 'junction');
  else await fs.promises.symlink(sourceDir, linkDir, 'dir');
  const aliasedSource = path.join(linkDir, 'sample.skp');

  // A tiny stand-in for skp-preview-worker.mjs. It speaks the same IPC and
  // writes the same pair of files, so the service under test is unmodified.
  const worker = path.join(root, 'fake-worker.mjs');
  await writeFile(worker, [
    "import fs from 'node:fs';",
    'const [, , source, output, manifestPath, quality, textureMax] = process.argv;',
    "process.send?.({ type: 'progress', stage: 'parse', ratio: 0.5, detail: 'half' });",
    "await new Promise((resolve) => setTimeout(resolve, 180));",
    "const glb = Buffer.concat([Buffer.from('glTF'), Buffer.alloc(12, 0x5a)]);",
    'fs.writeFileSync(output, glb);',
    'const fast = quality === "fast";',
    'fs.writeFileSync(manifestPath, JSON.stringify({ version: 3, sourceBytes: fs.statSync(source).size, previewBytes: glb.length, elapsedMs: 42, buildMs: 20, textureMax: fast ? Number(textureMax) : null, trianglesBefore: 100, trianglesAfter: fast ? 50 : 100, uniqueTrianglesBefore: 10, uniqueTrianglesAfter: fast ? 5 : 10, resourcesSimplified: fast ? 2 : 0, nodesBefore: 20, nodesAfter: 4, instancedNodes: 3, meshes: 4, materials: 1, textures: 1, texturesCompressed: fast ? 1 : 0, texturesPreserved: fast ? 0 : 1, textureBytesBefore: 100, textureBytesAfter: fast ? 10 : 100, quality: fast ? "fast-preview" : "precision" }));',
    "process.send?.({ type: 'done', elapsedMs: 42 });",
  ].join('\n'));

  const service = createSkpPreviewService({ cacheDir, workerPath: worker, logger: silent, textureMax: 384 });
  t.after(async () => {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  });

  const missing = service.status(source);
  assert.equal(missing.state, 'missing');
  const invalid = service.prepare(path.join(root, 'note.txt'));
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /\.skp/);

  const first = service.prepare(source);
  assert.equal(first.ok, true);
  assert.ok(first.state === 'queued' || first.state === 'running');
  assert.match(first.key, /^[a-f0-9]{64}$/);

  // A workspace junction pointing at the same folder must resolve to the very
  // same job and cache key instead of generating a duplicate 100+ MB GLB.
  const second = service.prepare(aliasedSource);
  assert.equal(second.key, first.key);
  assert.ok(second.state === 'queued' || second.state === 'running');

  const ready = await waitForState(service, aliasedSource, 'ready');
  assert.equal(ready.key, first.key);
  assert.equal(ready.meta.previewBytes, 16);
  assert.equal(service.quality, 'precision');
  assert.equal(service.textureMax, null, 'explicit textureMax must not enable lossy work in precision mode');
  assert.equal(ready.meta.quality, 'precision');
  assert.equal(ready.meta.textureMax, null);
  assert.equal(ready.meta.trianglesBefore, 100);
  assert.equal(ready.meta.trianglesAfter, 100);
  assert.equal(ready.meta.texturesCompressed, 0);
  assert.equal(ready.meta.texturesPreserved, 1);
  assert.equal(ready.meta.elapsedMs, 42);

  const cached = service.previewPath(first.key);
  assert.equal(cached.bytes, 16);
  assert.deepEqual(await readFile(cached.path), Buffer.concat([Buffer.from('glTF'), Buffer.alloc(12, 0x5a)]));
  assert.equal(service.previewPath('../../outside'), null);
  assert.equal(service.previewPath('0'.repeat(64)), null);

  // A fresh service instance (a plugin reload) sees the cache without
  // spawning the worker at all.
  const reloaded = createSkpPreviewService({ cacheDir, workerPath: path.join(root, 'does-not-exist.mjs'), logger: silent });
  try {
    const fromCache = reloaded.prepare(aliasedSource);
    assert.equal(fromCache.state, 'ready');
    assert.equal(fromCache.key, first.key);
    assert.equal(fromCache.meta.previewBytes, 16);
  } finally {
    reloaded.dispose();
  }

  // Fast preview stays available, but is a separate explicit quality with its
  // own cache entry; it can never satisfy a precision request.
  const fast = createSkpPreviewService({ cacheDir, workerPath: worker, logger: silent, quality: 'fast', textureMax: 384 });
  try {
    const startedFast = fast.prepare(source);
    assert.equal(startedFast.ok, true);
    assert.notEqual(startedFast.key, first.key);
    const fastReady = await waitForState(fast, source, 'ready');
    assert.equal(fast.quality, 'fast');
    assert.equal(fastReady.meta.quality, 'fast-preview');
    assert.equal(fastReady.meta.textureMax, 384);
    assert.equal(fastReady.meta.trianglesAfter, 50);
    assert.equal(fastReady.meta.texturesCompressed, 1);
  } finally {
    fast.dispose();
  }
});
