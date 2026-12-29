// The editable OpenSKP scene goes through exportScenePreview below.  The older
// GLB-to-GLB exporter remains available for callers and regression fixtures
// that already have a lossless instanced GLB.
let fastDependencies;
let sharpDependency;
async function getSharpDependency() {
  if (!sharpDependency) sharpDependency = import('sharp').then(module => module.default);
  return sharpDependency;
}
async function getFastDependencies() {
  if (!fastDependencies) {
    fastDependencies = (async () => {
      const [{ MeshoptSimplifier }, sharp] = await Promise.all([
        import('meshoptimizer'),
        getSharpDependency(),
      ]);
      await MeshoptSimplifier.ready;
      return { MeshoptSimplifier, sharp };
    })();
  }
  return fastDependencies;
}

const FLOAT = 5126;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
export const FULL_INSTANCING_EXTENSION = 'DSH_mesh_gpu_instancing';
export const PREVIEW_FORMAT_VERSION = 4;
export const DEFAULT_PREVIEW_TEXTURE_MAX = Object.freeze({ precision: 2048, fast: 384 });
const DEFAULT_WEBP_QUALITY = 82;

// A material mesh repeated thousands of times does not need thousands of
// triangles per copy to read as the same building, tree or prop.  Geometry
// referenced only once keeps its original detail.
const INSTANCE_BUDGETS = [
  [1000, 12],
  [100, 128],
  [10, 768],
  [2, 2048],
];

const COMPONENT_SIZE = new Map([[5120, 1], [5121, 1], [5122, 2], [5123, 2], [5125, 4], [5126, 4]]);
const TYPE_COMPONENTS = new Map([['SCALAR', 1], ['VEC2', 2], ['VEC3', 3], ['VEC4', 4], ['MAT2', 4], ['MAT3', 9], ['MAT4', 16]]);

function fail(message) {
  throw new Error(`SKP preview export: ${message}`);
}

export function readGlb(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) fail('not a binary glTF');
  if (view.getUint32(4, true) !== 2) fail(`unsupported glTF version ${view.getUint32(4, true)}`);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + length > bytes.byteLength) fail('truncated GLB chunk');
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + length)));
    if (type === 0x004e4942) bin = bytes.subarray(start, start + length);
    offset = start + length;
  }
  if (!json || !bin) fail('GLB is missing its JSON or geometry chunk');
  return { json, bin };
}

export function writeGlb(json, bin) {
  return writeGlbChunks(json, [bin], bin.length);
}

function writeGlbChunks(json, chunks, binLength) {
  const jsonBytes = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonLength = (jsonBytes.length + 3) & ~3;
  const paddedBinLength = (binLength + 3) & ~3;
  const out = Buffer.allocUnsafe(20 + jsonLength + 8 + paddedBinLength);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(jsonLength, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.copy(out, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonLength);
  const binHeader = 20 + jsonLength;
  out.writeUInt32LE(paddedBinLength, binHeader);
  out.writeUInt32LE(0x004e4942, binHeader + 4);
  let offset = binHeader + 8;
  for (const chunk of chunks) {
    chunk.copy(out, offset);
    offset += chunk.length;
  }
  if (offset < out.length) out.fill(0, offset);
  return out;
}

function readFloatAccessor(json, bin, index) {
  const accessor = json.accessors?.[index];
  if (!accessor || !Number.isInteger(accessor.bufferView) || accessor.sparse) return null;
  const components = TYPE_COMPONENTS.get(accessor.type);
  if (!components) return null;
  const bufferView = json.bufferViews[accessor.bufferView];
  const elementSize = COMPONENT_SIZE.get(accessor.componentType);
  if (!bufferView || !elementSize) return null;
  const stride = bufferView.byteStride || elementSize * components;
  const start = (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0) + (json.buffers?.[bufferView.buffer ?? 0]?.byteOffset ?? 0);
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = new Float32Array(accessor.count * components);
  for (let i = 0; i < accessor.count; i += 1) {
    for (let c = 0; c < components; c += 1) {
      const at = start + i * stride + c * elementSize;
      if (at + elementSize > bin.byteLength) fail('accessor runs past the geometry buffer');
      let value;
      switch (accessor.componentType) {
        case 5126: value = view.getFloat32(at, true); break;
        case 5121: value = view.getUint8(at) / 255; break;
        case 5120: value = Math.max(view.getInt8(at) / 127, -1); break;
        case 5123: value = view.getUint16(at, true) / 65535; break;
        case 5122: value = Math.max(view.getInt16(at, true) / 32767, -1); break;
        default: value = view.getUint32(at, true) / 4294967295;
      }
      out[i * components + c] = value;
    }
  }
  return { values: out, components, count: accessor.count, componentType: accessor.componentType };
}

function readIndices(json, bin, index) {
  const accessor = json.accessors?.[index];
  if (!accessor || accessor.type !== 'SCALAR' || !Number.isInteger(accessor.bufferView) || accessor.sparse) return null;
  if (accessor.componentType !== 5121 && accessor.componentType !== 5123 && accessor.componentType !== 5125) return null;
  const bufferView = json.bufferViews[accessor.bufferView];
  const elementSize = COMPONENT_SIZE.get(accessor.componentType);
  if (!bufferView) return null;
  const stride = bufferView.byteStride || elementSize;
  const start = (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0) + (json.buffers?.[bufferView.buffer ?? 0]?.byteOffset ?? 0);
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = new Uint32Array(accessor.count);
  for (let i = 0; i < accessor.count; i += 1) {
    const at = start + i * stride;
    if (at + elementSize > bin.byteLength) fail('index accessor runs past the geometry buffer');
    out[i] = elementSize === 1 ? view.getUint8(at) : elementSize === 2 ? view.getUint16(at, true) : view.getUint32(at, true);
  }
  return out;
}

function identity() {
  return new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

function multiplyColumnMajor(a, b) {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[col * 4 + row] =
        a[row] * b[col * 4] + a[4 + row] * b[col * 4 + 1] + a[8 + row] * b[col * 4 + 2] + a[12 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

function localMatrix(node) {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) return Float64Array.from(node.matrix);
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;
  return new Float64Array([
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ]);
}

function effectiveBudget(refs) {
  for (const [minimumRefs, triangles] of INSTANCE_BUDGETS) {
    if (refs >= minimumRefs) return triangles;
  }
  return Infinity;
}

function appendView(state, bytes, target) {
  const pad = (4 - (state.total & 3)) & 3;
  if (pad) {
    state.chunks.push(state.zeroPad.subarray(0, pad));
    state.total += pad;
  }
  const byteOffset = state.total;
  state.json.bufferViews.push({ buffer: 0, byteOffset, byteLength: bytes.byteLength, ...(target ? { target } : {}) });
  state.chunks.push(bytes);
  state.total += bytes.byteLength;
  return state.json.bufferViews.length - 1;
}

function addFloatAccessor(state, values, components, target = ARRAY_BUFFER) {
  const bytes = Buffer.from(values.buffer, values.byteOffset, values.byteLength);
  const bufferView = appendView(state, bytes, target);
  const type = components === 1 ? 'SCALAR' : components === 2 ? 'VEC2' : components === 3 ? 'VEC3' : components === 4 ? 'VEC4' : components === 16 ? 'MAT4' : null;
  if (!type) fail(`unsupported float accessor width ${components}`);
  const accessor = { bufferView, componentType: FLOAT, count: values.length / components, type };
  state.json.accessors.push(accessor);
  return state.json.accessors.length - 1;
}

function addQuantizedAccessor(state, values, componentType, type, normalized = true) {
  const bytes = Buffer.from(values.buffer, values.byteOffset, values.byteLength);
  const bufferView = appendView(state, bytes, ARRAY_BUFFER);
  const accessor = {
    bufferView,
    componentType,
    count: values.length / TYPE_COMPONENTS.get(type),
    type,
    ...(normalized ? { normalized: true } : {}),
  };
  state.json.accessors.push(accessor);
  return state.json.accessors.length - 1;
}

function addIndexAccessor(state, indices, vertexCount) {
  const useShort = vertexCount <= 65535;
  const values = useShort ? new Uint16Array(indices) : new Uint32Array(indices);
  const bufferView = appendView(state, Buffer.from(values.buffer, values.byteOffset, values.byteLength), ELEMENT_ARRAY_BUFFER);
  state.json.accessors.push({
    bufferView,
    componentType: useShort ? 5123 : 5125,
    count: values.length,
    type: 'SCALAR',
  });
  return state.json.accessors.length - 1;
}

function compactVertices(MeshoptSimplifier, indices, attributes) {
  const [remap, unique] = MeshoptSimplifier.compactMesh(indices);
  const compacted = {};
  for (const [key, entry] of Object.entries(attributes)) {
    const source = entry.values;
    const components = entry.components;
    const target = new Float32Array(unique * components);
    for (let i = 0; i < unique; i += 1) {
      const old = remap[i];
      target.set(source.subarray(old * components, old * components + components), i * components);
    }
    compacted[key] = { values: target, components, componentType: FLOAT };
  }
  return { indices, attributes: compacted, count: unique };
}

function simplifyIndices(MeshoptSimplifier, indices, positions, targetIndexCount, onLog) {
  let best = indices;
  // First ask for a topology-preserving simplification.  Only when that cannot
  // approach a very small repeated-prop budget do we relax the error bound.
  for (const error of [0.01, 0.04, 0.12]) {
    const [result] = MeshoptSimplifier.simplify(indices, positions, 3, targetIndexCount, error);
    if (result.length < best.length) best = result;
    if (best.length <= targetIndexCount) return best;
  }
  const [permissive] = MeshoptSimplifier.simplify(indices, positions, 3, targetIndexCount, 0.2, ['Permissive']);
  if (permissive.length < best.length) best = permissive;
  if (best.length > targetIndexCount * 1.5) {
    onLog?.(`budget ${indices.length / 3} -> ${targetIndexCount / 3} reached ${best.length / 3} triangles`);
  }
  return best;
}

function preserveImages(sourceJson, sourceBin, state, options, report) {
  const images = sourceJson.images ?? [];
  const output = [];
  let originalBytes = 0;
  let outputBytes = 0;
  let preserved = 0;
  for (let i = 0; i < images.length; i += 1) {
    const image = images[i];
    if (!Number.isInteger(image.bufferView)) {
      output.push(image);
      continue;
    }
    const view = sourceJson.bufferViews[image.bufferView];
    if (!view) fail(`image ${i} references a missing buffer view`);
    const start = (view.byteOffset ?? 0) + (sourceJson.buffers?.[view.buffer ?? 0]?.byteOffset ?? 0);
    if (start + view.byteLength > sourceBin.byteLength) fail(`image ${i} runs past the geometry buffer`);
    const original = sourceBin.subarray(start, start + view.byteLength);
    originalBytes += original.byteLength;
    outputBytes += original.byteLength;
    preserved += 1;
    const bufferView = appendView(state, Buffer.from(original));
    output.push({ ...image, bufferView });
    options.onProgress?.('textures', (i + 1) / images.length);
    if ((i + 1) % 24 === 0 && global.gc) global.gc();
  }
  state.json.images = output;
  report.textures = images.length;
  report.texturesCompressed = 0;
  report.texturesPreserved = preserved;
  report.textureBytesBefore = originalBytes;
  report.textureBytesAfter = outputBytes;
}

async function compressImages(sourceJson, sourceBin, state, options, report, sharp) {
  const images = sourceJson.images ?? [];
  if (!images.length) return;
  const max = options.textureMax ?? 384;
  const output = [];
  let originalBytes = 0;
  let outputBytes = 0;
  let processed = 0;
  for (let i = 0; i < images.length; i += 1) {
    const image = images[i];
    if (!Number.isInteger(image.bufferView)) {
      output.push(image);
      continue;
    }
    const view = sourceJson.bufferViews[image.bufferView];
    const start = (view.byteOffset ?? 0) + (sourceJson.buffers?.[view.buffer ?? 0]?.byteOffset ?? 0);
    const original = sourceBin.subarray(start, start + view.byteLength);
    originalBytes += original.byteLength;
    let replacement = original;
    let mimeType = image.mimeType;
    try {
      const instance = sharp(original, { failOn: 'none', animated: false });
      const meta = await instance.metadata();
      const oversized = Math.max(meta.width ?? 0, meta.height ?? 0) > max;
      const heavy = original.byteLength > 96 * 1024;
      if (oversized || heavy) {
        let pipeline = sharp(original, { failOn: 'none', animated: false }).rotate().resize({
          width: max, height: max, fit: 'inside', withoutEnlargement: true,
        });
        let nextMime;
        if (meta.format === 'jpeg') {
          pipeline = pipeline.jpeg({ quality: 74, chromaSubsampling: '4:2:0' });
          nextMime = 'image/jpeg';
        } else if (meta.format === 'png') {
          try {
            pipeline = pipeline.png({ compressionLevel: 9, palette: true, quality: 82, effort: 5 });
            const probe = await pipeline.clone().toBuffer({ resolveWithObject: true });
            if (probe.data.length < original.byteLength || oversized) {
              replacement = probe.data;
              mimeType = 'image/png';
            }
          } catch {
            pipeline = sharp(original, { failOn: 'none', animated: false }).rotate().resize({
              width: max, height: max, fit: 'inside', withoutEnlargement: true,
            }).png({ compressionLevel: 9, effort: 6 });
            nextMime = 'image/png';
          }
        } else if (meta.format === 'webp') {
          pipeline = pipeline.webp({ quality: 74 });
          nextMime = 'image/webp';
        } else if (meta.format === 'avif') {
          pipeline = pipeline.avif({ quality: 52, effort: 3 });
          nextMime = 'image/avif';
        }
        if (nextMime) {
          const encoded = await pipeline.toBuffer();
          if (encoded.byteLength < original.byteLength) {
            replacement = encoded;
            mimeType = nextMime;
          }
        }
      }
    } catch (error) {
      options.onLog?.(`texture ${i} kept unchanged: ${error?.message ?? error}`);
    }
    if (replacement !== original) processed += 1;
    outputBytes += replacement.byteLength;
    const bufferView = appendView(state, Buffer.from(replacement));
    output.push({ ...image, bufferView, mimeType });
    options.onProgress?.('textures', (i + 1) / images.length);
    if ((i + 1) % 24 === 0 && global.gc) global.gc();
  }
  state.json.images = output;
  report.textures = images.length;
  report.texturesCompressed = processed;
  report.textureBytesBefore = originalBytes;
  report.textureBytesAfter = outputBytes;
}

/**
 * Prepare OpenSKP's instanced GLB for the browser.
 *
 * The default `precision` mode only reorganises that already-lossless export:
 * all unique vertex/index data and every embedded image byte are copied
 * unchanged, while placements become full 4x4 GPU-instancing batches. A full
 * matrix keeps SketchUp's sheared transforms instead of decomposing to TRS.
 * `fast` opts into triangle simplification and lossy texture compression for a
 * lower-memory preview.  The source SKP and OpenSKP's GLB are never modified.
 */
export async function exportPreviewGlb(input, options = {}) {
  const started = performance.now();
  const report = {};
  const onProgress = options.onProgress;
  const quality = options.quality === 'fast' ? 'fast' : 'precision';
  const fastQuality = quality === 'fast';
  const { MeshoptSimplifier, sharp } = fastQuality ? await getFastDependencies() : {};
  report.quality = fastQuality ? 'fast-preview' : 'precision';
  onProgress?.('parse', 0);
  const { json: sourceJson, bin: sourceBin } = readGlb(input);
  onProgress?.('parse', 1);
  const sourceNodes = sourceJson.nodes ?? [];
  const sourceMeshes = sourceJson.meshes ?? [];
  const scene = sourceJson.scenes?.[sourceJson.scene ?? 0] ?? sourceJson.scenes?.[0];
  const roots = scene?.nodes ?? (sourceNodes.length ? [0] : []);

  const refs = new Uint32Array(sourceMeshes.length);
  let visitedNodes = 0;
  {
    const stack = [...roots];
    while (stack.length) {
      const nodeIndex = stack.pop();
      const node = sourceNodes[nodeIndex];
      if (!node) continue;
      visitedNodes += 1;
      if (Number.isInteger(node.mesh)) {
        if (!sourceMeshes[node.mesh]) fail(`node ${nodeIndex} references missing mesh ${node.mesh}`);
        refs[node.mesh] += 1;
      }
      if (node.children) for (const child of node.children) stack.push(child);
    }
  }

  const state = {
    total: 0,
    chunks: [],
    zeroPad: Buffer.alloc(4),
    json: {
      asset: { version: '2.0', generator: 'dsh-su-studio SKP preview proxy' },
      scene: 0,
      scenes: [{ name: 'SKP Preview', nodes: [0] }],
      nodes: [{ name: 'ROOT', children: [] }],
      meshes: [],
      accessors: [],
      bufferViews: [],
      buffers: [],
    },
  };
  if (sourceJson.samplers) state.json.samplers = sourceJson.samplers;
  if (sourceJson.textures) state.json.textures = sourceJson.textures;
  if (sourceJson.materials) state.json.materials = sourceJson.materials;
  state.json.extensionsUsed = [...new Set([...(sourceJson.extensionsUsed ?? []).filter((name) => name !== 'EXT_mesh_gpu_instancing'), FULL_INSTANCING_EXTENSION])];

  let originalUniqueTriangles = 0;
  let keptUniqueTriangles = 0;
  let simplifiedResources = 0;
  let maxTransformResidual = 0;
  const proxyTrianglesByMesh = new Uint32Array(sourceMeshes.length);

  for (let meshIndex = 0; meshIndex < sourceMeshes.length; meshIndex += 1) {
    if (!refs[meshIndex]) continue;
    const sourceMesh = sourceMeshes[meshIndex];
    const primitives = [];
    let meshOriginalTriangles = 0;
    for (const primitive of sourceMesh.primitives ?? []) {
      if ((primitive.mode ?? 4) !== 4) fail(`mesh ${meshIndex} has a non-triangle primitive`);
      const position = readFloatAccessor(sourceJson, sourceBin, primitive.attributes?.POSITION);
      const normal = readFloatAccessor(sourceJson, sourceBin, primitive.attributes?.NORMAL);
      const uv = readFloatAccessor(sourceJson, sourceBin, primitive.attributes?.TEXCOORD_0);
      const indices = readIndices(sourceJson, sourceBin, primitive.indices);
      if (!position || position.components !== 3 || position.componentType !== FLOAT) {
        fail(`mesh ${meshIndex} uses an unsupported POSITION layout`);
      }
      if (!normal || normal.count !== position.count || normal.components !== 3) {
        fail(`mesh ${meshIndex} uses an unsupported NORMAL layout`);
      }
      if (!indices || indices.length % 3 !== 0) fail(`mesh ${meshIndex} has no usable triangle index buffer`);
      if (uv && (uv.count !== position.count || uv.components !== 2)) fail(`mesh ${meshIndex} has mismatched UVs`);
      const triangles = indices.length / 3;
      meshOriginalTriangles += triangles;
      primitives.push({ primitive, position, normal, uv, indices, triangles });
    }
    const budget = effectiveBudget(refs[meshIndex]);
    const simplify = fastQuality && meshOriginalTriangles > budget;
    let targetTotalTriangles = meshOriginalTriangles;
    if (simplify) {
      targetTotalTriangles = 0;
      for (const item of primitives) {
        const share = Math.max(1, Math.floor((budget * item.triangles) / meshOriginalTriangles));
        item.targetTriangles = Math.min(item.triangles, share);
        targetTotalTriangles += item.targetTriangles;
      }
      simplifiedResources += 1;
    }
    const outPrimitives = [];
    for (const item of primitives) {
      originalUniqueTriangles += item.triangles;
      let { indices, position, normal, uv } = item;
      let vertexCount = position.count;
      if (simplify && item.targetTriangles < item.triangles) {
        const targetIndexCount = Math.max(3, item.targetTriangles * 3);
        indices = simplifyIndices(MeshoptSimplifier, indices, position.values, targetIndexCount, options.onLog);
        const compacted = compactVertices(MeshoptSimplifier, indices, {
          position,
          normal,
          ...(uv ? { uv } : {}),
        });
        indices = compacted.indices;
        position = compacted.attributes.position;
        normal = compacted.attributes.normal;
        uv = compacted.attributes.uv;
        vertexCount = compacted.count;
      }
      const triangles = indices.length / 3;
      keptUniqueTriangles += triangles;
      proxyTrianglesByMesh[meshIndex] += triangles;
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      const p = position.values;
      for (let i = 0; i < vertexCount; i += 1) {
        for (let c = 0; c < 3; c += 1) {
          const v = p[i * 3 + c];
          if (v < min[c]) min[c] = v;
          if (v > max[c]) max[c] = v;
        }
      }
      const positionAccessor = addFloatAccessor(state, position.values, 3);
      state.json.accessors[positionAccessor].min = min;
      state.json.accessors[positionAccessor].max = max;
      const attributes = {
        POSITION: positionAccessor,
        NORMAL: addFloatAccessor(state, normal.values, 3),
      };
      if (uv) attributes.TEXCOORD_0 = addFloatAccessor(state, uv.values, 2);
      const outPrimitive = {
        attributes,
        indices: addIndexAccessor(state, indices, vertexCount),
        mode: 4,
      };
      if (Number.isInteger(item.primitive.material)) outPrimitive.material = item.primitive.material;
      if (item.primitive.extensions) outPrimitive.extensions = item.primitive.extensions;
      outPrimitives.push(outPrimitive);
      report.trianglesAfterMesh = keptUniqueTriangles;
    }
    state.json.meshes.push({ ...(sourceMesh.name !== undefined ? { name: sourceMesh.name } : {}), primitives: outPrimitives });
    onProgress?.('simplify', (meshIndex + 1) / sourceMeshes.length);
  }
  report.originalUniqueTriangles = originalUniqueTriangles;
  report.keptUniqueTriangles = keptUniqueTriangles;
  report.simplifiedResources = simplifiedResources;

  // Flatten the deep scene graph into one instanced node per material mesh.
  // Each copy still receives its exact accumulated world transform.
  const slots = new Map();
  for (let mesh = 0; mesh < refs.length; mesh += 1) {
    if (!refs[mesh]) continue;
    slots.set(mesh, {
      count: refs[mesh],
      used: 0,
      matrices: new Float32Array(refs[mesh] * 16),
      name: null,
    });
  }
  let traversed = 0;
  {
    const stack = [];
    const pushFrame = (nodeIndex, parent) => {
      const node = sourceNodes[nodeIndex];
      if (!node) return;
      const world = multiplyColumnMajor(parent, localMatrix(node));
      if (Number.isInteger(node.mesh)) {
        const slot = slots.get(node.mesh);
        const at = slot.used;
        // Copy all sixteen entries instead of decomposing to TRS. glTF node
        // matrices use the same column-major layout as world above.
        for (let entry = 0; entry < 16; entry += 1) {
          const value = world[entry];
          slot.matrices[at * 16 + entry] = value;
          const residual = Math.abs(value - slot.matrices[at * 16 + entry]) / Math.max(Math.abs(value), 1);
          if (residual > maxTransformResidual) maxTransformResidual = residual;
        }
        slot.used += 1;
        traversed += 1;
        if (slot.name === null) slot.name = node.name ?? sourceMeshes[node.mesh].name ?? `Mesh_${node.mesh}`;
      }
      stack.push({ world, children: node.children ?? [], cursor: 0 });
    };
    for (const root of [...roots].reverse()) pushFrame(root, identity());
    while (stack.length) {
      const frame = stack[stack.length - 1];
      if (frame.cursor < frame.children.length) {
        const child = frame.children[frame.cursor++];
        pushFrame(child, frame.world);
      } else {
        stack.pop();
      }
    }
  }
  let newMeshIndex = 0;
  let instancedNodes = 0;
  let proxyTriangles = 0;
  for (let mesh = 0; mesh < sourceMeshes.length; mesh += 1) {
    if (!refs[mesh]) continue;
    const slot = slots.get(mesh);
    if (!slot || slot.used !== slot.count) fail(`scene traversal mismatch for mesh ${mesh}`);
    proxyTriangles += proxyTrianglesByMesh[mesh] * refs[mesh];
    // Even a single placement uses the full-matrix extension: Object3D's
    // matrix setter also decomposes node.matrix into TRS and would lose shear.
    const matrix = addFloatAccessor(state, slot.matrices, 16);
    const node = {
      name: slot.name ?? `Mesh_${mesh}`,
      mesh: newMeshIndex,
      extensions: { [FULL_INSTANCING_EXTENSION]: { attributes: { MATRIX: matrix } } },
    };
    instancedNodes += 1;
    state.json.nodes.push(node);
    state.json.nodes[0].children.push(state.json.nodes.length - 1);
    newMeshIndex += 1;
  }
  report.originalNodes = visitedNodes;
  report.keptNodes = state.json.nodes.length;
  report.instancedNodes = instancedNodes;
  report.maxTransformResidual = maxTransformResidual;
  report.placedTriangleInstances = traversed;
  report.originalPlacedTriangles = Math.round(traversed * 0); // replaced below with exact world placements
  // Exact placed-triangle counts use the original resource sizes.
  {
    let placed = 0;
    for (let mesh = 0; mesh < sourceMeshes.length; mesh += 1) {
      if (!refs[mesh]) continue;
      let count = 0;
      for (const primitive of sourceMeshes[mesh].primitives ?? []) count += (sourceJson.accessors?.[primitive.indices]?.count ?? 0) / 3;
      placed += count * refs[mesh];
    }
    report.originalPlacedTriangles = placed;
  }
  report.proxyPlacedTriangles = proxyTriangles;
  report.meshes = state.json.meshes.length;
  report.materials = state.json.materials?.length ?? 0;
  options.onLog?.(`geometry ready: ${keptUniqueTriangles} unique / ${proxyTriangles} placed triangles, ${report.simplifiedResources} resources simplified`);
  onProgress?.('instances', 1);

  if (fastQuality) await compressImages(sourceJson, sourceBin, state, options, report, sharp);
  else preserveImages(sourceJson, sourceBin, state, options, report);
  onProgress?.('write', 0);
  state.json.buffers = [{ byteLength: state.total }];
  const output = writeGlb(state.json, Buffer.concat(state.chunks, state.total));
  report.outputBytes = output.byteLength;
  report.elapsedMs = Math.round(performance.now() - started);
  report.textureMax = fastQuality ? (options.textureMax ?? 384) : null;
  onProgress?.('write', 1);
  return { glb: output, report };
}

function stripColorizedPreviewExtras(material) {
  const nextMaterial = { ...material };
  const extras = nextMaterial.extras;
  if (extras && typeof extras === 'object') {
    const nextExtras = { ...extras };
    const sketchup = nextExtras.sketchup;
    if (sketchup && typeof sketchup === 'object') {
      const nextSketchup = { ...sketchup };
      delete nextSketchup.colorized;
      delete nextSketchup.colorize_type;
      delete nextSketchup.avg_color;
      if (Object.keys(nextSketchup).length > 0) nextExtras.sketchup = nextSketchup;
      else delete nextExtras.sketchup;
    }
    if (Object.keys(nextExtras).length > 0) nextMaterial.extras = nextExtras;
    else delete nextMaterial.extras;
  }
  return nextMaterial;
}

function deferColorizedPngMaterials(textures, materials) {
  const outputTextures = [...textures];
  const variants = new Map();
  let deferred = 0;
  const outputMaterials = materials.map((material) => {
    const pbr = material?.pbrMetallicRoughness;
    const textureRef = pbr?.baseColorTexture;
    if (!textureRef || typeof textureRef.index !== 'number' || textureRef.index < 0 || textureRef.index >= textures.length) return material;
    const sketchup = material?.extras?.sketchup;
    if (!sketchup?.colorized) return material;
    const texture = textures[textureRef.index];
    if (texture?.mimeType !== 'image/png') return material;

    const factor = Array.isArray(pbr.baseColorFactor) ? pbr.baseColorFactor : [1, 1, 1, 1];
    const targetRgb = [0, 1, 2].map((channel) => Math.max(0, Math.min(255, Math.round((factor[channel] ?? 1) * 255))));
    const colorizeType = Number(sketchup.colorize_type ?? 0) | 0;
    const avgColor = Array.isArray(sketchup.avg_color) && sketchup.avg_color.length >= 3
      ? sketchup.avg_color.slice(0, 3).map(Number)
      : null;
    const avgRgb = avgColor?.every(Number.isFinite)
      ? avgColor.map((channel) => Math.max(0, Math.min(255, channel | 0)))
      : undefined;
    const key = `${textureRef.index}:${colorizeType}:${targetRgb.join(',')}:${avgRgb?.join(',') ?? ''}`;
    let variantIndex = variants.get(key);
    if (variantIndex === undefined) {
      variantIndex = outputTextures.length;
      outputTextures.push({
        ...texture,
        previewTint: { targetRgb, colorizeType, ...(avgRgb ? { avgRgb } : {}) },
      });
      variants.set(key, variantIndex);
    }
    const stripped = stripColorizedPreviewExtras(material);
    stripped.pbrMetallicRoughness = {
      ...pbr,
      baseColorFactor: [1, 1, 1, factor.length > 3 ? factor[3] : 1],
      baseColorTexture: { ...textureRef, index: variantIndex },
    };
    deferred += 1;
    return stripped;
  });
  return { textures: outputTextures, materials: outputMaterials, deferred };
}

async function encodeSceneTexture(texture, sharp, maxEdge, webpQuality, colorizer) {
  if (!texture?.data?.byteLength) return { bytes: emptyBytes(texture?.data), mimeType: texture?.mimeType, encoded: false };
  const data = texture.data;
  const original = Buffer.from(data.buffer, data.byteOffset ?? 0, data.byteLength);
  const sourceMime = texture.mimeType || 'image/jpeg';
  if (texture.previewTint) {
    if (!colorizer?.colorizeImageU8 || !colorizer?.decodePngRgba) {
      throw new Error('this OpenSKP install is missing the colorized-texture preview patch; run `npm install` or `npm run postinstall`');
    }
    const { width, height, rgba } = colorizer.decodePngRgba(data);
    let keepAlpha = false;
    for (let pixel = 0; pixel < width * height; pixel += 1) {
      if (rgba[pixel * 4 + 3] < 255) {
        keepAlpha = true;
        break;
      }
    }
    const { targetRgb, colorizeType, avgRgb } = texture.previewTint;
    const tinted = colorizer.colorizeImageU8(rgba, width, height, targetRgb, colorizeType, keepAlpha, undefined, avgRgb);
    const raw = { raw: { width, height, channels: keepAlpha ? 4 : 3 } };
    const { data: encoded } = await sharp(Buffer.from(tinted.buffer, tinted.byteOffset, tinted.byteLength), { ...raw, failOn: 'none' })
      .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: webpQuality, effort: 4, smartSubsample: true })
      .toBuffer({ resolveWithObject: true });
    return { bytes: encoded, mimeType: 'image/webp', encoded: true };
  }
  try {
    const { data: encoded } = await sharp(original, { failOn: 'none', animated: false })
      .rotate()
      .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: webpQuality, effort: 4, smartSubsample: true })
      .toBuffer({ resolveWithObject: true });
    if (encoded.byteLength < original.byteLength) return { bytes: encoded, mimeType: 'image/webp', encoded: true };
  } catch {
    // Keep the original when an individual image is malformed or unsupported;
    // one bad texture must not discard an otherwise useful preview.
  }
  return { bytes: original, mimeType: sourceMime, encoded: false };
}

function emptyBytes(value) {
  if (!value) return Buffer.alloc(0);
  return Buffer.from(value.buffer, value.byteOffset ?? 0, value.byteLength);
}

async function prepareSceneTextures(scene, state, options, report, sharp, fastQuality) {
  const started = performance.now();
  const colorizer = await import('openskp');
  const { resolveGltfTextures } = colorizer;
  if (typeof resolveGltfTextures !== 'function' || typeof colorizer.colorizeImageU8 !== 'function' || typeof colorizer.decodePngRgba !== 'function') {
    fail('this OpenSKP install is missing the compact preview patch; run `npm install` or `npm run postinstall`');
  }
  options.onProgress?.('textures', 0);
  const deferred = deferColorizedPngMaterials(scene.textures ?? [], scene.gltfMaterials ?? []);
  const resolved = resolveGltfTextures(
    deferred.textures,
    deferred.materials,
    true,
    (level, message) => { if (level !== 'debug') options.onLog?.(message); },
  );
  const textures = resolved?.textures ?? [];
  state.json.materials = resolved?.materials ?? [];
  const maxEdge = Number(options.textureMax) > 0
    ? Math.round(Number(options.textureMax))
    : DEFAULT_PREVIEW_TEXTURE_MAX[fastQuality ? 'fast' : 'precision'];
  const webpQuality = Number(options.textureQuality) >= 1 && Number(options.textureQuality) <= 100
    ? Math.round(Number(options.textureQuality))
    : fastQuality ? 70 : DEFAULT_WEBP_QUALITY;
  const resolvedAt = performance.now();
  if (!textures.length) {
    report.textures = 0;
    report.texturesCompressed = 0;
    report.texturesPreserved = 0;
    report.textureBytesBefore = 0;
    report.textureBytesAfter = 0;
    report.textureMax = maxEdge;
    report.textureQuality = webpQuality;
    report.textureResolveMs = Math.round(resolvedAt - started);
    report.textureEncodeMs = 0;
    return;
  }

  const results = new Array(textures.length);
  const requested = Math.round(Number(options.textureConcurrency));
  const concurrency = Math.max(1, Math.min(8, Number.isFinite(requested) && requested > 0 ? requested : 4));
  let next = 0;
  let completed = 0;
  const worker = async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= textures.length) return;
      const texture = textures[index];
      try {
        results[index] = await encodeSceneTexture(texture, sharp, maxEdge, webpQuality, colorizer);
      } catch (error) {
        if (texture?.previewTint) {
          throw new Error(`unable to tint texture ${index}${texture.filename ? ` ('${texture.filename}')` : ''}: ${error?.message ?? error}`, { cause: error });
        }
        options.onLog?.(`texture ${index} kept unchanged: ${error?.message ?? error}`);
        results[index] = { bytes: emptyBytes(texture?.data), mimeType: texture?.mimeType, encoded: false };
      }
      completed += 1;
      options.onProgress?.('textures', 0.04 + 0.96 * (completed / textures.length));
      if (completed % 24 === 0 && global.gc) global.gc();
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, textures.length) }, () => worker()));

  let originalBytes = 0;
  let outputBytes = 0;
  let compressed = 0;
  const output = [];
  for (let i = 0; i < results.length; i += 1) {
    const result = results[i];
    originalBytes += textures[i]?.data?.byteLength ?? 0;
    outputBytes += result.bytes.byteLength;
    if (result.encoded) compressed += 1;
    const bufferView = appendView(state, result.bytes);
    output.push({ bufferView, mimeType: result.mimeType });
  }
  state.json.images = output;
  state.json.textures = output.map((_, index) => ({ sampler: 0, source: index }));
  state.json.samplers = [{ wrapS: 10497, wrapT: 10497 }];
  report.textures = textures.length;
  report.texturesCompressed = compressed;
  report.texturesPreserved = textures.length - compressed;
  report.textureBytesBefore = originalBytes;
  report.textureBytesAfter = outputBytes;
  report.textureMax = maxEdge;
  report.textureQuality = webpQuality;
  report.textureResolveMs = Math.round(resolvedAt - started);
  report.textureEncodeMs = Math.round(performance.now() - resolvedAt);
}

/**
 * Export OpenSKP's compact instancing scene directly, without materialising
 * either the very large rich hierarchy or a second lossless GLB on disk.
 *
 * The default `precision` mode retains every triangle and placement, uses
 * uniform per-resource int16 position / int8 normal quantisation with an
 * adjusted full world matrix for each instance, and re-encodes embedded
 * textures as smaller WebPs (up to 2048px, quality 82) when that saves bytes.
 * `fast` additionally applies the legacy repeated-instance triangle budgets
 * and caps textures at 384px.  The source SKP is never modified.
 */
export async function exportScenePreview(scene, options = {}) {
  if (!scene || !Array.isArray(scene.meshResources)) fail('missing OpenSKP scene');
  if (!(scene.instanceBatches instanceof Map)) fail('scene was not built in compactInstances mode');
  const started = performance.now();
  const report = {};
  const onProgress = options.onProgress;
  const quality = options.quality === 'fast' ? 'fast' : 'precision';
  const fastQuality = quality === 'fast';
  const sharp = await getSharpDependency();
  const { MeshoptSimplifier } = fastQuality ? await getFastDependencies() : {};
  report.quality = fastQuality ? 'fast-preview' : 'precision';

  const state = {
    total: 0,
    chunks: [],
    zeroPad: Buffer.alloc(4),
    json: {
      asset: { version: '2.0', generator: 'dsh-su-studio SKP compact preview' },
      scene: 0,
      scenes: [{ name: 'SKP Preview', nodes: [0] }],
      nodes: [{ name: 'ROOT', children: [] }],
      meshes: [],
      materials: [],
      accessors: [],
      bufferViews: [],
      buffers: [],
      extensionsUsed: [FULL_INSTANCING_EXTENSION, 'KHR_mesh_quantization'],
      extensionsRequired: ['KHR_mesh_quantization'],
    },
  };

  let originalUniqueTriangles = 0;
  let keptUniqueTriangles = 0;
  let simplifiedResources = 0;
  let maxTransformResidual = 0;
  let originalPlacedTriangles = 0;
  let proxyPlacedTriangles = 0;
  let placedInstances = 0;
  let geometryBytesBefore = 0;
  let geometryBytesAfter = 0;
  let instancedNodes = 0;
  const resources = scene.meshResources;
  const batches = scene.instanceBatches;
  const putMatrix = (target, index, value) => {
    const stored = Math.fround(value);
    target[index] = stored;
    const residual = Math.abs(stored - value) / Math.max(Math.abs(value), 1);
    if (residual > maxTransformResidual) maxTransformResidual = residual;
  };

  onProgress?.('geometry', 0);
  for (let resourceIndex = 0; resourceIndex < resources.length; resourceIndex += 1) {
    const resource = resources[resourceIndex];
    const rawMatrices = batches.get(resource.id);
    if (!rawMatrices || rawMatrices.length === 0) continue;
    if (rawMatrices.length % 16 !== 0) fail(`resource ${resource.id} has a malformed instance batch`);
    const instanceCount = rawMatrices.length / 16;
    const sourcePrimitives = resource.primitives ?? [];
    let meshOriginalTriangles = 0;
    const decoded = [];
    for (const primitive of sourcePrimitives) {
      let position = primitive.positions;
      let normal = primitive.normals;
      let uv = primitive.uvs;
      let indices = primitive.indices;
      if (!(position instanceof Float32Array) || position.length % 3 !== 0) fail(`resource ${resource.id} has unsupported POSITION data`);
      if (!(normal instanceof Float32Array) || normal.length !== position.length) fail(`resource ${resource.id} has unsupported NORMAL data`);
      if (!(uv instanceof Float32Array) || uv.length !== (position.length / 3) * 2) fail(`resource ${resource.id} has unsupported UV data`);
      if (!(indices instanceof Uint32Array) || indices.length % 3 !== 0) fail(`resource ${resource.id} has unsupported index data`);
      const triangles = indices.length / 3;
      meshOriginalTriangles += triangles;
      const vertexCount = position.length / 3;
      geometryBytesBefore += position.byteLength + normal.byteLength + uv.byteLength
        + indices.length * (vertexCount <= 65535 ? 2 : 4);
      decoded.push({ primitive, position, normal, uv, indices, triangles });
    }
    const budget = effectiveBudget(instanceCount);
    const simplify = fastQuality && meshOriginalTriangles > budget;
    let targetTotalTriangles = meshOriginalTriangles;
    if (simplify) {
      targetTotalTriangles = 0;
      for (const item of decoded) {
        const share = Math.max(1, Math.floor((budget * item.triangles) / meshOriginalTriangles));
        item.targetTriangles = Math.min(item.triangles, share);
        targetTotalTriangles += item.targetTriangles;
      }
      simplifiedResources += 1;
    }

    const processed = [];
    let resourceTrianglesBefore = 0;
    for (const item of decoded) {
      originalUniqueTriangles += item.triangles;
      resourceTrianglesBefore += item.triangles;
      let { indices, position, normal, uv } = item;
      let vertexCount = position.length / 3;
      if (simplify && item.targetTriangles < item.triangles) {
        const targetIndexCount = Math.max(3, item.targetTriangles * 3);
        indices = simplifyIndices(MeshoptSimplifier, indices, position, targetIndexCount, options.onLog);
        const compacted = compactVertices(MeshoptSimplifier, indices, {
          position: { values: position, components: 3 },
          normal: { values: normal, components: 3 },
          uv: { values: uv, components: 2 },
        });
        indices = compacted.indices;
        position = compacted.attributes.position.values;
        normal = compacted.attributes.normal.values;
        uv = compacted.attributes.uv.values;
        vertexCount = compacted.count;
      }
      const triangles = indices.length / 3;
      processed.push({ ...item, indices, position, normal, uv, triangles, vertexCount });
    }
    originalPlacedTriangles += resourceTrianglesBefore * instanceCount;
    keptUniqueTriangles += processed.reduce((sum, item) => sum + item.triangles, 0);
    proxyPlacedTriangles += processed.reduce((sum, item) => sum + item.triangles, 0) * instanceCount;

    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const item of processed) {
      const values = item.position;
      for (let i = 0; i < values.length; i += 3) {
        for (let c = 0; c < 3; c += 1) {
          const value = values[i + c];
          if (value < min[c]) min[c] = value;
          if (value > max[c]) max[c] = value;
        }
      }
    }
    const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    const largestSpan = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    const positionScale = largestSpan > 0 ? largestSpan / 2 / 32767 : 1;
    // glTF normalized int16 positions decode into [-1, 1], so the node matrix
    // has to restore the half-span (not one quantization step) after scaling.
    const positionRange = positionScale * 32767;

    const outPrimitives = [];
    for (const item of processed) {
      const vertexCount = item.vertexCount;
      const qPosition = new Int16Array(vertexCount * 3);
      const qNormal = new Int8Array(vertexCount * 3);
      const qMin = [32767, 32767, 32767];
      const qMax = [-32768, -32768, -32768];
      for (let i = 0; i < vertexCount * 3; i += 1) {
        const c = i % 3;
        let q = Math.round((item.position[i] - center[c]) / positionScale);
        if (q > 32767) q = 32767;
        else if (q < -32767) q = -32767;
        qPosition[i] = q;
        if (q < qMin[c]) qMin[c] = q;
        if (q > qMax[c]) qMax[c] = q;
        let n = Math.round(item.normal[i] * 127);
        if (n > 127) n = 127;
        else if (n < -127) n = -127;
        qNormal[i] = n;
      }
      const positionAccessor = addQuantizedAccessor(state, qPosition, 5122, 'VEC3', true);
      state.json.accessors[positionAccessor].min = qMin;
      state.json.accessors[positionAccessor].max = qMax;
      const attributes = {
        POSITION: positionAccessor,
        NORMAL: addQuantizedAccessor(state, qNormal, 5120, 'VEC3', true),
        TEXCOORD_0: addFloatAccessor(state, item.uv, 2),
      };
      const outPrimitive = {
        attributes,
        indices: addIndexAccessor(state, item.indices, vertexCount),
        mode: 4,
      };
      if (Number.isInteger(item.primitive.materialIndex)) outPrimitive.material = item.primitive.materialIndex;
      if (item.primitive.extensions) outPrimitive.extensions = item.primitive.extensions;
      outPrimitives.push(outPrimitive);
      geometryBytesAfter += qPosition.byteLength + qNormal.byteLength + item.uv.byteLength
        + item.indices.length * (vertexCount <= 65535 ? 2 : 4);
    }
    const meshIndex = state.json.meshes.length;
    state.json.meshes.push({
      ...(resource.definitionName || resource.id !== undefined ? { name: resource.definitionName || String(resource.id) } : {}),
      primitives: outPrimitives,
    });

    const adjusted = new Float32Array(instanceCount * 16);
    for (let i = 0; i < instanceCount; i += 1) {
      const offset = i * 16;
      for (let row = 0; row < 4; row += 1) {
        const a = rawMatrices[offset + row];
        const b = rawMatrices[offset + 4 + row];
        const c = rawMatrices[offset + 8 + row];
        const t = rawMatrices[offset + 12 + row];
        putMatrix(adjusted, offset + row, a * positionRange);
        putMatrix(adjusted, offset + 4 + row, b * positionRange);
        putMatrix(adjusted, offset + 8 + row, c * positionRange);
        putMatrix(adjusted, offset + 12 + row, a * center[0] + b * center[1] + c * center[2] + t);
      }
    }
    const matrix = addFloatAccessor(state, adjusted, 16);
    state.json.nodes.push({
      name: resource.definitionName || `Mesh_${resource.id}`,
      mesh: meshIndex,
      extensions: { [FULL_INSTANCING_EXTENSION]: { attributes: { MATRIX: matrix } } },
    });
    state.json.nodes[0].children.push(state.json.nodes.length - 1);
    instancedNodes += 1;
    placedInstances += instanceCount;
    onProgress?.('geometry', 0.03 + 0.7 * ((resourceIndex + 1) / resources.length));
  }

  report.originalUniqueTriangles = originalUniqueTriangles;
  report.keptUniqueTriangles = keptUniqueTriangles;
  report.simplifiedResources = simplifiedResources;
  report.originalPlacedTriangles = originalPlacedTriangles;
  report.proxyPlacedTriangles = proxyPlacedTriangles;
  report.originalNodes = placedInstances;
  report.keptNodes = state.json.nodes.length;
  report.instancedNodes = instancedNodes;
  report.meshes = state.json.meshes.length;
  report.maxTransformResidual = maxTransformResidual;
  report.geometryBytesBefore = geometryBytesBefore;
  report.geometryBytesAfter = geometryBytesAfter;
  report.geometryQuantization = 'int16-position+int8-normal';
  options.onLog?.(`compact geometry ready: ${keptUniqueTriangles} unique triangles, ${instancedNodes} instancing batches, ${geometryBytesBefore} -> ${geometryBytesAfter} bytes`);
  onProgress?.('instances', 1);

  await prepareSceneTextures(scene, state, options, report, sharp, fastQuality);
  report.materials = state.json.materials.length;
  report.elapsedMs = Math.round(performance.now() - started);
  onProgress?.('write', 0);
  state.json.buffers = [{ byteLength: state.total }];
  const output = writeGlbChunks(state.json, state.chunks, state.total);
  report.outputBytes = output.byteLength;
  onProgress?.('write', 1);
  return { glb: output, report };
}
