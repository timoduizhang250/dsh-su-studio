import fs from 'node:fs';
import { buildInstancedScene } from 'openskp';
import { DEFAULT_PREVIEW_TEXTURE_MAX, exportScenePreview, PREVIEW_FORMAT_VERSION } from './skp-preview-export.mjs';

const [sourcePath, outputPath, manifestPath, qualityText, textureMaxText] = process.argv.slice(2);
if (!sourcePath || !outputPath || !manifestPath) {
  console.error('usage: skp-preview-worker.mjs <source.skp> <preview.glb> <manifest.json> [precision|fast] [textureMax]');
  process.exit(2);
}

const quality = qualityText === 'fast' ? 'fast' : 'precision';
const textureMax = Number(textureMaxText) > 0 ? Number(textureMaxText) : DEFAULT_PREVIEW_TEXTURE_MAX[quality];
const started = performance.now();
let lastSent = 0;
let lastStage = '';
let lastRatio = -1;
function emit(message) {
  try { process.send?.(message); } catch {}
}
function progress(stage, ratio, detail) {
  const now = performance.now();
  const rounded = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  if (stage === lastStage && rounded - lastRatio < 0.004 && now - lastSent < 500) return;
  if (stage === lastStage && now - lastSent < 160) return;
  lastSent = now; lastStage = stage; lastRatio = rounded;
  emit({ type: 'progress', stage, ratio: Math.round(rounded * 1000) / 1000, detail: detail ?? null, elapsedMs: Math.round(performance.now() - started) });
}
function mb(bytes) { return Math.round(bytes / 1048576); }
function log(level, message) {
  if (level === 'debug') return;
  const line = `[${((performance.now() - started) / 1000).toFixed(1)}s] ${message}\n`;
  try { fs.writeSync(2, line); } catch {}
}

try {
  progress('read', 0.005);
  const input = fs.readFileSync(sourcePath);
  progress('parse', 0.025, `读取 ${mb(input.length)} MiB`);
  log('info', `loaded ${mb(input.length)} MiB, heap limit ${mb(process.memoryUsage().heapTotal)} MiB used`);
  let lastProgressAt = 0;
  const scene = buildInstancedScene(input, {
    compactInstances: true,
    deferTextureBake: true,
    includeCurveSets: false,
    onProgress(info) {
      const now = performance.now();
      if (now - lastProgressAt < 300) return;
      lastProgressAt = now;
      const fraction = info.total > 0 ? info.current / info.total : 0;
      if (info.stage === 'build_scene') progress('build', 0.32 + fraction * 0.28, `${info.current}/${info.total}`);
      else if (info.stage === 'tlv_walk') progress('parse', 0.025 + fraction * 0.2, `${info.current}/${info.total}`);
      else progress('parse', 0.1 + fraction * 0.2, `${info.stage} ${info.current}/${info.total}`);
    },
    onLog(level, message) { if (level !== 'debug') log(level, message); },
  });
  if (global.gc) global.gc();
  log('info', `compact scene built (${scene.instanceBatches?.size ?? 0} placed resources); heap used ${mb(process.memoryUsage().heapUsed)} MiB, rss ${mb(process.memoryUsage().rss)} MiB`);
  progress('export', 0.61);
  const { glb: preview, report } = await exportScenePreview(scene, {
    quality,
    textureMax,
    onProgress(stage, ratio) {
      const spans = {
        geometry: [0.61, 0.77],
        simplify: [0.61, 0.77],
        instances: [0.77, 0.79],
        textures: [0.79, 0.95],
        write: [0.95, 0.995],
      };
      const span = spans[stage] ?? [0.61, 0.99];
      progress(stage === 'write' ? 'write' : 'optimize', span[0] + (span[1] - span[0]) * ratio, stage);
    },
    onLog(message) { log('info', message); },
  });
  progress('write', 0.996, `写入 ${mb(preview.byteLength)} MiB`);
  fs.writeFileSync(outputPath, preview);
  const manifest = {
    version: PREVIEW_FORMAT_VERSION,
    sourceBytes: input.length,
    previewBytes: preview.byteLength,
    elapsedMs: Math.round(performance.now() - started),
    buildMs: report.elapsedMs,
    textureMax,
    trianglesBefore: report.originalPlacedTriangles,
    trianglesAfter: report.proxyPlacedTriangles,
    uniqueTrianglesBefore: report.originalUniqueTriangles,
    uniqueTrianglesAfter: report.keptUniqueTriangles,
    resourcesBefore: 0,
    resourcesSimplified: report.simplifiedResources,
    transformResidual: report.maxTransformResidual ?? 0,
    nodesBefore: report.originalNodes,
    nodesAfter: report.keptNodes,
    instancedNodes: report.instancedNodes,
    meshes: report.meshes,
    materials: report.materials,
    textures: report.textures ?? 0,
    texturesCompressed: report.texturesCompressed ?? 0,
    texturesPreserved: report.texturesPreserved ?? 0,
    textureBytesBefore: report.textureBytesBefore ?? 0,
    textureBytesAfter: report.textureBytesAfter ?? 0,
    textureQuality: report.textureQuality ?? 0,
    geometryBytesBefore: report.geometryBytesBefore ?? 0,
    geometryBytesAfter: report.geometryBytesAfter ?? 0,
    geometryQuantization: report.geometryQuantization ?? null,
    quality: report.quality,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  progress('done', 1);
  log('info', `preview ready ${mb(preview.byteLength)} MiB, ${report.proxyPlacedTriangles} triangles, geometry ${mb(report.geometryBytesBefore)} -> ${mb(report.geometryBytesAfter)} MiB, textures ${mb(report.textureBytesBefore)} -> ${mb(report.textureBytesAfter)} MiB, exporter ${report.elapsedMs}ms, total ${Math.round((performance.now() - started) / 1000)}s`);
  emit({ type: 'done', manifest });
} catch (error) {
  const message = error?.message ?? String(error);
  log('error', error?.stack ?? message);
  emit({ type: 'error', message });
  process.exitCode = 1;
}
