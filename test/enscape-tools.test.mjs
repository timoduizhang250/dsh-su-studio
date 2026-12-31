// Host-tool registration for the offline Enscape proxy catalog. All tests use
// an in-memory library; no Hew process or real library is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENSCAPE_TOOL_NAMES,
  registerEnscapeTools,
} from '../lib/enscape-tools.mjs';

function setup(t, overrides = {}) {
  const definitions = [];
  const disposed = [];
  const calls = [];
  const tools = {
    register(definition) {
      definitions.push(definition);
      return () => disposed.push(definition.name);
    },
  };
  const library = {
    status: async () => ({ ok: true, indexed: 3095 }),
    search: async (args) => {
      calls.push({ fn: 'search', args });
      return { total: 1, items: [{ assetId: 'a' }] };
    },
    getAsset: async (assetId) => {
      calls.push({ fn: 'getAsset', args: assetId });
      return null;
    },
    insertProxy: async (args, options) => {
      calls.push({ fn: 'insertProxy', args, options });
      return { ok: true, proxyObjectId: 'obj_1' };
    },
    exportSkp: async (args, options) => {
      calls.push({ fn: 'exportSkp', args, options });
      return { ok: true, path: 'C:\\tmp\\out.skp', proxyDefinitionsPatched: 1 };
    },
    ...overrides,
  };
  const dispose = registerEnscapeTools(tools, library, { logger: { warn() {} } });
  t.after(() => dispose());
  const tool = (key) => definitions.find((definition) => definition.name === ENSCAPE_TOOL_NAMES[key]);
  return { definitions, disposed, calls, dispose, tool };
}

test('registers five uniquely named agent tools with rendered JSON output', (t) => {
  const { definitions, disposed, tool, dispose } = setup(t);
  assert.deepEqual(definitions.map((d) => d.name), Object.values(ENSCAPE_TOOL_NAMES));
  assert.equal(new Set(definitions.map((d) => d.name)).size, 5);
  for (const definition of definitions) {
    assert.equal(typeof definition.description, 'string');
    assert.ok(definition.description.length > 20);
    assert.equal(definition.parameters.type, 'object');
    assert.equal(definition.output.schema.type, 'object');
    assert.equal(typeof definition.execute, 'function');
    assert.equal(typeof definition.isConcurrencySafe, 'function');
    const rendered = definition.output.render({}, { ok: true, n: 1 });
    assert.equal(rendered.length, 1);
    assert.equal(rendered[0].type, 'text');
    assert.deepEqual(JSON.parse(rendered[0].text), { ok: true, n: 1 });
  }
  assert.equal(tool('search').isConcurrencySafe(), true);
  assert.equal(tool('insert').isConcurrencySafe(), false);
  assert.equal(tool('export').isConcurrencySafe(), false);
  dispose();
  assert.deepEqual(disposed.sort(), Object.values(ENSCAPE_TOOL_NAMES).sort());
  dispose();
  assert.equal(disposed.length, 5);
});

test('status, search and get tools forward results and report missing assets', async (t) => {
  const { tool, calls } = setup(t);
  assert.deepEqual(await tool('status').execute({}), { ok: true, indexed: 3095 });
  assert.deepEqual(await tool('search').execute({ query: '椅子', limit: 3 }), { ok: true, total: 1, items: [{ assetId: 'a' }] });
  assert.deepEqual(calls.at(-1), { fn: 'search', args: { query: '椅子', limit: 3 } });
  assert.deepEqual(await tool('get').execute({ assetId: 'missing-id' }), {
    ok: false,
    error: { code: 'unknown_asset', message: '资源库中没有这个 assetId：missing-id' },
  });
  assert.deepEqual(calls.at(-1), { fn: 'getAsset', args: 'missing-id' });
});

test('get returns the asset when present', async (t) => {
  const { tool } = setup(t, { getAsset: async () => ({ assetId: 'x', previewPath: 'C:\\tmp\\x.jpg' }) });
  assert.deepEqual(await tool('get').execute({ assetId: 'x' }), { ok: true, asset: { assetId: 'x', previewPath: 'C:\\tmp\\x.jpg' } });
});

test('insert defaults zoom to true, forwards document and abort signal', async (t) => {
  const { tool, calls } = setup(t);
  const abort = new AbortController();
  assert.deepEqual(await tool('insert').execute({ assetId: 'asset-1', position: [1, 2, 0], rotationDeg: 45 }, { signal: abort.signal }), { ok: true, proxyObjectId: 'obj_1' });
  const call = calls.at(-1);
  assert.equal(call.fn, 'insertProxy');
  assert.deepEqual(call.args, { assetId: 'asset-1', position: [1, 2, 0], rotationDeg: 45, zoom: true });
  assert.equal(call.options.signal, abort.signal);
  await tool('insert').execute({ assetId: 'asset-2', zoom: false, document: 'doc_2' });
  assert.equal(calls.at(-1).args.zoom, false);
  assert.equal(calls.at(-1).args.document, 'doc_2');
});

test('library exceptions become structured tool failures instead of throws', async (t) => {
  const { tool } = setup(t, {
    search: async () => { throw Object.assign(new Error('索引构建失败'), { code: 'index_failed' }); },
    insertProxy: async () => { throw Object.assign(new Error('Hew 拒绝：no such document'), { code: 'hew_refused' }); },
    exportSkp: async () => { throw Object.assign(new Error('目标文件已存在'), { code: 'export_file_exists' }); },
    status: async () => { throw new Error('unexpected'); },
  });
  assert.deepEqual(await tool('search').execute({}), { ok: false, error: { code: 'index_failed', message: '索引构建失败' } });
  assert.deepEqual(await tool('insert').execute({ assetId: 'x' }), { ok: false, error: { code: 'hew_refused', message: 'Hew 拒绝：no such document' } });
  assert.deepEqual(await tool('export').execute({ path: 'C:\\out.skp' }), { ok: false, error: { code: 'export_file_exists', message: '目标文件已存在' } });
  assert.deepEqual(await tool('status').execute({}), { ok: false, error: { code: 'tool_failed', message: 'unexpected' } });
});

test('export forwards path, overwrite, document and abort signal to the library', async (t) => {
  const { tool, calls } = setup(t);
  const abort = new AbortController();
  assert.deepEqual(
    await tool('export').execute({ path: 'C:\\out\\model.skp', overwrite: true, document: 'doc_9' }, { signal: abort.signal }),
    { ok: true, path: 'C:\\tmp\\out.skp', proxyDefinitionsPatched: 1 },
  );
  const call = calls.at(-1);
  assert.equal(call.fn, 'exportSkp');
  assert.deepEqual(call.args, { path: 'C:\\out\\model.skp', overwrite: true, document: 'doc_9' });
  assert.equal(call.options.signal, abort.signal);
  assert.equal(tool('export').parameters.required.includes('path'), true);
  assert.equal(tool('export').timeoutMs, 180000);
});

test('library status failures and missing tools service are handled cleanly', async (t) => {
  const warnings = [];
  const { tool } = setup(t, { status: async () => ({ ok: false, code: 'library_not_found', message: '找不到' }) });
  assert.deepEqual(await tool('status').execute({}), { ok: false, code: 'library_not_found', message: '找不到' });
  const dispose = registerEnscapeTools(null, {}, { logger: { warn: (m) => warnings.push(m) } });
  assert.equal(typeof dispose, 'function');
  dispose();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /unavailable/);
});

test('partial registration failure rolls back already registered tools', () => {
  const disposed = [];
  let count = 0;
  const tools = {
    register() {
      count++;
      if (count === 3) throw new Error('register failed');
      const id = count;
      return () => disposed.push(id);
    },
  };
  assert.throws(() => registerEnscapeTools(tools, {}, { logger: { warn() {} } }), /register failed/);
  assert.equal(count, 3);
  assert.equal(disposed.length, 2);
  assert.equal(disposed.every((value) => value < 3), true);
});
