/**
 * Make Hew's SketchUp export understandable to Enscape.
 *
 * Enscape stores the live-asset pointer on a component *definition*:
 *   Enscape.Asset = { Id = "<asset uuid>", Source = "REMOTE" | "LOCAL" }
 * Hew can expose an object's attributes as an instance dictionary, but its SKP
 * writer puts those attributes on the instance, while Enscape's SketchUp
 * integration reads the definition.  This module copies the pointer to the
 * referenced definition in the exported VFF stream. Geometry and all other
 * attributes are left untouched; the input bytes are never modified in place.
 */
import { checkIntegrity, createVff, parseSkp } from 'openskp';

export const ENSCAPE_ASSET_NAMESPACE = 'Enscape.Asset';
const SOURCES = new Set(['REMOTE', 'LOCAL']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Numeric VFF tags used between a definition record and its attribute list.
// Kept local so a change in OpenSKP's encoder cannot silently change what we
// patch: the decoded result is re-parsed and checked before it is returned.
const TAG = Object.freeze({
  definitionSection: 505,
  definition: 5500,
  definitionContainer: 5000,
  drawing: 2000,
  entityBase: 1500,
  attributes: 1501,
  attributeList: 14001,
  attributeSet: 14002,
  attributeDictionary: 14003,
  attributeEmpty: 14000,
  attributeName: 14004,
  attributeEntries: 14005,
  attributeKey: 14006,
  attributeTrailer: 14007,
  typedValue: 14500,
  stringValue: 14509,
});
const CONTAINER_TAGS = new Set([
  TAG.definitionContainer, TAG.drawing, TAG.entityBase, TAG.attributes,
  TAG.attributeList, TAG.attributeSet, TAG.attributeDictionary,
]);

function decodeVff(buffer) {
  const nodes = [];
  let position = 0;
  while (position < buffer.length) {
    if (buffer.length - position < 6) throw new Error('VFF 记录在头部被截断');
    const tag = buffer.readUInt16LE(position);
    const length = buffer.readUInt32LE(position + 2);
    const start = position + 6;
    const end = start + length;
    if (end > buffer.length) throw new Error(`VFF 记录 ${tag} 超出缓冲区`);
    const body = buffer.subarray(start, end);
    nodes.push(CONTAINER_TAGS.has(tag) ? { tag, children: decodeVff(body) } : { tag, raw: body });
    position = end;
  }
  return nodes;
}

function encodeVff(nodes) {
  return Buffer.concat(nodes.map((node) => {
    const body = node.children ? encodeVff(node.children) : node.raw;
    const header = Buffer.alloc(6);
    header.writeUInt16LE(node.tag, 0);
    header.writeUInt32LE(body.length, 2);
    return Buffer.concat([header, body]);
  }));
}

function definitionAssetDictionary(name, { id, source }) {
  return {
    tag: TAG.attributeDictionary,
    children: [
      { tag: TAG.attributeEmpty, raw: Buffer.alloc(0) },
      { tag: TAG.attributeName, raw: Buffer.from(name, 'utf8') },
      {
        tag: TAG.attributeEntries,
        children: [
          { tag: TAG.attributeKey, raw: Buffer.from('Id', 'utf8') },
          { tag: TAG.typedValue, children: [{ tag: TAG.stringValue, raw: Buffer.from(id, 'utf8') }] },
          { tag: TAG.attributeKey, raw: Buffer.from('Source', 'utf8') },
          { tag: TAG.typedValue, children: [{ tag: TAG.stringValue, raw: Buffer.from(source, 'utf8') }] },
        ],
      },
      { tag: TAG.attributeTrailer, raw: Buffer.alloc(4) },
    ],
  };
}

function definedAssets(instances) {
  const assets = new Map();
  for (const instance of Array.isArray(instances) ? instances : []) {
    const dictionary = instance?.attributeDictionaries?.[ENSCAPE_ASSET_NAMESPACE];
    if (!dictionary || typeof dictionary !== 'object') continue;
    const id = String(dictionary.Id ?? '').trim().toLowerCase();
    const source = String(dictionary.Source ?? '').trim().toUpperCase();
    const refId = instance.refIdx;
    if (!refId || !UUID_RE.test(id) || !SOURCES.has(source)) continue;
    if (!assets.has(refId)) assets.set(refId, { id, source, instances: [] });
    assets.get(refId).instances.push(instance.name || String(instance.id ?? ''));
  }
  return assets;
}

/**
 * Return a patched copy of a Hew-exported SKP.
 * @param {Buffer|Uint8Array} input
 * @returns {{bytes:Buffer, patched:number, definitions:Array<{definitionId:number,name:string,assetId:string,source:string}>}}
 */
export function patchEnscapeAssetDefinitions(input) {
  const original = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const parsed = parseSkp(original);
  const assets = definedAssets(parsed.root?.instances);
  const definitions = [];
  if (assets.size === 0) return { bytes: original, patched: 0, definitions };

  const builder = createVff(original);
  const template = builder._template;
  const definitionSection = template?.document?.children?.find((child) => child.tag === TAG.definitionSection);
  const definitionList = definitionSection?.children
    ?.find((child) => child.tag === 6000)?.children
    ?.find((child) => child.tag === 6001);
  const rawDefinitions = definitionList?.children?.filter((child) => child.tag === TAG.definition) || [];
  if (!definitionList || !Array.isArray(template.definitions) || rawDefinitions.length !== template.definitions.length) {
    throw Object.assign(new Error('Hew 导出的 SKP 结构不受此版本 Enscape 属性补丁支持'), { code: 'unsupported_skp_structure' });
  }

  for (let index = 0; index < template.definitions.length; index++) {
    const definition = template.definitions[index];
    const asset = assets.get(definition.id);
    if (!asset) continue;
    const record = rawDefinitions[index];
    if (!Buffer.isBuffer(record.payload) && !(record.payload instanceof Uint8Array)) {
      throw Object.assign(new Error(`组件定义 ${definition.id} 没有可解码的 VFF 数据`), { code: 'unsupported_skp_structure' });
    }
    const tree = decodeVff(Buffer.from(record.payload));
    const container = tree.find((node) => node.tag === TAG.definitionContainer);
    if (!container?.children) throw new Error(`组件定义 ${definition.id} 缺少定义容器`);

    let drawing = container.children.find((node) => node.tag === TAG.drawing);
    if (!drawing?.children) {
      drawing = { tag: TAG.drawing, children: [] };
      container.children.push(drawing);
    }
    let base = drawing.children.find((node) => node.tag === TAG.entityBase);
    if (!base?.children) {
      base = { tag: TAG.entityBase, children: [] };
      drawing.children.push(base);
    }
    let attributes = base.children.find((node) => node.tag === TAG.attributes);
    if (!attributes?.children) {
      attributes = { tag: TAG.attributes, children: [] };
      base.children.push(attributes);
    }
    let list = attributes.children.find((node) => node.tag === TAG.attributeList);
    if (!list?.children) {
      list = { tag: TAG.attributeList, children: [] };
      attributes.children.push(list);
    }
    let set = list.children.find((node) => node.tag === TAG.attributeSet);
    if (!set?.children) {
      set = { tag: TAG.attributeSet, children: [] };
      list.children.push(set);
    }
    const dictionary = definitionAssetDictionary(ENSCAPE_ASSET_NAMESPACE, asset);
    const existing = set.children.findIndex((node) => node.tag === TAG.attributeDictionary
      && Array.isArray(node.children)
      && node.children.some((child) => child.tag === TAG.attributeName
        && Buffer.from(child.raw || []).toString('utf8') === ENSCAPE_ASSET_NAMESPACE));
    if (existing >= 0) set.children[existing] = dictionary;
    else set.children.push(dictionary);
    record.payload = encodeVff(tree);
    definitions.push({ definitionId: definition.id, name: definition.name, assetId: asset.id, source: asset.source });
  }

  if (definitions.length === 0) return { bytes: original, patched: 0, definitions };
  const bytes = Buffer.from(builder.toBytes());
  if (!checkIntegrity(bytes)) {
    throw Object.assign(new Error('Enscape 属性补丁后的 SKP 校验失败'), { code: 'skp_integrity_failed' });
  }
  // Verify the actual emitted bytes rather than trusting the writer's template.
  const emitted = parseSkp(bytes);
  for (const patched of definitions) {
    const dictionary = emitted.definitions?.get?.(patched.definitionId)?.attributeDictionaries?.[ENSCAPE_ASSET_NAMESPACE];
    if (dictionary?.Id !== patched.assetId || dictionary?.Source !== patched.source) {
      throw Object.assign(new Error(`Enscape 属性补丁未写入组件定义 ${patched.definitionId}`), { code: 'skp_patch_verification_failed' });
    }
  }
  return { bytes, patched: definitions.length, definitions };
}
