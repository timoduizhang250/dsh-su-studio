// Guards the precision/performance boundary of the host preview exporter.
// Precision is the default: the only transformations allowed are structural
// (resource deduplication and GPU instancing), never decimation or image loss.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { exportPreviewGlb, FULL_INSTANCING_EXTENSION, readGlb, writeGlb } from '../lib/skp-preview-export.mjs';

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
