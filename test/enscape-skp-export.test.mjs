// The Enscape live-asset link is read from the component definition. Hew
// writes an object's attributes on the placed instance, so export promotes the
// pointer into the referenced definition in the VFF stream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVff as create, parseSkp } from 'openskp';
import { ENSCAPE_ASSET_NAMESPACE, patchEnscapeAssetDefinitions } from '../lib/enscape-skp-export.mjs';

const CHAIR = '32f984d4-7b7c-4473-be2b-6e997a6e7d88';
const TABLE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeExport({ instances, definitionAttrs = [['hew', { built: 1 }]] } = {}) {
  const builder = create();
  const chair = builder.addComponentDefinition('代理｜椅子', (def) => {
    def.addFace([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]);
  }, { attributeDicts: definitionAttrs });
  const table = builder.addComponentDefinition('普通桌子', (def) => {
    def.addFace([[0, 0, 0], [20, 0, 0], [20, 10, 0], [0, 10, 0]]);
  }, { attributeDicts: definitionAttrs });
  for (const instance of instances ?? [
    { def: chair, translation: [0, 0, 0], attributeDicts: [[ENSCAPE_ASSET_NAMESPACE, { Id: CHAIR, Source: 'REMOTE' }]] },
    { def: table, translation: [20, 0, 0], attributeDicts: [['enscape', { proxy: 1 }]] },
  ]) {
    builder.addInstance(instance.def, { translation: instance.translation, attributeDicts: instance.attributeDicts });
  }
  return Buffer.from(builder.toBytes());
}

function definitionFor(parsed, refIdx) {
  return parsed.definitions.get(refIdx);
}

test('promotes valid instance-level Enscape.Asset links to their definitions and keeps other attributes', () => {
  const original = makeExport();
  const before = parseSkp(original);
  assert.equal(before.root.instances.length, 2);
  assert.equal(definitionFor(before, before.root.instances[0].refIdx).attributeDictionaries[ENSCAPE_ASSET_NAMESPACE], undefined);

  const result = patchEnscapeAssetDefinitions(original);
  assert.equal(result.patched, 1);
  assert.equal(result.bytes.equals(original), false);
  assert.deepEqual(result.definitions, [{ definitionId: before.root.instances[0].refIdx, name: '代理｜椅子', assetId: CHAIR, source: 'REMOTE' }]);

  const parsed = parseSkp(result.bytes);
  const chairInstance = parsed.root.instances.find((instance) => instance.name === '代理｜椅子');
  assert.ok(chairInstance);
  const chairDefinition = definitionFor(parsed, chairInstance.refIdx);
  assert.equal(chairDefinition.attributeDictionaries[ENSCAPE_ASSET_NAMESPACE].Id, CHAIR);
  assert.equal(chairDefinition.attributeDictionaries[ENSCAPE_ASSET_NAMESPACE].Source, 'REMOTE');
  assert.equal(chairDefinition.attributeDictionaries.hew.built, 1);
  // The instance dictionary may remain; Enscape reads the definition copy.
  assert.equal(chairInstance.attributeDictionaries[ENSCAPE_ASSET_NAMESPACE].Id, CHAIR);
  assert.equal(chairInstance.attributeDictionaries.enscape, undefined);
  // An unrelated, non-Enscape instance is untouched.
  const plain = parsed.root.instances.find((instance) => instance.name === '普通桌子');
  assert.ok(plain);
  assert.equal(definitionFor(parsed, plain.refIdx).attributeDictionaries[ENSCAPE_ASSET_NAMESPACE], undefined);
  assert.equal(definitionFor(parsed, plain.refIdx).attributeDictionaries.hew.built, 1);
});

test('replaces an existing definition Enscape.Asset dictionary with the instance-authored link', () => {
  const original = makeExport({ definitionAttrs: [['Enscape.Asset', { Id: TABLE, Source: 'LOCAL' }], ['hew', { built: 1 }]] });
  const result = patchEnscapeAssetDefinitions(original);
  assert.equal(result.patched, 1);
  const parsed = parseSkp(result.bytes);
  const instance = parsed.root.instances.find((item) => item.name === '代理｜椅子');
  assert.deepEqual(definitionFor(parsed, instance.refIdx).attributeDictionaries[ENSCAPE_ASSET_NAMESPACE], { Id: CHAIR, Source: 'REMOTE' });
  assert.equal(definitionFor(parsed, instance.refIdx).attributeDictionaries.hew.built, 1);
});

test('normalizes case and shares one definition among several instances with the same link', () => {
  const builder = create();
  const def = builder.addComponentDefinition('共享定义', (b) => b.addFace([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]));
  for (const x of [0, 20]) {
    builder.addInstance(def, { translation: [x, 0, 0], attributeDicts: [[ENSCAPE_ASSET_NAMESPACE, { Id: CHAIR.toUpperCase(), Source: 'remote' }]] });
  }
  const result = patchEnscapeAssetDefinitions(Buffer.from(builder.toBytes()));
  assert.equal(result.patched, 1);
  assert.equal(result.definitions.length, 1);
  assert.equal(result.definitions[0].assetId, CHAIR);
  assert.equal(result.definitions[0].source, 'REMOTE');
  assert.equal(result.definitions[0].instances?.length ?? 0, 0);
});

test('returns the identical buffer when no valid Enscape.Asset link exists', () => {
  const builder = create();
  const def = builder.addComponentDefinition('普通组件', (b) => b.addFace([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]));
  builder.addInstance(def);
  builder.addInstance(def, { attributeDicts: [[ENSCAPE_ASSET_NAMESPACE, { Id: 'not-a-uuid', Source: 'REMOTE' }]] });
  builder.addInstance(def, { attributeDicts: [[ENSCAPE_ASSET_NAMESPACE, { Id: CHAIR, Source: 'OTHER' }]] });
  const original = Buffer.from(builder.toBytes());
  const result = patchEnscapeAssetDefinitions(original);
  assert.equal(result.patched, 0);
  assert.equal(result.bytes, original);
  assert.deepEqual(result.definitions, []);
});

test('patched bytes still pass structural integrity checks and can be patched again', () => {
  const once = patchEnscapeAssetDefinitions(makeExport());
  assert.equal(once.patched, 1);
  const twice = patchEnscapeAssetDefinitions(once.bytes);
  assert.equal(twice.patched, 1);
  assert.deepEqual(twice.definitions, once.definitions);
});
