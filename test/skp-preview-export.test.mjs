// Guards both host preview exporters: the legacy GLB-to-GLB path and the
// direct compact scene path. Precision never drops triangles or placements;
// compact precision uses bounded quantization and re-encodes textures only
// when the result is smaller.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { colorizeImageU8, decodePngRgba } from 'openskp';
import {
  exportPreviewGlb,
  exportScenePreview,
  FULL_INSTANCING_EXTENSION,
  PREVIEW_FORMAT_VERSION,
  readGlb,
  writeGlb,
} from '../lib/skp-preview-export.mjs';

function floatBuffer(values) {
  return Buffer.from(new Float32Array(values).buffer);
}

async function noisyPng(width, height) {
  const pixels = Buffer.alloc(width * height * 3);
  let state = 0x12345678;
  for (let i = 0; i < pixels.length; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    pixels[i] = state >>> 24;
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
}

async function makeFixture() {
  // A 5x5 height field has 32 triangles.  Repeated 2,000 times it is far over
  // the fast-preview budget (12 triangles), so any accidental default
  // simplification is immediately visible in the report.
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  for (let y = 0; y < 5; y += 1) {
    for (let x = 0; x < 5; x += 1) {
      positions.push((x - 2) * 0.5, ((x * 7 + y * 11) % 5 - 2) * 0.03, (y - 2) * 0.5);
      normals.push(0, 0, 1);
      uvs.push(x / 4, y / 4);
    }
  }
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      const a = y * 5 + x;
      const b = a + 1;
      const c = a + 5;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const positionBytes = floatBuffer(positions);
  const normalBytes = floatBuffer(normals);
  const uvBytes = floatBuffer(uvs);
  const indexBytes = Buffer.from(new Uint16Array(indices).buffer);
  const imageBytes = await noisyPng(192, 192);
  assert.ok(imageBytes.length > 96 * 1024, 'fixture image must trigger fast-preview compression');
  const chunks = [positionBytes, normalBytes, uvBytes, indexBytes, imageBytes];
  const views = [];
  let offset = 0;
  for (const chunk of chunks) {
    views.push({ buffer: 0, byteOffset: offset, byteLength: chunk.length });
    offset += (chunk.length + 3) & ~3;
  }
  const bin = Buffer.alloc(offset);
  for (let i = 0; i < chunks.length; i += 1) chunks[i].copy(bin, views[i].byteOffset);
  const instanceCount = 2000;
  const nodes = [{ name: 'Root', children: Array.from({ length: instanceCount }, (_, i) => i + 1) }];
  for (let i = 0; i < instanceCount; i += 1) {
    nodes.push(i === 0
      // One sheared placement: a TRS-only transport would silently turn this
      // into a plain translation and fail this regression.
      ? { name: 'Sheared chair', mesh: 0, matrix: [1, 0.25, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }
      : { name: `Chair ${i}`, mesh: 0, translation: [(i % 50) * 2, 0, Math.floor(i / 50) * 2] });
  }
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    meshes: [{
      name: 'ChairGeometry',
      primitives: [{
        attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
        indices: 3,
        material: 0,
      }],
    }],
    materials: [{
      name: 'NoisyFinish',
      pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
    }],
    textures: [{ source: 0, sampler: 0 }],
    images: [{ name: 'noise', mimeType: 'image/png', bufferView: 4 }],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: views,
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: normals.length / 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: uvs.length / 2, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: indices.length, type: 'SCALAR' },
    ],
  };
  return { glb: writeGlb(json, bin), imageBytes, positions, indices };
}

function accessorBytes(json, bin, accessorIndex) {
  const accessor = json.accessors[accessorIndex];
  const view = json.bufferViews[accessor.bufferView];
  return bin.subarray((view.byteOffset ?? 0) + (accessor.byteOffset ?? 0), (view.byteOffset ?? 0) + view.byteLength);
}

test('precision preview keeps all triangles, vertex data and original image bytes', async () => {
  const fixture = await makeFixture();
  const { glb: output, report } = await exportPreviewGlb(fixture.glb);
  assert.equal(report.quality, 'precision');
  assert.equal(report.originalPlacedTriangles, 32 * 2000);
  assert.equal(report.proxyPlacedTriangles, report.originalPlacedTriangles);
  assert.equal(report.keptUniqueTriangles, 32);
  assert.equal(report.simplifiedResources, 0);
  assert.equal(report.texturesCompressed, 0);
  assert.equal(report.texturesPreserved, 1);
  assert.equal(report.textureBytesAfter, report.textureBytesBefore);
  assert.equal(report.textureMax, null);
  assert.equal(report.maxTransformResidual, 0, 'pure translation must survive Float32 instancing exactly');
  assert.equal(report.instancedNodes, 1, 'precision still merges repeated placements into one GPU instancing batch');

  const source = readGlb(fixture.glb);
  const result = readGlb(output);
  assert.equal(accessorBytes(result.json, result.bin, 0).compare(accessorBytes(source.json, source.bin, 0)), 0, 'POSITION bytes changed');
  assert.equal(accessorBytes(result.json, result.bin, 1).compare(accessorBytes(source.json, source.bin, 1)), 0, 'NORMAL bytes changed');
  assert.equal(accessorBytes(result.json, result.bin, 2).compare(accessorBytes(source.json, source.bin, 2)), 0, 'UV bytes changed');
  const resultImage = result.json.images[0];
  const imageView = result.json.bufferViews[resultImage.bufferView];
  const outputImage = result.bin.subarray(imageView.byteOffset ?? 0, (imageView.byteOffset ?? 0) + imageView.byteLength);
  assert.equal(resultImage.mimeType, 'image/png');
  assert.equal(Buffer.compare(outputImage, fixture.imageBytes), 0, 'texture bytes changed in precision mode');
  const instance = result.json.nodes[1].extensions[FULL_INSTANCING_EXTENSION].attributes.MATRIX;
  const accessor = result.json.accessors[instance];
  assert.equal(accessor.count, 2000);
  assert.equal(accessor.type, 'MAT4');
  assert.equal(result.json.nodes[1].extensions.EXT_mesh_gpu_instancing, undefined);
  const matrixBytes = accessorBytes(result.json, result.bin, instance);
  assert.equal(matrixBytes.readFloatLE(4), 0.25, 'sheared world matrix must survive export');
  assert.equal(matrixBytes.readFloatLE(60), 1);
  assert.equal(matrixBytes.readFloatLE(12 * 4), 0);
  assert.equal(matrixBytes.readFloatLE(15 * 4), 1);
});

test('fast preview is explicit and remains available as a lossy opt-in', async () => {
  const fixture = await makeFixture();
  const { glb: output, report } = await exportPreviewGlb(fixture.glb, { quality: 'fast', textureMax: 48 });
  assert.equal(report.quality, 'fast-preview');
  assert.equal(report.textureMax, 48);
  assert.ok(report.proxyPlacedTriangles < report.originalPlacedTriangles);
  assert.ok(report.keptUniqueTriangles < report.originalUniqueTriangles);
  assert.ok(report.simplifiedResources >= 1);
  assert.equal(report.texturesCompressed, 1);
  assert.ok(report.textureBytesAfter < report.textureBytesBefore);
  assert.ok(Number.isFinite(report.maxTransformResidual));
  const result = readGlb(output);
  assert.ok(result.json.meshes[0].primitives[0].indices !== undefined);
});

async function makeCompactScene() {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  for (let y = 0; y < 5; y += 1) {
    for (let x = 0; x < 5; x += 1) {
      positions.push((x - 2) * 0.5, ((x * 7 + y * 11) % 5 - 2) * 0.03, (y - 2) * 0.5);
      normals.push(0.6, 0.0, 0.8);
      uvs.push(x / 4, y / 4);
    }
  }
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      const a = y * 5 + x;
      const b = a + 1;
      const c = a + 5;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const instanceCount = 2000;
  const matrices = new Float32Array(instanceCount * 16);
  for (let i = 0; i < instanceCount; i += 1) {
    matrices.set(i === 0
      ? [1, 0.25, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 4, 5, 1]
      : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (i % 50) * 2, 0, Math.floor(i / 50) * 2, 1], i * 16);
  }
  const imageBytes = await noisyPng(300, 300);
  const sourcePositions = new Float32Array(positions);
  const sourceNormals = new Float32Array(normals);
  const sourceIndices = new Uint32Array(indices);
  const scene = {
    instanceBatches: new Map([['mesh_0', matrices]]),
    meshResources: [{
      id: 'mesh_0',
      definitionName: 'Sheared noisy tile',
      primitives: [{
        positions: sourcePositions,
        normals: sourceNormals,
        uvs: new Float32Array(uvs),
        indices: sourceIndices,
        materialIndex: 0,
      }],
    }],
    gltfMaterials: [{ name: 'NoisyFinish', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ data: imageBytes, mimeType: 'image/png', filename: 'noise.png' }],
  };
  return { scene, positions: sourcePositions, normals: sourceNormals, indices: sourceIndices, matrices, imageBytes };
}

function compactAccessor(json, bin, index) {
  const accessor = json.accessors[index];
  const view = json.bufferViews[accessor.bufferView];
  const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[accessor.type];
  const sizes = { 5126: 4, 5122: 2, 5120: 1, 5125: 4, 5123: 2 };
  const stride = accessor.byteStride ?? sizes[accessor.componentType] * components;
  const offset = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const values = new Float64Array(accessor.count * components);
  for (let i = 0; i < accessor.count; i += 1) {
    for (let c = 0; c < components; c += 1) {
      const at = offset + i * stride + c * sizes[accessor.componentType];
      let value;
      if (accessor.componentType === 5126) value = bin.readFloatLE(at);
      else if (accessor.componentType === 5122) value = bin.readInt16LE(at);
      else if (accessor.componentType === 5120) value = bin.readInt8(at);
      else if (accessor.componentType === 5123) value = bin.readUInt16LE(at);
      else value = bin.readUInt32LE(at);
      if (accessor.normalized) value = Math.max(value / (accessor.componentType === 5122 ? 32767 : 127), -1);
      values[i * components + c] = value;
    }
  }
  return values;
}

test('compact precision quantizes geometry within one step and embeds smaller WebP textures', async () => {
  const fixture = await makeCompactScene();
  const { glb: output, report } = await exportScenePreview(fixture.scene, { quality: 'precision', textureMax: 64, textureConcurrency: 2 });
  assert.equal(PREVIEW_FORMAT_VERSION, 4);
  assert.equal(report.quality, 'precision');
  assert.equal(report.originalPlacedTriangles, 64_000);
  assert.equal(report.proxyPlacedTriangles, report.originalPlacedTriangles);
  assert.equal(report.simplifiedResources, 0);
  assert.equal(report.geometryQuantization, 'int16-position+int8-normal');
  assert.ok(report.geometryBytesAfter < report.geometryBytesBefore);
  assert.equal(report.textures, 1);
  assert.equal(report.texturesCompressed, 1);
  assert.ok(report.textureBytesAfter > 0);
  assert.ok(report.textureBytesAfter < fixture.imageBytes.length);
  assert.equal(report.textureMax, 64);

  const result = readGlb(output);
  assert.ok(result.json.extensionsUsed.includes('KHR_mesh_quantization'));
  assert.ok(result.json.extensionsRequired.includes('KHR_mesh_quantization'));
  const primitive = result.json.meshes[0].primitives[0];
  assert.equal(result.json.accessors[primitive.attributes.POSITION].componentType, 5122);
  assert.equal(result.json.accessors[primitive.attributes.POSITION].normalized, true);
  assert.equal(result.json.accessors[primitive.attributes.NORMAL].componentType, 5120);
  assert.equal(result.json.accessors[primitive.attributes.NORMAL].normalized, true);
  assert.equal(result.json.accessors[primitive.attributes.TEXCOORD_0].componentType, 5126);
  assert.equal(result.json.images[0].mimeType, 'image/webp');
  const image = result.json.bufferViews[result.json.images[0].bufferView];
  assert.equal(result.bin.subarray(image.byteOffset, image.byteOffset + 4).toString('ascii'), 'RIFF');

  const positions = compactAccessor(result.json, result.bin, primitive.attributes.POSITION);
  const normals = compactAccessor(result.json, result.bin, primitive.attributes.NORMAL);
  const indices = compactAccessor(result.json, result.bin, primitive.indices);
  assert.deepEqual([...indices], [...fixture.indices]);
  const matrices = compactAccessor(result.json, result.bin, result.json.nodes[1].extensions[FULL_INSTANCING_EXTENSION].attributes.MATRIX);
  assert.equal(matrices.length, fixture.matrices.length);
  let worst = 0;
  for (let instance = 0; instance < 2000; instance += 1) {
    const m = matrices.subarray(instance * 16, (instance + 1) * 16);
    const raw = fixture.matrices.subarray(instance * 16, (instance + 1) * 16);
    for (let i = 0; i < fixture.positions.length; i += 3) {
      const x = fixture.positions[i], y = fixture.positions[i + 1], z = fixture.positions[i + 2];
      const expected = [
        raw[0] * x + raw[4] * y + raw[8] * z + raw[12],
        raw[1] * x + raw[5] * y + raw[9] * z + raw[13],
        raw[2] * x + raw[6] * y + raw[10] * z + raw[14],
      ];
      const actual = [
        m[0] * positions[i] + m[4] * positions[i + 1] + m[8] * positions[i + 2] + m[12],
        m[1] * positions[i] + m[5] * positions[i + 1] + m[9] * positions[i + 2] + m[13],
        m[2] * positions[i] + m[6] * positions[i + 1] + m[10] * positions[i + 2] + m[14],
      ];
      for (let c = 0; c < 3; c += 1) worst = Math.max(worst, Math.abs(expected[c] - actual[c]));
    }
  }
  assert.ok(worst < 0.00015, `dequantized positions drifted by ${worst}`);
  for (let i = 0; i < fixture.normals.length; i += 1) assert.ok(Math.abs(normals[i] - fixture.normals[i]) <= 1 / 127 + 1e-6);
  assert.ok(report.maxTransformResidual < 1e-5);
});

test('compact fast preview simplifies sharply repeated geometry and keeps its smaller image', async () => {
  const fixture = await makeCompactScene();
  const { report } = await exportScenePreview(fixture.scene, { quality: 'fast', textureMax: 48 });
  assert.equal(report.quality, 'fast-preview');
  assert.ok(report.simplifiedResources >= 1);
  assert.ok(report.proxyPlacedTriangles < report.originalPlacedTriangles);
  assert.ok(report.keptUniqueTriangles < report.originalUniqueTriangles);
  assert.equal(report.texturesCompressed, 1);
  assert.equal(report.textureMax, 48);
});

test('compact preview tints colorized PNG textures directly before WebP encoding', async () => {
  const fixture = await makeCompactScene();
  const pixels = Buffer.alloc(24 * 24 * 3, 160);
  const sourcePng = await sharp(pixels, { raw: { width: 24, height: 24, channels: 3 } }).png().toBuffer();
  const scene = {
    ...fixture.scene,
    textures: [{ data: sourcePng, mimeType: 'image/png', filename: 'tint-source.png' }],
    gltfMaterials: [{
      name: 'Red colorized finish',
      pbrMetallicRoughness: {
        baseColorFactor: [1, 0, 0, 0.75],
        baseColorTexture: { index: 0 },
      },
      extras: {
        sketchup: {
          colorized: true,
          colorize_type: 0,
          avg_color: [160, 160, 160],
          material_id: 42,
        },
      },
    }],
  };
  const { glb: output, report } = await exportScenePreview(scene, { quality: 'precision', textureMax: 24 });
  assert.equal(report.textures, 1);
  assert.equal(report.texturesCompressed, 1);
  const result = readGlb(output);
  assert.equal(result.json.images[0].mimeType, 'image/webp');
  const material = result.json.materials[0];
  assert.deepEqual(material.pbrMetallicRoughness.baseColorFactor, [1, 1, 1, 0.75]);
  assert.deepEqual(material.extras, { sketchup: { material_id: 42 } });

  const decodedSource = decodePngRgba(sourcePng);
  const expectedTint = colorizeImageU8(decodedSource.rgba, 24, 24, [255, 0, 0], 0, false, undefined, [160, 160, 160]);
  const image = result.json.bufferViews[result.json.images[0].bufferView];
  const wrappedImage = result.bin.subarray(image.byteOffset, image.byteOffset + image.byteLength);
  const { data: actualTint, info } = await sharp(wrappedImage).raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 24);
  assert.equal(info.height, 24);
  assert.equal(info.channels, 3);
  assert.equal(actualTint.length, expectedTint.length);
  let totalDifference = 0;
  for (let i = 0; i < actualTint.length; i += 1) totalDifference += Math.abs(actualTint[i] - expectedTint[i]);
  const meanDifference = totalDifference / actualTint.length;
  assert.ok(meanDifference < 8, `colorized texture drifted from OpenSKP tinting by ${meanDifference} per channel`);
  assert.ok(actualTint[0] > actualTint[1] * 2, 'the output texture must actually carry the red colorization');
});
