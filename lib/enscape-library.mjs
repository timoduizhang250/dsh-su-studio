/**
 * Offline Enscape catalog → faceted Hew outline proxies (with box fallback).
 *
 * The offline library ships encrypted geometry (`ENS_buffer`), but its asset
 * metadata, preview JPEGs, glTF node transforms and low-poly Outline mesh are
 * readable. This module turns the Outline tail (vertex + index pools) into a
 * lightweight faceted stand-in for Hew, along with a searchable catalog, source
 * thumbnail and preview-colour swatch. It never decrypts the source buffers.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { ENSCAPE_ASSET_NAMESPACE, patchEnscapeAssetDefinitions } from './enscape-skp-export.mjs';

export const DEFAULT_LIBRARY_ROOT = 'E:\\Enscape离线资源库';
export const DEFAULT_CACHE_DIR = path.join(os.homedir(), '.dsh', 'enscape-proxy');
export const PROXY_TAG = 'Enscape代理';
const ENSCAPE_LINK_SOURCE = 'REMOTE';
export const PROXY_NOTE = '离线资源库的近似轮廓代理（由元数据的低模 Outline 重建，不是源精细网格）';
export const BOX_PROXY_NOTE = '离线资源库的近似代理方块（按源 glTF 包围盒生成，非原始网格）';
const INDEX_VERSION = 2;
const OUTLINE_VERTEX_COUNT_OFFSET = 0x60;
const OUTLINE_VERTICES_START = 0x9e;
const OUTLINE_VERTEX_STRIDE = 21;
const OUTLINE_INDEX_COUNT_OFFSET = 0x16;
const OUTLINE_INDICES_START = 0x1b;
const MAX_OUTLINE_VERTICES = 200000;
const MAX_OUTLINE_INDICES = 2000000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const execFileAsync = promisify(execFile);

export function stripBom(text) {
  const value = String(text);
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

function identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

// glTF matrices are column-major: m[column * 4 + row].
function multiply(a, b) {
  const out = new Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = sum;
    }
  }
  return out;
}

function fromTrs(node) {
  const [tx, ty, tz] = node.translation || [0, 0, 0];
  const [x, y, z, w] = node.rotation || [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale || [1, 1, 1];
  const x2 = x + x; const y2 = y + y; const z2 = z + z;
  const xx = x * x2; const xy = x * y2; const xz = x * z2;
  const yy = y * y2; const yz = y * z2; const zz = z * z2;
  const wx = w * x2; const wy = w * y2; const wz = w * z2;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function transformPoint(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

/**
 * World-space axis-aligned bounds from glTF POSITION accessor min/max and the
 * JSON node transforms. No binary buffer is decoded. Units are glTF metres.
 */
export function computeGltfBounds(gltf) {
  if (!gltf || !Array.isArray(gltf.nodes)) return null;
  const nodes = gltf.nodes;
  const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : [];
  const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let found = 0;
  const visited = new Set();

  const visit = (index, parent) => {
    if (!Number.isInteger(index) || index < 0 || index >= nodes.length || visited.has(index)) return;
    visited.add(index);
    const node = nodes[index];
    if (!node || typeof node !== 'object') return;
    const local = Array.isArray(node.matrix) && node.matrix.length === 16
      ? node.matrix.map(Number)
      : fromTrs(node);
    const world = multiply(parent, local);
    if (Number.isInteger(node.mesh) && meshes[node.mesh]) {
      for (const primitive of meshes[node.mesh].primitives || []) {
        const accessor = accessors[primitive?.attributes?.POSITION];
        if (!accessor || !Array.isArray(accessor.min) || !Array.isArray(accessor.max)) continue;
        if (accessor.min.length < 3 || accessor.max.length < 3) continue;
        const lo = accessor.min.slice(0, 3).map(Number);
        const hi = accessor.max.slice(0, 3).map(Number);
        if ([...lo, ...hi].some((v) => !Number.isFinite(v))) continue;
        found++;
        for (let corner = 0; corner < 8; corner++) {
          const localPoint = [
            corner & 1 ? hi[0] : lo[0],
            corner & 2 ? hi[1] : lo[1],
            corner & 4 ? hi[2] : lo[2],
          ];
          const point = transformPoint(world, localPoint);
          for (let axis = 0; axis < 3; axis++) {
            if (point[axis] < min[axis]) min[axis] = point[axis];
            if (point[axis] > max[axis]) max[axis] = point[axis];
          }
        }
      }
    }
    for (const child of Array.isArray(node.children) ? node.children : []) visit(child, world);
  };

  const scene = gltf.scenes?.[gltf.scene ?? 0];
  const roots = Array.isArray(scene?.nodes) && scene.nodes.length > 0
    ? scene.nodes
    : nodes.map((_, index) => index);
  for (const root of roots) visit(root, identity());
  if (!found) return null;

  const width = max[0] - min[0];
  const height = max[1] - min[1];
  const depth = max[2] - min[2];
  if (![width, height, depth].every(Number.isFinite) || Math.max(width, height, depth) <= 0) return null;
  return {
    size: {
      width: round(width, 4),
      height: round(height, 4),
      depth: round(depth, 4),
    },
    min: min.map((v) => round(v, 4)),
    max: max.map((v) => round(v, 4)),
  };
}

/**
 * Decode the low-poly Outline mesh embedded in an asset's metadata.
 * It is a .NET BinaryFormatter object carrying a `GlmSharp.vec3[]` and an
 * `int[]`: [serialization header][vertex float32 triples][indices]. The known
 * offsets/strides describe that layout, so no serializer or key is involved.
 * Vertices are already metres, glTF Y-up, with the base on y = 0. Returns null
 * when the metadata has no well-formed Outline. Does not mutate the input.
 */
export function decodeOutlineMesh(meta) {
  try {
    const encodedPoints = meta?.Outline?.Points;
    const encodedIndices = meta?.Outline?.TriangleIndices;
    if (typeof encodedPoints !== 'string' || typeof encodedIndices !== 'string') return null;
    const points = Buffer.from(encodedPoints, 'base64');
    const indices = Buffer.from(encodedIndices, 'base64');
    if (points.length < OUTLINE_VERTICES_START || indices.length < OUTLINE_INDICES_START + 4) return null;
    const vertexCount = points.readInt32LE(OUTLINE_VERTEX_COUNT_OFFSET);
    const indexCount = indices.readInt32LE(OUTLINE_INDEX_COUNT_OFFSET);
    if (vertexCount < 3 || vertexCount > MAX_OUTLINE_VERTICES) return null;
    if (indexCount < 3 || indexCount % 3 !== 0 || indexCount > MAX_OUTLINE_INDICES) return null;
    // The last vertex occupies 12 payload bytes after its 9-byte record header.
    if (points.length < OUTLINE_VERTICES_START + (vertexCount - 1) * OUTLINE_VERTEX_STRIDE + 12) return null;
    if (indices.length < OUTLINE_INDICES_START + indexCount * 4) return null;
    const vertices = [];
    for (let i = 0; i < vertexCount; i++) {
      const offset = OUTLINE_VERTICES_START + i * OUTLINE_VERTEX_STRIDE;
      const x = points.readFloatLE(offset);
      const y = points.readFloatLE(offset + 4);
      const z = points.readFloatLE(offset + 8);
      if (![x, y, z].every(Number.isFinite)) return null;
      vertices.push([x, y, z]);
    }
    const triangles = [];
    for (let i = 0; i < indexCount; i++) {
      const index = indices.readInt32LE(OUTLINE_INDICES_START + i * 4);
      if (index < 0 || index >= vertexCount) return null;
      triangles.push(index);
    }
    return { vertices, indices: triangles, vertexCount, triangleCount: indexCount / 3 };
  } catch {
    return null;
  }
}

/**
 * Turn a decoded Outline into a binary STL placed for Hew.
 * glTF Y-up (x, y, z) maps to Hew Z-up (x, -z, y). The outline is recentred on
 * its base so `position` is the base centre, then scaled and rotated about Z.
 * Triangle winding is oriented away from the cloud centroid (an approximate
 * convex-hull orientation that also works for the disconnected pieces).
 */
export function buildOutlineStl(mesh, { position = [0, 0, 0], scale = 1, rotationDeg = 0 } = {}) {
  if (!mesh || !Array.isArray(mesh.vertices) || !Array.isArray(mesh.indices)
    || mesh.vertices.length < 3 || mesh.indices.length < 3 || mesh.indices.length % 3 !== 0) {
    throw Object.assign(new Error('资产的 Outline 轮廓不可用'), { code: 'outline_unavailable' });
  }
  const positioned = new Array(mesh.vertices.length);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < mesh.vertices.length; i++) {
    const p = mesh.vertices[i];
    const x = Number(p[0]);
    const y = -Number(p[2]);
    const z = Number(p[1]);
    if (![x, y, z].every(Number.isFinite)) {
      throw Object.assign(new Error('Outline 含非有限坐标'), { code: 'outline_unavailable' });
    }
    positioned[i] = [x, y, z];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const angle = (Number(rotationDeg) || 0) * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const s = Number(scale) || 1;
  const [px, py, pz] = position;
  const points = positioned.map(([x, y, z]) => {
    const dx = (x - centerX) * s;
    const dy = (y - centerY) * s;
    return [px + dx * cos - dy * sin, py + dx * sin + dy * cos, pz + (z - minZ) * s];
  });
  const centroid = [0, 0, 0];
  for (const p of points) {
    centroid[0] += p[0];
    centroid[1] += p[1];
    centroid[2] += p[2];
  }
  centroid[0] /= points.length;
  centroid[1] /= points.length;
  centroid[2] /= points.length;
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const faces = [];
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = points[mesh.indices[i]];
    let b = points[mesh.indices[i + 1]];
    let c = points[mesh.indices[i + 2]];
    if (!a || !b || !c) {
      throw Object.assign(new Error('Outline 索引越界'), { code: 'outline_unavailable' });
    }
    let normal = cross(sub(b, a), sub(c, a));
    let length = Math.hypot(normal[0], normal[1], normal[2]);
    if (length < 1e-12) continue;
    const midpoint = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    if (dot(normal, sub(midpoint, centroid)) < 0) {
      [b, c] = [c, b];
      normal = cross(sub(b, a), sub(c, a));
      length = Math.hypot(normal[0], normal[1], normal[2]);
    }
    faces.push({ a, b, c, normal: normal.map((n) => n / length) });
  }
  if (faces.length === 0) {
    throw Object.assign(new Error('Outline 没有可用三角面'), { code: 'outline_unavailable' });
  }
  const buffer = Buffer.alloc(84 + faces.length * 50);
  buffer.write('Enscape outline proxy (low-poly metadata hull)', 0, 80, 'ascii');
  buffer.writeUInt32LE(faces.length, 80);
  let offset = 84;
  for (const face of faces) {
    for (const vector of [face.normal, face.a, face.b, face.c]) {
      for (const value of vector) {
        buffer.writeFloatLE(value, offset);
        offset += 4;
      }
    }
    buffer.writeUInt16LE(0, offset);
    offset += 2;
  }
  return {
    buffer,
    triangles: faces.length,
    widthMeters: (maxX - minX) * s,
    heightMeters: (maxZ - minZ) * s,
    depthMeters: (maxY - minY) * s,
  };
}

export function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

function categoryLookup() {
  return { names: new Map(), english: new Map() };
}

async function readCategories(root) {
  const lookup = categoryLookup();
  try {
    const raw = JSON.parse(stripBom(await readFile(path.join(root, 'assetCategories.json'), 'utf8')));
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (item?.Id && item?.Name) lookup.names.set(String(item.Id).toLowerCase(), String(item.Name));
      }
    }
  } catch { /* optional file */ }
  try {
    const raw = JSON.parse(stripBom(await readFile(path.join(root, 'Categories.json'), 'utf8')));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const item of Object.values(raw)) {
        if (item?.Id) lookup.english.set(String(item.Id).toLowerCase(), String(item.EnglishName || item.Name || ''));
      }
    }
  } catch { /* optional file */ }
  return lookup;
}

async function measureAsset(root, id) {
  const folder = path.join(root, id, id);
  let names;
  try { names = await readdir(folder, { withFileTypes: true }); } catch { return null; }
  const gltfs = names
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.gltf') && !entry.name.toLowerCase().endsWith('_phys.gltf'))
    .map((entry) => entry.name);
  if (gltfs.length === 0) return null;
  const chosen = gltfs.includes(`${id}.gltf`) ? `${id}.gltf` : gltfs.sort()[0];
  try {
    const raw = await readFile(path.join(folder, chosen), 'utf8');
    return computeGltfBounds(JSON.parse(stripBom(raw)));
  } catch {
    return null;
  }
}

async function buildIndex(root, logger) {
  const rootStat = await stat(root);
  if (!rootStat.isDirectory()) {
    throw Object.assign(new Error(`资源库路径不是文件夹：${root}`), { code: 'library_not_found' });
  }
  const categories = await readCategories(root);
  const dirs = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && UUID_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  let unreadable = 0;
  const assets = await mapLimit(dirs, 24, async (id) => {
    try {
      const meta = JSON.parse(stripBom(await readFile(path.join(root, id, `${id}.json`), 'utf8')));
      if (!meta || typeof meta !== 'object') throw new Error('metadata is not an object');
      const name = String(meta.Name ?? '').trim() || id;
      const description = String(meta.Description ?? '').trim();
      const tags = Array.isArray(meta.Tags)
        ? meta.Tags.filter((tag) => typeof tag === 'string' && tag.trim()).map((tag) => tag.trim()).slice(0, 40)
        : [];
      const categoryId = typeof meta.Category === 'string' ? meta.Category.toLowerCase() : '';
      const category = categories.names.get(categoryId) || categories.english.get(categoryId) || '';
      const bounds = await measureAsset(root, id);
      const outline = decodeOutlineMesh(meta);
      return {
        id: id.toLowerCase(),
        name,
        description,
        category,
        categoryId,
        tags,
        language: typeof meta.Language === 'string' ? meta.Language : '',
        revision: Number.isFinite(Number(meta.Revision)) ? Number(meta.Revision) : 0,
        preview: typeof meta.PreviewImage === 'string' && meta.PreviewImage.trim().length > 0,
        size: bounds?.size || null,
        bounds: bounds ? { min: bounds.min, max: bounds.max } : null,
        outline: outline ? { vertices: outline.vertexCount, triangles: outline.triangleCount } : null,
      };
    } catch (err) {
      unreadable++;
      logger?.warn?.(`[enscape] skipped ${id}: ${err?.message || err}`);
      return null;
    }
  });
  const present = assets.filter(Boolean);
  const stats = {
    directories: dirs.length,
    indexed: present.length,
    unreadable,
    withPreview: present.filter((asset) => asset.preview).length,
    withoutPreview: present.filter((asset) => !asset.preview).length,
    withBounds: present.filter((asset) => asset.size).length,
    withoutBounds: present.filter((asset) => !asset.size).length,
    withOutline: present.filter((asset) => asset.outline).length,
    withoutOutline: present.filter((asset) => !asset.outline).length,
  };
  return {
    version: INDEX_VERSION,
    root,
    rootMtimeMs: rootStat.mtimeMs,
    builtAt: new Date().toISOString(),
    stats,
    assets: present,
  };
}

function normalizeText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase();
}

function publicAsset(asset, previewPath) {
  return {
    assetId: asset.id,
    name: asset.name,
    category: asset.category,
    description: asset.description,
    tags: asset.tags,
    sizeMeters: asset.size,
    previewPath: previewPath || null,
    proxyKind: asset.outline ? 'outline-hull' : 'bounds-block',
    hasOutline: Boolean(asset.outline),
    outlineVertices: asset.outline?.vertices ?? 0,
    outlineTriangles: asset.outline?.triangles ?? 0,
  };
}

/**
 * Rank assets for an agent search. Pure function: no filesystem I/O.
 */
export function rankAssets(assets, { query = '', category = '', limit = 8, offset = 0 } = {}) {
  const q = normalizeText(query).trim();
  const tokens = q.split(/\s+/).filter(Boolean);
  const cat = normalizeText(category).trim();
  const scored = [];
  for (const asset of assets) {
    const categoryText = normalizeText(asset.category);
    if (cat && !(categoryText === cat || categoryText.includes(cat))) continue;
    let score = 0;
    if (tokens.length > 0) {
      const name = normalizeText(asset.name);
      const tags = normalizeText(asset.tags.join(' '));
      const description = normalizeText(asset.description);
      const combined = `${name}\n${tags}\n${description}\n${categoryText}`;
      if (!tokens.every((token) => combined.includes(token))) continue;
      if (name === q) score += 220;
      else if (name.startsWith(q)) score += 130;
      else if (name.includes(q)) score += 90;
      else if (tags.includes(q)) score += 55;
      else if (description.includes(q)) score += 35;
      for (const token of tokens) {
        if (name.includes(token)) score += 12;
        if (tags.includes(token)) score += 6;
        if (description.includes(token)) score += 2;
      }
    } else {
      score = 1;
    }
    if (asset.size) score += 3;
    scored.push({ asset, score });
  }
  scored.sort((a, b) => b.score - a.score
    || a.asset.name.localeCompare(b.asset.name, 'zh-CN')
    || a.asset.id.localeCompare(b.asset.id));
  const start = Math.max(0, Number.isInteger(offset) ? offset : 0);
  const count = Math.max(1, Math.min(20, Number.isInteger(limit) ? limit : 8));
  return {
    total: scored.length,
    offset: start,
    limit: count,
    items: scored.slice(start, start + count).map((entry) => entry.asset),
  };
}

function sniffImageExtension(data) {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg';
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  return null;
}

export async function representativeColor(imagePath) {
  const fallback = [172, 184, 194];
  try {
    const { data, info } = await sharp(imagePath)
      .flatten({ background: '#ffffff' })
      .resize(24, 24, { fit: 'inside' })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const samples = [];
    for (let i = 0; i + 2 < data.length; i += info.channels) {
      const r = data[i]; const g = data[i + 1]; const b = data[i + 2];
      const hi = Math.max(r, g, b); const lo = Math.min(r, g, b);
      const saturation = hi === 0 ? 0 : (hi - lo) / hi;
      const value = hi / 255;
      if (saturation < 0.08 && value > 0.86) continue; // white preview backdrop
      if (value < 0.05) continue; // pure black border
      samples.push({ r, g, b, score: saturation * 2 + (1 - Math.abs(value - 0.55)) + (1 - saturation) * 0.25 });
    }
    if (samples.length === 0) return fallback;
    samples.sort((a, b) => b.score - a.score);
    const best = samples.slice(0, Math.max(1, Math.ceil(samples.length * 0.12)));
    const avg = best.reduce((acc, c) => ({ r: acc.r + c.r, g: acc.g + c.g, b: acc.b + c.b }), { r: 0, g: 0, b: 0 });
    return [Math.round(avg.r / best.length), Math.round(avg.g / best.length), Math.round(avg.b / best.length)];
  } catch {
    return fallback;
  }
}

function parseHewOutput(stdout) {
  const text = String(stdout || '').trim();
  if (!text) throw new Error('hew-cli 没有返回内容');
  let reply;
  try {
    reply = JSON.parse(text);
  } catch {
    const lines = text.split(/\r?\n/).filter((line) => line.trim().startsWith('{'));
    reply = null;
    for (let i = lines.length - 1; i >= 0 && !reply; i--) {
      try { reply = JSON.parse(lines[i]); } catch { /* keep looking */ }
    }
    if (!reply) throw new Error(`无法解析 hew-cli 输出：${text.slice(0, 300)}`);
  }
  if (reply.error) {
    const code = reply.error.code !== undefined ? ` [${reply.error.code}]` : '';
    throw Object.assign(new Error(`Hew 拒绝：${reply.error.message || JSON.stringify(reply.error)}${code}`), {
      code: 'hew_refused',
      hewError: reply.error,
    });
  }
  return reply.result ?? reply;
}

/**
 * Run one live Hew command through the bundled CLI. Kept injectable so unit
 * tests never touch a real desktop document.
 */
export function createHewCliRunner(cliPath, { timeoutMs = 120000 } = {}) {
  return async (method, params, { document } = {}) => {
    const args = ['dispatch', method, JSON.stringify(params ?? {}), '--live'];
    if (document) args.push('--document', String(document));
    try {
      const { stdout } = await execFileAsync(cliPath, args, {
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
        timeout: timeoutMs,
      });
      return parseHewOutput(stdout);
    } catch (err) {
      if (err?.stdout) {
        try {
          parseHewOutput(err.stdout);
        } catch (parsed) {
          if (parsed?.hewError) throw parsed;
          if (String(err.stderr || '').trim()) {
            throw Object.assign(new Error(`Hew 调用失败：${String(err.stderr).trim()}`), { code: 'hew_cli_failed', cause: err });
          }
          throw parsed;
        }
      }
      const message = String(err?.stderr || err?.message || err).trim();
      throw Object.assign(new Error(`Hew 调用失败：${message}`), { code: 'hew_cli_failed', cause: err });
    }
  };
}

export function clampProxySize(size) {
  return {
    width: Math.max(0.02, Number(size?.width) || 0),
    height: Math.max(0.02, Number(size?.height) || 0),
    depth: Math.max(0.02, Number(size?.depth) || 0),
  };
}

export function validatePlacement(args = {}) {
  const position = args.position ?? [0, 0, 0];
  if (!Array.isArray(position) || position.length !== 3 || !position.every((v) => Number.isFinite(Number(v)))) {
    throw Object.assign(new Error('position 必须是 3 个有限数字 [x, y, z]（单位：米）'), { code: 'invalid_position' });
  }
  const scale = args.scale === undefined ? 1 : Number(args.scale);
  if (!Number.isFinite(scale) || scale <= 0 || scale > 100) {
    throw Object.assign(new Error('scale 必须在 (0, 100] 范围内'), { code: 'invalid_scale' });
  }
  const rotationDeg = args.rotationDeg === undefined ? 0 : Number(args.rotationDeg);
  if (!Number.isFinite(rotationDeg)) {
    throw Object.assign(new Error('rotationDeg 必须是有限数字'), { code: 'invalid_rotation' });
  }
  return {
    position: position.map(Number),
    scale,
    rotationDeg,
  };
}

export function createEnscapeLibrary({
  libraryRoot = DEFAULT_LIBRARY_ROOT,
  cacheDir = DEFAULT_CACHE_DIR,
  cliPath = fileURLToPath(new URL('../vendor/hew/win-x64/hew-cli.exe', import.meta.url)),
  runHew: injectedRunHew,
  logger = console,
} = {}) {
  let root = path.resolve(libraryRoot);
  const cache = path.resolve(cacheDir);
  const indexPath = path.join(cache, 'index.json');
  const previewDir = path.join(cache, 'previews');
  let memo = null;
  let inflight = null;
  let generation = 0;
  const runHew = injectedRunHew || createHewCliRunner(cliPath);

  async function loadIndex({ refresh = false } = {}) {
    if (!refresh && memo?.root === root) return memo;
    if (inflight?.root === root) return inflight.promise;
    const requestedRoot = root;
    const requestedGeneration = generation;
    const promise = (async () => {
      try {
        let rootStat;
        try { rootStat = await stat(requestedRoot); } catch {
          throw Object.assign(new Error(`找不到离线资源库：${requestedRoot}`), { code: 'library_not_found' });
        }
        if (!refresh && existsSync(indexPath)) {
          try {
            const cached = JSON.parse(await readFile(indexPath, 'utf8'));
            if (cached?.version === INDEX_VERSION
              && cached.root === requestedRoot
              && cached.rootMtimeMs === rootStat.mtimeMs
              && Array.isArray(cached.assets)) {
              memo = cached;
              return cached;
            }
          } catch { /* rebuild below */ }
        }
        const built = await buildIndex(requestedRoot, logger);
        // A settings change can land while a large index is being built. Do
        // not let the old scan replace the cache or memo of the new library.
        if (requestedGeneration !== generation || requestedRoot !== root) return built;
        await mkdir(cache, { recursive: true });
        const tmp = `${indexPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
        await writeFile(tmp, JSON.stringify(built), 'utf8');
        await rename(tmp, indexPath);
        memo = built;
        return built;
      } finally {
        if (inflight?.promise === promise) inflight = null;
      }
    })();
    inflight = { root: requestedRoot, promise };
    return promise;
  }

  async function setLibraryRoot(nextRoot, { refresh = true } = {}) {
    const value = typeof nextRoot === 'string' ? nextRoot.trim() : '';
    if (!value || value.includes('\0')) {
      throw Object.assign(new Error('请输入有效的离线资源库目录。'), { code: 'invalid_library_root' });
    }
    const requested = path.resolve(value);
    let rootStat;
    try { rootStat = await stat(requested); } catch {
      throw Object.assign(new Error(`找不到离线资源库：${requested}`), { code: 'library_not_found' });
    }
    if (!rootStat.isDirectory()) {
      throw Object.assign(new Error(`离线资源库不是文件夹：${requested}`), { code: 'library_not_directory' });
    }
    if (requested !== root) {
      root = requested;
      memo = null;
      inflight = null;
      generation += 1;
    }
    return loadIndex({ refresh });
  }

  function findAsset(index, assetId) {
    const id = String(assetId || '').trim().toLowerCase();
    if (!UUID_RE.test(id)) {
      throw Object.assign(new Error('assetId 必须是 enscape_search 返回的 UUID'), { code: 'invalid_asset_id' });
    }
    return index.assets.find((asset) => asset.id === id) || null;
  }

  async function previewFor(asset) {
    if (!asset?.preview) return null;
    const base = `${asset.id}-r${asset.revision}`;
    for (const ext of ['jpg', 'png']) {
      const cached = path.join(previewDir, `${base}.${ext}`);
      if (existsSync(cached)) return cached;
    }
    const metaPath = path.join(root, asset.id, `${asset.id}.json`);
    let meta;
    try {
      meta = JSON.parse(stripBom(await readFile(metaPath, 'utf8')));
    } catch {
      return null;
    }
    let encoded = typeof meta?.PreviewImage === 'string' ? meta.PreviewImage.trim() : '';
    if (!encoded) return null;
    encoded = encoded.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
    let data;
    try { data = Buffer.from(encoded, 'base64'); } catch { return null; }
    if (data.length === 0) return null;
    let ext = sniffImageExtension(data);
    if (!ext) {
      try {
        data = await sharp(data).jpeg({ quality: 90 }).toBuffer();
        ext = 'jpg';
      } catch {
        return null;
      }
    }
    await mkdir(previewDir, { recursive: true });
    const target = path.join(previewDir, `${base}.${ext}`);
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, target);
    return target;
  }

  async function search(args = {}) {
    const index = await loadIndex({ refresh: args.refresh === true });
    const ranked = rankAssets(index.assets, {
      query: args.query || '',
      category: args.category || '',
      limit: args.limit ?? 8,
      offset: args.offset ?? 0,
    });
    const items = [];
    for (const asset of ranked.items) {
      const previewPath = await previewFor(asset);
      items.push(publicAsset(asset, previewPath));
    }
    return {
      query: args.query || '',
      category: args.category || '',
      total: ranked.total,
      offset: ranked.offset,
      limit: ranked.limit,
      totalInLibrary: index.assets.length,
      items,
      hint: items.some((item) => item.previewPath)
        ? '先用 read_image 打开 previewPath 看实物缩略图，再用 enscape_insert_proxy 把选中的 assetId 插入 Hew（默认生成低模轮廓代理）。'
        : '此查询没有可显示的缩略图；可直接用 enscape_insert_proxy 插入近似轮廓代理。',
    };
  }

  async function getAsset(assetId) {
    const index = await loadIndex();
    const asset = findAsset(index, assetId);
    if (!asset) return null;
    return publicAsset(asset, await previewFor(asset));
  }

  async function status() {
    let index;
    try {
      index = await loadIndex();
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'library_unavailable',
        message: err?.message || String(err),
        libraryRoot: root,
        cacheDir: cache,
      };
    }
    return {
      ok: true,
      libraryRoot: root,
      cacheDir: cache,
      builtAt: index.builtAt,
      ...index.stats,
    };
  }

  async function insertProxy(args = {}, { signal } = {}) {
    const index = await loadIndex();
    const asset = findAsset(index, args.assetId);
    if (!asset) throw Object.assign(new Error(`资源库中没有这个 assetId：${args.assetId}`), { code: 'unknown_asset' });
    const { position, scale, rotationDeg } = validatePlacement(args);
    const appearance = ['preview', 'color', 'plain'].includes(args.appearance) ? args.appearance : 'color';
    const [px, py, pz] = position;
    const previewPath = appearance === 'plain' ? null : await previewFor(asset);
    const useTexture = appearance === 'preview' && Boolean(previewPath);
    let color = [172, 184, 194];
    if (appearance === 'color' || (appearance === 'preview' && !useTexture)) {
      if (previewPath) color = await representativeColor(previewPath);
    }
    const suffix = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
    const proxyName = `代理｜${asset.name}`;
    const materialName = `代理材质｜${String(asset.name).slice(0, 48)}｜${suffix}`;
    const hewOptions = { document: args.document, signal };

    // Outline (low-poly metadata hull) is the default. A missing/malformed
    // Outline falls back to the old bounding box, with a visible reason.
    let shape = args.shape === 'box' ? 'box' : 'outline';
    let outlineMesh = null;
    let hull = null;
    let fallbackReason = null;
    if (shape === 'outline') {
      try {
        const metaPath = path.join(root, asset.id, `${asset.id}.json`);
        const meta = JSON.parse(stripBom(await readFile(metaPath, 'utf8')));
        outlineMesh = decodeOutlineMesh(meta);
        if (!outlineMesh) {
          throw Object.assign(new Error('该资产的 Outline 缺失或不受支持，已回退为包围盒代理'), { code: 'outline_unavailable' });
        }
        // Keep the definition at the origin and in its natural units. The
        // outer component instance carries the placement (translation,
        // rotation and scale).  Baking those into the definition makes Hew's
        // preview look right, but Enscape replaces a linked definition in that
        // definition's local frame: every replacement would then pile up at
        // the world origin and use the wrong scale.
        hull = buildOutlineStl(outlineMesh);
      } catch (err) {
        if (err?.code !== 'outline_unavailable' && err?.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
        fallbackReason = err?.message || String(err);
        logger?.warn?.(`[enscape] ${asset.id}: ${fallbackReason}`);
        shape = 'box';
        outlineMesh = null;
        hull = null;
      }
    }

    let dimensions;
    if (shape === 'outline') {
      dimensions = {
        width: hull.widthMeters * scale,
        height: hull.heightMeters * scale,
        depth: hull.depthMeters * scale,
      };
    } else {
      if (!asset.size) {
        throw Object.assign(new Error('该资产的源 glTF 没有可读包围盒，无法生成有依据的代理方块'), { code: 'asset_bounds_unavailable' });
      }
      dimensions = {
        width: asset.size.width * scale,
        height: asset.size.height * scale,
        depth: asset.size.depth * scale,
      };
    }
    dimensions = clampProxySize(dimensions);
    const width = round(dimensions.width, 3);
    const height = round(dimensions.height, 3);
    const depth = round(dimensions.depth, 3);
    // One square projection span larger than every face keeps a thumbnail
    // from visibly repeating on thin/wide proxies (e.g. grass on a flat box).
    const textureSpan = Math.max(width, height, depth, 0.02);
    const materialParams = useTexture
      ? { name: materialName, texture: { path: previewPath, world_size: [textureSpan, textureSpan] } }
      : { name: materialName, color };

    let objectIds = [];
    let memberObjectIds = [];
    let componentInstanceId = null;
    let materialId = null;
    let report = null;
    let note;
    let proxyKind;
    let outlineStats = null;
    if (shape === 'outline') {
      note = PROXY_NOTE;
      proxyKind = 'outline-hull';
      outlineStats = {
        outlineVertices: outlineMesh.vertexCount,
        outlineTriangles: outlineMesh.triangleCount,
        stlTriangles: hull.triangles,
      };
      const beforeScene = await runHew('hew.query.scene', {}, hewOptions);
      const beforeIds = new Set((Array.isArray(beforeScene?.tree) ? beforeScene.tree : []).map((node) => node?.id).filter(Boolean));
      const tmpDir = await mkdtemp(path.join(cache, 'hull-'));
      try {
        // hew-cli fills bytes_base64 from this real path; keeping the mesh in
        // a file also avoids Windows' command-line length limit for big hulls.
        const stlPath = path.join(tmpDir, `enscape-proxy-${asset.id}.stl`);
        await writeFile(stlPath, hull.buffer);
        const imported = await runHew('hew.doc.import', { path: stlPath, units: 'm' }, hewOptions);
        report = imported?.report || {};
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
      const afterScene = await runHew('hew.query.scene', {}, hewOptions);
      objectIds = (Array.isArray(afterScene?.tree) ? afterScene.tree : [])
        .filter((node) => node?.id && !beforeIds.has(node.id))
        .map((node) => node.id);
      if (objectIds.length === 0) {
        throw Object.assign(new Error('Hew 未报告新导入的轮廓对象，未分配材质或标签'), { code: 'outline_import_empty' });
      }
      const assetValue = {
        id: asset.id,
        name: asset.name,
        kind: proxyKind,
        note,
        vertices: outlineMesh.vertexCount,
        triangles: hull.triangles,
      };
      // A Hull STL can contain many disconnected pieces. Style those pieces
      // and then wrap them in ONE component instance. Enscape substitutes a
      // linked definition with the full asset, so six linked top-level pieces
      // would place six copies. Only the outer instance receives the link.
      memberObjectIds = [...objectIds];
      const commands = [{ method: 'hew.tag.create', params: { path: [PROXY_TAG] } }];
      memberObjectIds.forEach((id, index) => {
        commands.push({
          method: 'hew.entity.rename',
          params: { id, name: memberObjectIds.length > 1 ? `${proxyName}·${index + 1}` : proxyName },
        });
      });
      commands.push({ method: 'hew.material.create', as: 'mat', params: materialParams });
      const materialRef = { $ref: 'mat#/material' };
      for (const id of memberObjectIds) {
        commands.push(
          { method: 'hew.material.paint', params: { id, material: materialRef } },
          { method: 'hew.tag.assign', params: { id, path: [PROXY_TAG] } },
        );
      }
      commands.push({ method: 'hew.component.create', as: 'component', params: { members: memberObjectIds } });
      const instanceRef = { $ref: 'component#/instance' };
      // A component created from world-positioned members gets a definition
      // baked in world coordinates and an identity instance pose. Hew shows
      // that correctly, but a native Enscape replacement follows the outer
      // instance pose, so all assets would render at the origin. Move the
      // single outer instance to the requested base, then rotate and scale it
      // about that base while its definition stays canonical.
      commands.push({
        method: 'hew.entity.move',
        params: { ids: [instanceRef], translation: [px, py, pz] },
      });
      if (Math.abs(rotationDeg) > 1e-9) {
        commands.push({
          method: 'hew.entity.rotate',
          params: {
            ids: [instanceRef],
            pivot: [px, py, pz],
            axis: [0, 0, 1],
            angle: (rotationDeg * Math.PI) / 180,
          },
        });
      }
      if (Math.abs(scale - 1) > 1e-9) {
        commands.push({
          method: 'hew.entity.scale',
          params: { ids: [instanceRef], anchor: [px, py, pz], factors: [scale, scale, scale] },
        });
      }
      commands.push(
        { method: 'hew.entity.rename', params: { id: instanceRef, name: proxyName } },
        { method: 'hew.tag.assign', params: { id: instanceRef, path: [PROXY_TAG] } },
        { method: 'hew.attr.set', params: { target: instanceRef, ns: 'enscape', key: 'proxy', value: true } },
        { method: 'hew.attr.set', params: { target: instanceRef, ns: 'enscape', key: 'asset', value: assetValue } },
      );
      // Live Enscape links are definition attributes. Hew stores these on the
      // placed instance; exportSkp() copies them to the definition on export.
      commands.push(
        { method: 'hew.attr.set', params: { target: instanceRef, ns: ENSCAPE_ASSET_NAMESPACE, key: 'Id', value: asset.id } },
        { method: 'hew.attr.set', params: { target: instanceRef, ns: ENSCAPE_ASSET_NAMESPACE, key: 'Source', value: ENSCAPE_LINK_SOURCE } },
      );
      try {
        const reply = await runHew('hew.doc.transact', {
          label: `插入 Enscape 轮廓代理：${asset.name}`,
          commands,
        }, hewOptions);
        const results = Array.isArray(reply?.results) ? reply.results : [];
        const materialIndex = commands.findIndex((command) => command.method === 'hew.material.create');
        materialId = results[materialIndex]?.material ?? null;
        const componentIndex = commands.findIndex((command) => command.method === 'hew.component.create');
        componentInstanceId = results[componentIndex]?.instance ?? null;
        if (!componentInstanceId) {
          throw new Error('Hew 未返回轮廓代理组件的实例 id');
        }
        objectIds = [componentInstanceId];
      } catch (err) {
        throw Object.assign(new Error(
          `轮廓几何已导入（对象 ${memberObjectIds.join(', ')}），但上色/建组失败：${err?.message || err}`,
        ), { code: 'proxy_style_failed', cause: err, importedObjectIds: memberObjectIds });
      }
    } else {
      note = BOX_PROXY_NOTE;
      proxyKind = 'bounds-block';
      const objectRef = { $ref: 'solid#/object_id' };
      const commands = [
        {
          method: 'hew.sketch.draw_rect',
          as: 'rect',
          params: {
            plane: { origin: [px, py, pz], normal: [0, 0, 1], x_axis: [1, 0, 0] },
            corner_a: [round(px - width / 2, 4), round(py - depth / 2, 4), pz],
            corner_b: [round(px + width / 2, 4), round(py + depth / 2, 4), pz],
            detached: true,
          },
        },
        { method: 'hew.solid.extrude', as: 'solid', params: { region: { $ref: 'rect#/region_id' }, distance: height } },
      ];
      if (Math.abs(rotationDeg) > 1e-9) {
        commands.push({
          method: 'hew.entity.rotate',
          params: { ids: [objectRef], pivot: [px, py, pz], axis: [0, 0, 1], angle: (rotationDeg * Math.PI) / 180 },
        });
      }
      commands.push(
        { method: 'hew.entity.rename', params: { id: objectRef, name: proxyName } },
        { method: 'hew.material.create', as: 'mat', params: materialParams },
        { method: 'hew.material.paint', params: { id: objectRef, material: { $ref: 'mat#/material' } } },
        { method: 'hew.tag.create', params: { path: [PROXY_TAG] } },
        { method: 'hew.tag.assign', params: { id: objectRef, path: [PROXY_TAG] } },
        { method: 'hew.attr.set', params: { target: objectRef, ns: 'enscape', key: 'proxy', value: true } },
        {
          method: 'hew.attr.set',
          params: {
            target: objectRef,
            ns: 'enscape',
            key: 'asset',
            value: { id: asset.id, name: asset.name, kind: proxyKind, note },
          },
        },
        { method: 'hew.attr.set', params: { target: objectRef, ns: ENSCAPE_ASSET_NAMESPACE, key: 'Id', value: asset.id } },
        { method: 'hew.attr.set', params: { target: objectRef, ns: ENSCAPE_ASSET_NAMESPACE, key: 'Source', value: ENSCAPE_LINK_SOURCE } },
      );
      const reply = await runHew('hew.doc.transact', {
        label: `插入 Enscape 代理：${asset.name}`,
        commands,
      }, hewOptions);
      const results = Array.isArray(reply?.results) ? reply.results : [];
      for (let i = 0; i < commands.length; i++) {
        if (commands[i].method === 'hew.solid.extrude' && results[i]?.object_id) objectIds.push(results[i].object_id);
        if (commands[i].method === 'hew.material.create') materialId = results[i]?.material ?? materialId;
      }
    }
    let zoomed = false;
    if (args.zoom !== false) {
      try {
        await runHew('hew.view.zoom_extents', {}, hewOptions);
        zoomed = true;
      } catch (err) {
        logger?.warn?.(`[enscape] proxy inserted but zoom failed: ${err?.message || err}`);
      }
    }
    return {
      ok: true,
      assetId: asset.id,
      name: asset.name,
      proxyObjectId: objectIds[0] ?? null,
      proxyObjectIds: objectIds,
      objectsCreated: objectIds.length,
      ...(shape === 'outline' ? {
        componentInstanceId,
        outlinePieceIds: memberObjectIds,
        outlinePiecesCreated: memberObjectIds.length,
      } : {}),
      materialId,
      materialName,
      appearance: useTexture ? 'preview-texture' : (appearance === 'plain' || !previewPath ? 'plain-color' : 'solid-color'),
      color,
      widthMeters: width,
      heightMeters: height,
      depthMeters: depth,
      position,
      rotationDeg,
      scale,
      tag: PROXY_TAG,
      zoomed,
      shape,
      proxyKind,
      note,
      nativeEnscapeAsset: { namespace: ENSCAPE_ASSET_NAMESPACE, id: asset.id, source: ENSCAPE_LINK_SOURCE },
      ...outlineStats,
      ...(report ? { importReport: report } : {}),
      ...(fallbackReason ? { fallbackReason } : {}),
    };
  }

  /**
   * Export the current Hew document as SKP and promote its instance-level
   * Enscape.Asset pointers to component definitions so Enscape can substitute
   * live cloud assets for our outline proxies.
   */
  async function exportSkp(args = {}, { signal } = {}) {
    const requested = typeof args.path === 'string' ? args.path.trim() : '';
    if (!requested || !path.isAbsolute(requested)) {
      throw Object.assign(new Error('path 必须是绝对路径，例如 D:\\output\\model.skp'), { code: 'invalid_export_path' });
    }
    if (path.extname(requested).toLowerCase() !== '.skp') {
      throw Object.assign(new Error('path 必须以 .skp 结尾'), { code: 'invalid_export_path' });
    }
    const target = path.resolve(requested);
    const overwrite = args.overwrite === true;
    if (!overwrite && existsSync(target)) {
      throw Object.assign(new Error(`目标文件已存在：${target}。如需覆盖请传 overwrite: true`), { code: 'export_file_exists' });
    }
    await mkdir(path.dirname(target), { recursive: true });
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp.skp`);
    try {
      await runHew('hew.doc.export', { format: 'skp', path: tmp }, { document: args.document, signal });
      const exported = await readFile(tmp);
      const patched = patchEnscapeAssetDefinitions(exported);
      await writeFile(tmp, patched.bytes);
      await rename(tmp, target);
      return {
        ok: true,
        format: 'skp',
        path: target,
        bytes: patched.bytes.length,
        proxyDefinitionsPatched: patched.patched,
        definitions: patched.definitions,
      };
    } finally {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }

  return {
    get libraryRoot() { return root; },
    cacheDir: cache,
    setLibraryRoot,
    loadIndex,
    search,
    getAsset,
    previewFor,
    insertProxy,
    exportSkp,
    status,
  };
}
