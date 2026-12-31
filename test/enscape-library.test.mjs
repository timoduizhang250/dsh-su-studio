// Offline Enscape catalog: readable metadata/preview/bounds become a searchable
// proxy catalog. Fixtures live in a temp folder; the real E: library is not
// touched by these tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  buildOutlineStl,
  computeGltfBounds,
  createEnscapeLibrary,
  decodeOutlineMesh,
  rankAssets,
  representativeColor,
  validatePlacement,
} from '../lib/enscape-library.mjs';

const FURNITURE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PLANTS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CHAIR = '11111111-1111-4111-8111-111111111111';
const BUSH = '22222222-2222-4222-8222-222222222222';
const TABLE = '33333333-3333-4333-8333-333333333333';

function writeJson(file, value, bom = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${bom ? '\ufeff' : ''}${JSON.stringify(value)}`, 'utf8');
}

function boxOutline(width, height, depth) {
  const x = width / 2;
  const z = depth / 2;
  const points = [
    [-x, 0, -z], [x, 0, -z], [x, 0, z], [-x, 0, z],
    [-x, height, -z], [x, height, -z], [x, height, z], [-x, height, z],
  ];
  const triangles = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
    [3, 2, 6], [3, 6, 7], [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5], [0, 3, 7], [0, 7, 4],
  ];
  const pointBytes = Buffer.alloc(0x9e + points.length * 21 + 16);
  pointBytes.writeInt32LE(points.length, 0x60);
  points.forEach((point, index) => {
    const offset = 0x9e + index * 21;
    point.forEach((value, axis) => pointBytes.writeFloatLE(value, offset + axis * 4));
  });
  const flat = triangles.flat();
  const indexBytes = Buffer.alloc(0x1b + flat.length * 4 + 16);
  indexBytes.writeInt32LE(flat.length, 0x16);
  flat.forEach((value, index) => indexBytes.writeInt32LE(value, 0x1b + index * 4));
  return {
    Points: pointBytes.toString('base64'),
    TriangleIndices: indexBytes.toString('base64'),
  };
}

function writeAsset(root, id, { name, description, category, tags, revision = 0, preview, gltf, outline }) {
  writeJson(path.join(root, id, `${id}.json`), {
    Id: id,
    Revision: revision,
    Name: name,
    Description: description,
    Category: category,
    Tags: tags,
    Outline: outline || { Points: 'ignored', TriangleIndices: 'ignored' },
    Language: 'zh-CN',
    PreviewImage: preview,
    ContentProvider: 0,
  }, true);
  const folder = path.join(root, id, id);
  fs.mkdirSync(folder, { recursive: true });
  writeJson(path.join(folder, `${id}.gltf`), gltf, true);
  // A physical simplification with unrelated bounds must never drive the proxy.
  writeJson(path.join(folder, `${id}_phys.gltf`), {
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [-999, -999, -999], max: [999, 999, 999] }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  });
}

function scaledBoxGltf(scale = 0.01) {
  return {
    nodes: [
      { name: 'root', children: [1], matrix: [scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, 1] },
      { name: 'mesh', mesh: 0 },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [-50, 0, -25], max: [50, 100, 25] }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
}

async function makeFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enscape proxy fixture '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'library');
  const cache = path.join(dir, 'cache');
  fs.mkdirSync(root, { recursive: true });
  const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 205, g: 35, b: 30 } } }).jpeg().toBuffer();
  const png = await sharp({ create: { width: 12, height: 12, channels: 4, background: { r: 30, g: 160, b: 55, alpha: 1 } } }).png().toBuffer();
  writeJson(path.join(root, 'assetCategories.json'), [
    { Id: FURNITURE, Name: '家具', Assets: [CHAIR, TABLE] },
    { Id: PLANTS, Name: '植物', Assets: [BUSH] },
  ], true);
  writeJson(path.join(root, 'Categories.json'), {
    Furniture: { Id: FURNITURE, EnglishName: 'Furniture' },
    Vegetation: { Id: PLANTS, EnglishName: 'Vegetation' },
  }, true);
  writeAsset(root, CHAIR, {
    name: '测试椅子 01',
    description: '一把用于测试的红色椅子',
    category: FURNITURE,
    tags: ['家具', '椅子'],
    revision: 3,
    preview: jpeg.toString('base64'),
    gltf: scaledBoxGltf(0.01),
    outline: boxOutline(1, 1, 0.5),
  });
  writeAsset(root, BUSH, {
    name: '测试灌木 02',
    description: '绿色的小灌木',
    category: PLANTS,
    tags: ['植物', '灌木'],
    preview: png.toString('base64'),
    gltf: scaledBoxGltf(0.02),
    outline: boxOutline(2, 2, 1),
  });
  return { dir, root, cache, jpeg, png };
}

test('computeGltfBounds applies nested translation, rotation and scale', () => {
  const s = Math.SQRT1_2;
  const gltf = {
    nodes: [
      { children: [1], translation: [1, 2, 3] },
      { children: [2], matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
      { mesh: 0, rotation: [0, s, 0, s], scale: [2, 2, 2] },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [0, 0, 0], max: [1, 2, 4] }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  const bounds = computeGltfBounds(gltf);
  assert.ok(bounds);
  assert.deepEqual(bounds.size, { width: 8, height: 4, depth: 2 });
  assert.deepEqual(bounds.min, [1, 2, 1]);
  assert.deepEqual(bounds.max, [9, 6, 3]);
  assert.equal(computeGltfBounds(null), null);
  assert.equal(computeGltfBounds({ nodes: [{ mesh: 0 }], meshes: [{ primitives: [{}] }] }), null);
});

test('rankAssets ranks name/tag/description hits and supports category paging', () => {
  const assets = [
    { id: CHAIR, name: '椅子', category: '家具', tags: [], description: '', size: null },
    { id: BUSH, name: '木椅旁边的植物', category: '植物', tags: ['椅子'], description: '', size: { width: 1, height: 1, depth: 1 } },
    { id: TABLE, name: '桌子', category: '家具', tags: [], description: '一把椅子也没有', size: null },
  ];
  const ranked = rankAssets(assets, { query: '椅子', limit: 10 });
  assert.deepEqual(ranked.items.map((a) => a.id), [CHAIR, BUSH, TABLE]);
  assert.equal(rankAssets(assets, { category: '植物' }).total, 1);
  assert.equal(rankAssets(assets, { query: '', category: '家具', limit: 1, offset: 1 }).items[0].id, TABLE);
  assert.equal(rankAssets(assets, { query: '不存在' }).total, 0);
});

test('Enscape library indexes previews and world-space proxy sizes', async (t) => {
  const { root, cache, png } = await makeFixture(t);
  const lib = createEnscapeLibrary({ libraryRoot: root, cacheDir: cache, logger: { warn() {} } });
  const status = await lib.status();
  assert.equal(status.ok, true);
  assert.equal(status.indexed, 2);
  assert.equal(status.withPreview, 2);
  assert.equal(status.withBounds, 2);
  assert.equal(status.withOutline, 2);
  assert.equal(status.withoutOutline, 0);
  assert.equal(status.unreadable, 0);

  const search = await lib.search({ query: '椅子' });
  assert.equal(search.total, 1);
  assert.equal(search.totalInLibrary, 2);
  const chair = search.items[0];
  assert.equal(chair.assetId, CHAIR);
  assert.equal(chair.category, '家具');
  assert.deepEqual(chair.sizeMeters, { width: 1, height: 1, depth: 0.5 });
  assert.equal(chair.proxyKind, 'outline-hull');
  assert.equal(chair.hasOutline, true);
  assert.equal(chair.outlineVertices, 8);
  assert.equal(chair.outlineTriangles, 12);
  assert.ok(chair.previewPath && fs.existsSync(chair.previewPath));
  assert.equal(fs.readFileSync(chair.previewPath).subarray(0, 3).toString('hex'), 'ffd8ff');

  const plant = await lib.getAsset(BUSH);
  assert.equal(plant.previewPath.endsWith('.png'), true);
  assert.deepEqual(fs.readFileSync(plant.previewPath), png);
  assert.deepEqual(plant.sizeMeters, { width: 2, height: 2, depth: 1 });

  assert.equal((await lib.search({ category: '植物' })).total, 1);
  assert.equal((await lib.search({ query: '并不存在' })).total, 0);
  assert.equal(await lib.getAsset(TABLE), null);
  await assert.rejects(() => lib.getAsset('../escape'), { code: 'invalid_asset_id' });

  // Cache persists and the second instance reuses the generated index.
  const builtAt = (await lib.loadIndex()).builtAt;
  const second = createEnscapeLibrary({ libraryRoot: root, cacheDir: cache, logger: { warn() {} } });
  assert.equal((await second.loadIndex()).builtAt, builtAt);
  assert.equal(fs.existsSync(path.join(cache, 'index.json')), true);
});

test('refresh picks up a newly added asset', async (t) => {
  const { root, cache, jpeg } = await makeFixture(t);
  const lib = createEnscapeLibrary({ libraryRoot: root, cacheDir: cache, logger: { warn() {} } });
  assert.equal((await lib.search({})).total, 2);
  writeAsset(root, TABLE, {
    name: '测试桌子 03',
    description: '一张桌子',
    category: FURNITURE,
    tags: ['家具'],
    preview: jpeg.toString('base64'),
    gltf: scaledBoxGltf(0.01),
  });
  assert.equal((await lib.search({ refresh: true, query: '桌子' })).total, 1);
});

test('representativeColor extracts a usable swatch from the preview', async (t) => {
  const { jpeg } = await makeFixture(t);
  const pathJpg = path.join(os.tmpdir(), `enscape-color-${process.pid}-${Date.now()}.jpg`);
  fs.writeFileSync(pathJpg, jpeg);
  t.after(() => fs.rmSync(pathJpg, { force: true }));
  const color = await representativeColor(pathJpg);
  assert.equal(color.length, 3);
  assert.ok(color[0] > color[1] + 80);
  assert.ok(color[0] > color[2] + 80);
  assert.equal((await representativeColor(path.join(os.tmpdir(), 'missing-image-xyz.jpg'))).length, 3);
});

test('insertProxy builds one atomic proxy transaction and maps results', async (t) => {
  const { root, cache } = await makeFixture(t);
  const calls = [];
  const runHew = async (method, params, options) => {
    calls.push({ method, params, options });
    if (method === 'hew.doc.transact') {
      return {
        label: params.label,
        results: params.commands.map((command) => {
          if (command.method === 'hew.solid.extrude') return { object_id: 'obj_proxy_1' };
          if (command.method === 'hew.material.create') return { material: 'mat_proxy_1' };
          return {};
        }),
      };
    }
    return {};
  };
  const lib = createEnscapeLibrary({ libraryRoot: root, cacheDir: cache, runHew, logger: { warn() {} } });
  const result = await lib.insertProxy({
    assetId: CHAIR,
    position: [10, 20, 0.5],
    scale: 2,
    rotationDeg: 90,
    appearance: 'preview',
    document: 'doc_7',
    shape: 'box',
  });
  assert.equal(result.ok, true);
  assert.equal(result.proxyObjectId, 'obj_proxy_1');
  assert.equal(result.materialId, 'mat_proxy_1');
  assert.equal(result.appearance, 'preview-texture');
  assert.equal(result.widthMeters, 2);
  assert.equal(result.heightMeters, 2);
  assert.equal(result.depthMeters, 1);
  assert.equal(result.zoomed, true);
  assert.equal(result.shape, 'box');
  assert.equal(result.proxyKind, 'bounds-block');
  assert.deepEqual(result.proxyObjectIds, ['obj_proxy_1']);
  assert.deepEqual(result.nativeEnscapeAsset, { namespace: 'Enscape.Asset', id: CHAIR, source: 'REMOTE' });
  assert.equal(calls.length, 2);
  const [tx, zoom] = calls;
  assert.equal(tx.method, 'hew.doc.transact');
  assert.equal(tx.options.document, 'doc_7');
  assert.equal(zoom.method, 'hew.view.zoom_extents');
  assert.equal(tx.params.label, '插入 Enscape 代理：测试椅子 01');
  const c = tx.params.commands;
  const draw = c.find((command) => command.method === 'hew.sketch.draw_rect');
  assert.deepEqual(draw.params.corner_a, [9, 19.5, 0.5]);
  assert.deepEqual(draw.params.corner_b, [11, 20.5, 0.5]);
  const extrude = c.find((command) => command.method === 'hew.solid.extrude');
  assert.equal(extrude.params.distance, 2);
  assert.deepEqual(extrude.params.region, { $ref: 'rect#/region_id' });
  const rotate = c.find((command) => command.method === 'hew.entity.rotate');
  assert.ok(Math.abs(rotate.params.angle - Math.PI / 2) < 1e-9);
  assert.deepEqual(rotate.params.pivot, [10, 20, 0.5]);
  const material = c.find((command) => command.method === 'hew.material.create');
  assert.equal(material.params.texture.path, (await lib.getAsset(CHAIR)).previewPath);
  assert.deepEqual(material.params.texture.world_size, [2, 2]);
  const paint = c.find((command) => command.method === 'hew.material.paint');
  assert.deepEqual(paint.params, { id: { $ref: 'solid#/object_id' }, material: { $ref: 'mat#/material' } });
  assert.equal(c.filter((command) => command.method === 'hew.tag.assign').length, 1);
  const attrs = c.filter((command) => command.method === 'hew.attr.set');
  assert.equal(attrs.length, 4);
  assert.equal(attrs[0].params.value, true);
  assert.equal(attrs[1].params.value.id, CHAIR);
  assert.deepEqual(attrs[2].params, { target: { $ref: 'solid#/object_id' }, ns: 'Enscape.Asset', key: 'Id', value: CHAIR });
  assert.deepEqual(attrs[3].params, { target: { $ref: 'solid#/object_id' }, ns: 'Enscape.Asset', key: 'Source', value: 'REMOTE' });
});

test('insertProxy appearance modes and invalid placement', async (t) => {
  const { root, cache } = await makeFixture(t);
  const calls = [];
  const runHew = async (method, params, options) => {
    calls.push({ method, params, options });
    return method === 'hew.doc.transact'
      ? { results: params.commands.map((command) => (command.method === 'hew.material.create' ? { material: 'm' } : command.method === 'hew.solid.extrude' ? { object_id: 'o' } : {})) }
      : {};
  };
  const lib = createEnscapeLibrary({ libraryRoot: root, cacheDir: cache, runHew, logger: { warn() {} } });
  const defaultLook = await lib.insertProxy({ assetId: BUSH, zoom: false, shape: 'box' });
  assert.equal(defaultLook.appearance, 'solid-color');
  assert.deepEqual(defaultLook.color, [30, 160, 55]);
  calls.length = 0;
  const color = await lib.insertProxy({ assetId: BUSH, appearance: 'color', zoom: false, rotationDeg: 0, shape: 'box' });
  assert.equal(color.appearance, 'solid-color');
  assert.equal(calls.length, 1);
  const colorMaterial = calls[0].params.commands.find((command) => command.method === 'hew.material.create');
  assert.equal(Array.isArray(colorMaterial.params.color), true);
  assert.equal(colorMaterial.params.texture, undefined);
  assert.equal(calls[0].params.commands.some((command) => command.method === 'hew.entity.rotate'), false);

  calls.length = 0;
  const plain = await lib.insertProxy({ assetId: CHAIR, appearance: 'plain', document: 'doc_x', shape: 'box' });
  assert.equal(plain.appearance, 'plain-color');
  const plainMaterial = calls[0].params.commands.find((command) => command.method === 'hew.material.create');
  assert.equal(plainMaterial.params.texture, undefined);
  assert.equal(calls[0].options.document, 'doc_x');

  await assert.rejects(() => lib.insertProxy({ assetId: TABLE }), { code: 'unknown_asset' });
  await assert.rejects(() => lib.insertProxy({ assetId: '../x' }), { code: 'invalid_asset_id' });
  assert.throws(() => validatePlacement({ position: [1, 2] }), { code: 'invalid_position' });
  assert.throws(() => validatePlacement({ scale: 0 }), { code: 'invalid_scale' });
  assert.throws(() => validatePlacement({ rotationDeg: 'abc' }), { code: 'invalid_rotation' });
});

test('decodeOutlineMesh reads the low-poly outline and buildOutlineStl places a Z-up mesh', () => {
  const encoded = boxOutline(1, 2, 0.5);
  const mesh = decodeOutlineMesh({ Outline: encoded });
  assert.equal(mesh.vertexCount, 8);
  assert.equal(mesh.triangleCount, 12);
  assert.deepEqual(mesh.indices.slice(0, 3), [0, 2, 1]);
  assert.deepEqual(mesh.vertices[7], [-0.5, 2, 0.25]);

  const stl = buildOutlineStl(mesh, { position: [10, 20, 0.5], scale: 2, rotationDeg: 90 });
  assert.equal(stl.triangles, 12);
  assert.equal(stl.buffer.length, 84 + 12 * 50);
  assert.equal(stl.buffer.readUInt32LE(80), 12);
  assert.equal(stl.buffer.subarray(0, 16).toString('ascii'), 'Enscape outline ');
  assert.ok(Math.abs(stl.widthMeters - 2) < 1e-9);
  assert.ok(Math.abs(stl.heightMeters - 4) < 1e-9);
  assert.ok(Math.abs(stl.depthMeters - 1) < 1e-9);
  // Rotated 90° about Z, scaled ×2, anchored at [10, 20, 0.5].
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let face = 0; face < 12; face++) {
    for (let vertex = 0; vertex < 3; vertex++) {
      const offset = 84 + face * 50 + 12 + vertex * 12;
      for (let axis = 0; axis < 3; axis++) {
        const value = stl.buffer.readFloatLE(offset + axis * 4);
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }
  }
  min.forEach((value, axis) => assert.ok(Math.abs(value - [9.5, 19, 0.5][axis]) < 1e-4));
  max.forEach((value, axis) => assert.ok(Math.abs(value - [10.5, 21, 4.5][axis]) < 1e-4));

  assert.equal(decodeOutlineMesh(null), null);
  assert.equal(decodeOutlineMesh({ Outline: { Points: 'ignored', TriangleIndices: 'ignored' } }), null);
  const broken = { Outline: { ...encoded, TriangleIndices: Buffer.from('x').toString('base64') } };
  assert.equal(decodeOutlineMesh(broken), null);
  assert.throws(() => buildOutlineStl(null), { code: 'outline_unavailable' });
});

test('insertProxy defaults to an outline hull import, groups its pieces into one linked proxy and cleans its temp STL', async (t) => {
  const { root, cache } = await makeFixture(t);
  const calls = [];
  let stlPathSeen = null;
  let stlSeen = null;
  const runHew = async (method, params, options) => {
    calls.push({ method, params, options });
    if (method === 'hew.query.scene') {
      const sceneCount = calls.filter((call) => call.method === 'hew.query.scene').length;
      return { tree: sceneCount === 1 ? [{ id: 'existing' }] : [{ id: 'existing' }, { id: 'obj_hull_1' }, { id: 'obj_hull_2' }] };
    }
    if (method === 'hew.doc.import') {
      stlPathSeen = params.path;
      stlSeen = fs.readFileSync(params.path);
      return { report: { objects_created: 2, watertight: 1 } };
    }
    if (method === 'hew.doc.transact') {
      return { results: params.commands.map((command) => {
        if (command.method === 'hew.material.create') return { material: 'mat_hull' };
        if (command.method === 'hew.component.create') return { component: 'cmp_hull', instance: 'ins_hull' };
        return {};
      }) };
    }
    return {};
  };
  const lib = createEnscapeLibrary({ libraryRoot: root, cacheDir: cache, runHew, logger: { warn() {} } });
  const result = await lib.insertProxy({
    assetId: CHAIR,
    position: [10, 20, 0.5],
    scale: 2,
    rotationDeg: 90,
    document: 'doc_7',
  });
  assert.equal(result.ok, true);
  assert.equal(result.shape, 'outline');
  assert.equal(result.proxyKind, 'outline-hull');
  assert.deepEqual(result.proxyObjectIds, ['ins_hull']);
  assert.equal(result.proxyObjectId, 'ins_hull');
  assert.equal(result.objectsCreated, 1);
  assert.equal(result.componentInstanceId, 'ins_hull');
  assert.deepEqual(result.outlinePieceIds, ['obj_hull_1', 'obj_hull_2']);
  assert.equal(result.outlinePiecesCreated, 2);
  assert.equal(result.materialId, 'mat_hull');
  assert.equal(result.appearance, 'solid-color');
  assert.ok(result.color[0] > result.color[1] + 80);
  assert.equal(result.widthMeters, 2);
  assert.equal(result.heightMeters, 2);
  assert.equal(result.depthMeters, 1);
  assert.equal(result.zoomed, true);
  assert.equal(result.outlineVertices, 8);
  assert.equal(result.outlineTriangles, 12);
  assert.equal(result.stlTriangles, 12);
  assert.equal(result.fallbackReason, undefined);
  assert.deepEqual(result.nativeEnscapeAsset, { namespace: 'Enscape.Asset', id: CHAIR, source: 'REMOTE' });

  assert.deepEqual(calls.map((call) => call.method), [
    'hew.query.scene', 'hew.doc.import', 'hew.query.scene', 'hew.doc.transact', 'hew.view.zoom_extents',
  ]);
  assert.equal(calls[1].params.units, 'm');
  assert.equal(path.basename(calls[1].params.path), `enscape-proxy-${CHAIR}.stl`);
  assert.equal(stlSeen.readUInt32LE(80), 12);
  assert.equal(fs.existsSync(stlPathSeen), false);
  assert.ok(calls.every((call) => call.options.document === 'doc_7'));

  const tx = calls[3].params;
  assert.equal(tx.label, '插入 Enscape 轮廓代理：测试椅子 01');
  const commands = tx.commands;
  const renames = commands.filter((command) => command.method === 'hew.entity.rename');
  assert.deepEqual(renames.map((command) => command.params.name), ['代理｜测试椅子 01·1', '代理｜测试椅子 01·2', '代理｜测试椅子 01']);
  const material = commands.find((command) => command.method === 'hew.material.create');
  assert.equal(material.params.name.startsWith('代理材质｜'), true);
  assert.equal(material.params.texture, undefined);
  assert.equal(material.params.color.length, 3);
  const paints = commands.filter((command) => command.method === 'hew.material.paint');
  assert.deepEqual(paints.map((command) => command.params.id), ['obj_hull_1', 'obj_hull_2']);
  assert.deepEqual(paints[0].params.material, { $ref: 'mat#/material' });
  assert.equal(commands.filter((command) => command.method === 'hew.tag.assign').length, 3);
  const componentIndex = commands.findIndex((command) => command.method === 'hew.component.create');
  const componentCommand = commands[componentIndex];
  assert.deepEqual(componentCommand, { method: 'hew.component.create', as: 'component', params: { members: ['obj_hull_1', 'obj_hull_2'] } });
  // Styling happens while the pieces are still top-level; wrapping is last,
  // and the single outer instance is the only object with metadata or links.
  assert.equal(componentIndex > commands.findIndex((command) => command.method === 'hew.material.paint'), true);
  const instanceRef = { $ref: 'component#/instance' };
  assert.deepEqual(renames[2].params.id, instanceRef);
  assert.deepEqual(commands.filter((command) => command.method === 'hew.tag.assign')[2].params.id, instanceRef);
  // The outer instance must carry the placement. Enscape substitutes in the
  // definition's local frame; if geometry bakes the world position into the
  // definition and the instance pose stays identity, every replacement piles
  // up at the origin in the renderer.
  const move = commands.find((command) => command.method === 'hew.entity.move');
  assert.deepEqual(move.params, { ids: [instanceRef], translation: [10, 20, 0.5] });
  const rotate = commands.find((command) => command.method === 'hew.entity.rotate');
  assert.deepEqual(rotate.params.ids, [instanceRef]);
  assert.deepEqual(rotate.params.pivot, [10, 20, 0.5]);
  assert.deepEqual(rotate.params.axis, [0, 0, 1]);
  assert.ok(Math.abs(rotate.params.angle - Math.PI / 2) < 1e-9);
  const scale = commands.find((command) => command.method === 'hew.entity.scale');
  assert.deepEqual(scale.params, { ids: [instanceRef], anchor: [10, 20, 0.5], factors: [2, 2, 2] });
  for (const placement of [move, rotate, scale]) {
    assert.ok(commands.indexOf(placement) > componentIndex);
  }
  const attrs = commands.filter((command) => command.method === 'hew.attr.set');
  const assetAttrs = attrs.filter((command) => command.params.ns === 'enscape' && command.params.key === 'asset');
  assert.equal(assetAttrs.length, 1);
  assert.deepEqual(assetAttrs[0].params.target, instanceRef);
  assert.equal(assetAttrs[0].params.value.id, CHAIR);
  assert.equal(assetAttrs[0].params.value.kind, 'outline-hull');
  assert.equal(assetAttrs[0].params.value.triangles, 12);
  const nativeAttrs = attrs.filter((command) => command.params.ns === 'Enscape.Asset');
  assert.equal(nativeAttrs.length, 2);
  assert.ok(nativeAttrs.every((command) => command.params.target.$ref === 'component#/instance'));
  assert.equal(nativeAttrs.filter((command) => command.params.target.$ref === 'component#/instance').length, 2);
  assert.ok(nativeAttrs.every((command) => (command.params.key === 'Id' ? command.params.value === CHAIR : command.params.value === 'REMOTE')));
});

test('insertProxy falls back to a box when the asset has no usable Outline', async (t) => {
  const { root, cache, jpeg } = await makeFixture(t);
  writeAsset(root, TABLE, {
    name: '测试桌子 03',
    description: '一个没有轮廓的低模',
    category: FURNITURE,
    tags: ['家具'],
    preview: jpeg.toString('base64'),
    gltf: scaledBoxGltf(0.01),
  });
  const calls = [];
  const runHew = async (method, params, options) => {
    calls.push({ method, params, options });
    if (method === 'hew.doc.transact') {
      return { results: params.commands.map((command) => {
        if (command.method === 'hew.solid.extrude') return { object_id: 'obj_box' };
        if (command.method === 'hew.material.create') return { material: 'mat_box' };
        return {};
      }) };
    }
    throw new Error(`unexpected ${method}`);
  };
  const lib = createEnscapeLibrary({ libraryRoot: root, cacheDir: cache, runHew, logger: { warn() {} } });
  const result = await lib.insertProxy({ assetId: TABLE, zoom: false });
  assert.equal(result.shape, 'box');
  assert.equal(result.proxyKind, 'bounds-block');
  assert.deepEqual(result.proxyObjectIds, ['obj_box']);
  assert.equal(result.objectsCreated, 1);
  assert.equal(result.outlineVertices, undefined);
  assert.match(result.fallbackReason, /Outline/);
  assert.deepEqual(calls.map((call) => call.method), ['hew.doc.transact']);
  const attrs = calls[0].params.commands.filter((command) => command.method === 'hew.attr.set');
  assert.equal(attrs.length, 4);
  assert.equal(attrs[1].params.value.kind, 'bounds-block');
  assert.equal(attrs[2].params.ns, 'Enscape.Asset');
  assert.equal(attrs[2].params.value, TABLE);
  assert.equal(attrs[3].params.value, 'REMOTE');
});

test('missing library gives an actionable status error', async () => {
  const lib = createEnscapeLibrary({ libraryRoot: path.join(os.tmpdir(), `missing-enscape-${Date.now()}`), cacheDir: path.join(os.tmpdir(), 'unused-cache'), logger: { warn() {} } });
  const status = await lib.status();
  assert.equal(status.ok, false);
  assert.equal(status.code, 'library_not_found');
  assert.match(status.message, /找不到离线资源库/);
});

test('setLibraryRoot switches the catalog and keeps the old root on invalid paths', async (t) => {
  const { root, cache, jpeg } = await makeFixture(t);
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'enscape-other-library-'));
  t.after(() => fs.rmSync(other, { recursive: true, force: true }));
  writeAsset(other, TABLE, {
    name: '新资源库的椅子',
    description: '切换目录后只应看到这个素材',
    category: FURNITURE,
    tags: ['家具'],
    preview: jpeg.toString('base64'),
    gltf: scaledBoxGltf(0.01),
    outline: boxOutline(1, 1, 1),
  });
  const lib = createEnscapeLibrary({ libraryRoot: root, cacheDir: cache, logger: { warn() {} } });
  assert.equal((await lib.search({ query: '椅子' })).totalInLibrary, 2);
  await lib.setLibraryRoot(other);
  assert.equal(lib.libraryRoot, other);
  const switched = await lib.search({ query: '椅子' });
  assert.equal(switched.totalInLibrary, 1);
  assert.equal(switched.items[0].assetId, TABLE);
  assert.equal((await lib.status()).libraryRoot, other);

  await assert.rejects(() => lib.setLibraryRoot(path.join(other, 'missing')), { code: 'library_not_found' });
  assert.equal(lib.libraryRoot, other);
  await assert.rejects(() => lib.setLibraryRoot('  '), { code: 'invalid_library_root' });
  assert.equal(lib.libraryRoot, other);
});
