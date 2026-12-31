// End-to-end library export: Hew writes an ordinary SKP, then the library
// promotes Enscape.Asset instance links into component definitions. Tests use
// a fake Hew exporter backed by a real OpenSKP byte stream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVff as create, parseSkp } from 'openskp';
import { createEnscapeLibrary } from '../lib/enscape-library.mjs';

const CHAIR = '32f984d4-7b7c-4473-be2b-6e997a6e7d88';
const SOURCE = 'C:\\not-used-by-export';

function makeExportedSkp({ linked = true } = {}) {
  const builder = create();
  const def = builder.addComponentDefinition('代理｜椅子', (b) => {
    b.addFace([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]);
  }, { attributeDicts: [['hew', { built: 1 }]] });
  builder.addInstance(def, {
    translation: [5, 0, 0],
    attributeDicts: linked ? [['Enscape.Asset', { Id: CHAIR, Source: 'REMOTE' }]] : [['hew', { instance: 1 }]],
  });
  return Buffer.from(builder.toBytes());
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enscape export test '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function libraryWithExporter({ root, bytes = makeExportedSkp(), observed = [], callLog = [] }) {
  const runHew = async (method, params, options) => {
    callLog.push({ method, params, options });
    assert.equal(method, 'hew.doc.export');
    assert.equal(params.format, 'skp');
    await fs.promises.writeFile(params.path, bytes);
    return { format: 'skp' };
  };
  return { lib: createEnscapeLibrary({ libraryRoot: path.join(root, 'missing-library'), cacheDir: path.join(root, 'cache'), runHew, logger: { warn() {} } }), callLog, observed };
}

test('exportSkp writes a patched SKP, reports definitions, and cleans its temporary file', async (t) => {
  const dir = tempDir(t);
  const root = 'C:\\not-used-by-export';
  const callLog = [];
  const observed = [];
  const { lib } = libraryWithExporter({ root, callLog, observed });
  const target = path.join(dir, '验收 输出.skp');
  const abort = new AbortController();
  const result = await lib.exportSkp({ path: target, document: 'doc_7' }, { signal: abort.signal });
  assert.equal(result.ok, true);
  assert.equal(result.format, 'skp');
  assert.equal(result.path, target);
  assert.equal(result.bytes, fs.statSync(target).size);
  assert.equal(result.proxyDefinitionsPatched, 1);
  assert.equal(result.definitions.length, 1);
  assert.equal(result.definitions[0].assetId, CHAIR);
  assert.equal(result.definitions[0].source, 'REMOTE');
  assert.equal(callLog.length, 1);
  assert.equal(callLog[0].params.path.endsWith('.tmp.skp'), true);
  assert.equal(callLog[0].options.document, 'doc_7');
  assert.equal(callLog[0].options.signal, abort.signal);
  assert.equal(fs.existsSync(callLog[0].params.path), false);
  assert.deepEqual(fs.readdirSync(dir), ['验收 输出.skp']);
  const parsed = parseSkp(fs.readFileSync(target));
  const instance = parsed.root.instances[0];
  assert.deepEqual(parsed.definitions.get(instance.refIdx).attributeDictionaries['Enscape.Asset'], { Id: CHAIR, Source: 'REMOTE' });
});

test('exportSkp validates paths and refuses to replace an existing file by default', async (t) => {
  const dir = tempDir(t);
  const callLog = [];
  const { lib } = libraryWithExporter({ root: 'C:\\not-used', callLog });
  await assert.rejects(() => lib.exportSkp({}), { code: 'invalid_export_path' });
  await assert.rejects(() => lib.exportSkp({ path: 'relative\\out.skp' }), { code: 'invalid_export_path' });
  await assert.rejects(() => lib.exportSkp({ path: path.join(dir, 'out.glb') }), { code: 'invalid_export_path' });
  assert.equal(callLog.length, 0);

  const target = path.join(dir, '已存在.skp');
  fs.writeFileSync(target, 'keep me');
  await assert.rejects(() => lib.exportSkp({ path: target }), { code: 'export_file_exists' });
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep me');
  assert.equal(callLog.length, 0);

  const replaced = await lib.exportSkp({ path: target, overwrite: true });
  assert.equal(replaced.ok, true);
  assert.equal(replaced.proxyDefinitionsPatched, 1);
  assert.notEqual(fs.readFileSync(target, 'utf8'), 'keep me');
  assert.deepEqual(fs.readdirSync(dir), ['已存在.skp']);
});

test('exportSkp passes through unpatched SKP files when there are no Enscape links', async (t) => {
  const dir = tempDir(t);
  const input = makeExportedSkp({ linked: false });
  const callLog = [];
  const { lib } = libraryWithExporter({ root: 'C:\\not-used', bytes: input, callLog });
  const target = path.join(dir, 'plain.skp');
  const result = await lib.exportSkp({ path: target });
  assert.equal(result.proxyDefinitionsPatched, 0);
  assert.deepEqual(result.definitions, []);
  assert.equal(Buffer.compare(fs.readFileSync(target), input), 0);
  assert.equal(fs.existsSync(callLog[0].params.path), false);
});

test('a failed Hew export leaves no temporary or final SKP behind', async (t) => {
  const dir = tempDir(t);
  let tempSeen = null;
  const runHew = async (method, params) => {
    tempSeen = params.path;
    fs.writeFileSync(tempSeen, 'partial');
    throw Object.assign(new Error('Hew 无法导出该文档'), { code: 'hew_refused' });
  };
  const lib = createEnscapeLibrary({ libraryRoot: path.join(dir, 'missing'), cacheDir: path.join(dir, 'cache'), runHew, logger: { warn() {} } });
  const target = path.join(dir, 'failure.skp');
  await assert.rejects(() => lib.exportSkp({ path: target }), { code: 'hew_refused' });
  assert.equal(fs.existsSync(tempSeen), false);
  assert.equal(fs.existsSync(target), false);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes('failure')), []);
});
