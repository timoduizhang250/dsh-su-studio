// Export the low-poly Enscape proxy geometry used by the Hew plugin as .skp files.
// These are derived Outline proxies (not the original encrypted Enscape models).
import { createVff, checkIntegrity } from 'openskp';
import { readFileSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { decodeOutlineMesh, buildOutlineStl, stripBom, representativeColor } from '../lib/enscape-library.mjs';

const LIBRARY_ROOT = process.env.ENSCAPE_LIBRARY_ROOT || 'E:\\Enscape离线资源库';
const CACHE_DIR = process.env.ENSCAPE_PROXY_CACHE_DIR || path.join(os.homedir(), '.dsh', 'enscape-proxy');
const OUT_DIR = path.resolve(process.argv[2] || 'Enscape代理模型_SKP');
const INCHES_PER_METER = 39.37007874015748;

const CHAIR_ID = 'bcc61d73-ec5d-4e9c-bc2a-bf185c593335';
const LAMP_ID = '2e7c10b9-5338-4937-886c-c1699a94729f';

function readMeta(assetId) {
  return JSON.parse(stripBom(readFileSync(path.join(LIBRARY_ROOT, assetId, `${assetId}.json`), 'utf8')));
}

function outlineTrianglesMeters(assetId, position = [0, 0, 0], rotationDeg = 0) {
  const mesh = decodeOutlineMesh(readMeta(assetId));
  if (!mesh) throw new Error(`No decodable Outline for ${assetId}`);
  const hull = buildOutlineStl(mesh, { position, scale: 1, rotationDeg });
  const buffer = hull.buffer;
  const count = buffer.readUInt32LE(80);
  const tris = [];
  for (let i = 0; i < count; i++) {
    const off = 84 + i * 50 + 12; // skip the per-triangle normal
    const p = [];
    for (let v = 0; v < 3; v++) {
      p.push([
        buffer.readFloatLE(off + v * 12),
        buffer.readFloatLE(off + v * 12 + 4),
        buffer.readFloatLE(off + v * 12 + 8),
      ]);
    }
    tris.push(p);
  }
  return { tris, mesh, hull };
}

const toInches = ([x, y, z]) => [x * INCHES_PER_METER, y * INCHES_PER_METER, z * INCHES_PER_METER];

function addBox(vff, { name, position, width, height, depth, material, layer }) {
  const [px, py, pz] = position;
  const x0 = px - width / 2, x1 = px + width / 2;
  const y0 = py - depth / 2, y1 = py + depth / 2;
  const z0 = pz, z1 = pz + height;
  const faces = [
    [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], // bottom (-Z)
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], // top (+Z)
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], // front (-Y)
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], // back (+Y)
    [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]], // left (-X)
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], // right (+X)
  ];
  vff.addGroup(name, (grp) => {
    for (const face of faces) {
      grp.addFace(face.map(toInches), { material, backMaterial: material, layer });
    }
  }, { layer });
}

function addOutline(vff, { name, tris, material, layer }) {
  vff.addGroup(name, (grp) => {
    for (const tri of tris) {
      grp.addFace(tri.map(toInches), { material, backMaterial: material, layer });
    }
  }, { layer });
}

async function assetColor(assetId, fallback) {
  const cached = path.join(CACHE_DIR, 'previews', `${assetId}-r0.jpg`);
  try { return await representativeColor(cached); } catch { return fallback; }
}

async function buildChair() {
  const vff = createVff();
  const layer = vff.addLayer('Enscape代理', [142, 134, 136]);
  const color = await assetColor(CHAIR_ID, [142, 134, 136]);
  const mat = vff.addMaterial('代理材质｜椅子｜代表色', color);
  const outline = outlineTrianglesMeters(CHAIR_ID);
  addOutline(vff, { name: '代理｜椅子（低模轮廓）', tris: outline.tris, material: mat, layer });
  vff.setCamera(
    toInches([1.2, -2.0, 1.25]),
    toInches([0, 0, 0.42]),
    { perspective: true, fov: 35 },
  );
  const out = path.join(OUT_DIR, '椅子-轮廓代理.skp');
  ensure(vff, out);
  return { out, bytes: statSync(out).size, color, vertices: outline.mesh.vertexCount, triangles: outline.tris.length, boundsMeters: { width: outline.hull.widthMeters, height: outline.hull.heightMeters, depth: outline.hull.depthMeters } };
}

async function buildDemo() {
  const vff = createVff();
  const layer = vff.addLayer('Enscape代理', [142, 134, 136]);
  const chairColor = await assetColor(CHAIR_ID, [142, 134, 136]);
  const lampColor = await assetColor(LAMP_ID, [159, 166, 143]);
  const chairBlockMat = vff.addMaterial('代理材质｜椅子｜方块代表色', chairColor);
  const lampBlockMat = vff.addMaterial('代理材质｜台灯｜方块代表色', lampColor);
  const chairOutlineMat = vff.addMaterial('代理材质｜椅子｜轮廓代表色', chairColor);

  // Matches the current live Hew demo: a chair box at the origin, a lamp box at
  // [1, 0, 0], and the default outline chair at [1.8, 0.2, 0] rotated 25 degrees.
  addBox(vff, { name: '代理｜椅子（方块）', position: [0, 0, 0], width: 0.564, height: 0.877, depth: 0.512, material: chairBlockMat, layer });
  addBox(vff, { name: '代理｜台灯（方块）', position: [1, 0, 0], width: 0.29, height: 0.45, depth: 0.29, material: lampBlockMat, layer });
  const outline = outlineTrianglesMeters(CHAIR_ID, [1.8, 0.2, 0], 25);
  addOutline(vff, { name: '代理｜椅子（低模轮廓）', tris: outline.tris, material: chairOutlineMat, layer });

  vff.setCamera(
    toInches([2.4, -3.2, 1.65]),
    toInches([0.95, 0.12, 0.42]),
    { perspective: true, fov: 35 },
  );
  const out = path.join(OUT_DIR, 'Enscape代理演示-方块与轮廓椅子.skp');
  ensure(vff, out);
  return { out, bytes: statSync(out).size, chairColor, lampColor, outlineTriangles: outline.tris.length };
}

function ensure(vff, out) {
  const bytes = vff.toBytes();
  if (!checkIntegrity(bytes)) throw new Error(`Integrity check failed for ${out}`);
  mkdirSync(path.dirname(out), { recursive: true });
  vff.save(out);
}

const results = [await buildChair(), await buildDemo()];
console.log(JSON.stringify({ ok: true, outDir: OUT_DIR, files: results }, null, 2));
