import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(HERE, 'skp-preview-worker.mjs');
// Bump when the export format/budgets change so existing previews are rebuilt.
const PIPELINE_VERSION = 'skp-preview-v4';
const DEFAULT_TEXTURE_MAX = Object.freeze({ precision: 2048, fast: 384 });
const CACHE_DIRNAME = 'skp-preview-v4';
const MANIFEST_VERSION = 4;

function findNodeExecutable(explicit) {
  const candidates = [explicit, process.env.DSH_SU_STUDIO_NODE];
  if (process.platform === 'win32') candidates.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'));
  for (const entry of (process.env.PATH || '').split(path.delimiter)) {
    if (!entry) continue;
    candidates.push(path.join(entry, process.platform === 'win32' ? 'node.exe' : 'node'));
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.statSync(candidate).isFile()) return { executable: candidate, electron: false };
    } catch {}
  }
  // The DSH host is an Electron process.  Electron can still host a normal
  // Node child when it is not available separately on PATH.
  if (process.versions.electron) return { executable: process.execPath, electron: true };
  return { executable: process.execPath, electron: false };
}

function publicMeta(manifest, key) {
  return {
    key,
    sourceBytes: manifest.sourceBytes,
    previewBytes: manifest.previewBytes,
    elapsedMs: manifest.elapsedMs,
    buildMs: manifest.buildMs,
    textureMax: manifest.textureMax,
    trianglesBefore: manifest.trianglesBefore,
    trianglesAfter: manifest.trianglesAfter,
    uniqueTrianglesBefore: manifest.uniqueTrianglesBefore,
    uniqueTrianglesAfter: manifest.uniqueTrianglesAfter,
    resourcesSimplified: manifest.resourcesSimplified,
    transformResidual: manifest.transformResidual ?? 0,
    nodesBefore: manifest.nodesBefore,
    nodesAfter: manifest.nodesAfter,
    instancedNodes: manifest.instancedNodes,
    meshes: manifest.meshes,
    materials: manifest.materials,
    textures: manifest.textures,
    texturesCompressed: manifest.texturesCompressed,
    texturesPreserved: manifest.texturesPreserved ?? 0,
    textureBytesBefore: manifest.textureBytesBefore,
    textureBytesAfter: manifest.textureBytesAfter,
    textureQuality: manifest.textureQuality ?? 0,
    geometryBytesBefore: manifest.geometryBytesBefore ?? 0,
    geometryBytesAfter: manifest.geometryBytesAfter ?? 0,
    geometryQuantization: manifest.geometryQuantization ?? null,
    quality: manifest.quality,
  };
}

export function createSkpPreviewService(options = {}) {
  const logger = options.logger ?? console;
  const requestedQuality = String(options.quality ?? process.env.DSH_SU_STUDIO_SKP_QUALITY ?? 'precision').toLowerCase();
  const quality = requestedQuality === 'fast' ? 'fast' : 'precision';
  if (requestedQuality !== 'precision' && requestedQuality !== 'fast') {
    logger.warn?.(`[dsh-su-studio] unknown SKP preview quality "${requestedQuality}"; using precision`);
  }
  const cacheDir = path.resolve(options.cacheDir ?? path.join(os.homedir(), '.dsh', 'cache', 'dsh-su-studio', CACHE_DIRNAME));
  const maxHeapMb = Number(options.maxHeapMb ?? process.env.DSH_SU_STUDIO_HEAP_MB ?? 12288);
  const requestedTextureMax = Number(options.textureMax ?? process.env.DSH_SU_STUDIO_SKP_TEXTURE_MAX ?? DEFAULT_TEXTURE_MAX[quality]);
  const textureMax = requestedTextureMax > 0 ? Math.min(8192, Math.round(requestedTextureMax)) : DEFAULT_TEXTURE_MAX[quality];
  const manifestQuality = quality === 'fast' ? 'fast-preview' : 'precision';
  const workerPath = options.workerPath ?? WORKER;
  const jobs = new Map();
  const queue = [];
  let running = null;
  let disposed = false;

  fs.mkdirSync(cacheDir, { recursive: true });

  function resolveSource(sourcePath) {
    if (typeof sourcePath !== 'string' || sourcePath.includes('\0')) throw new Error('无效的 SKP 路径');
    const requested = path.resolve(sourcePath);
    if (!requested.toLowerCase().endsWith('.skp')) throw new Error('仅支持 .skp 文件');
    let stat;
    let resolved;
    try {
      stat = fs.statSync(requested);
      // Workspace junctions/symlinks and a direct drive path are the same
      // source model, so they must share one cache entry.
      resolved = fs.realpathSync.native(requested);
    } catch { throw new Error('找不到 SKP 文件，或文件已被移动'); }
    if (!stat.isFile()) throw new Error('目标不是文件');
    if (stat.size <= 0) throw new Error('SKP 文件为空');
    const identity = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    const key = createHash('sha256')
      .update(`${PIPELINE_VERSION}\n${identity}\n${stat.size}\n${Math.round(stat.mtimeMs)}\n${quality}\n${textureMax ?? 0}\n${maxHeapMb}`)
      .digest('hex');
    return { resolved, stat, key };
  }

  function paths(key) {
    return {
      output: path.join(cacheDir, `${key}.glb`),
      manifest: path.join(cacheDir, `${key}.json`),
    };
  }

  function readCached(key) {
    const files = paths(key);
    try {
      const manifest = JSON.parse(fs.readFileSync(files.manifest, 'utf8'));
      if (manifest.version !== MANIFEST_VERSION || manifest.quality !== manifestQuality || manifest.textureMax !== textureMax) return null;
      if (!fs.statSync(files.output).isFile()) return null;
      if (fs.statSync(files.output).size !== manifest.previewBytes) return null;
      return manifest;
    } catch { return null; }
  }

  function snapshot(job) {
    return {
      ok: true,
      key: job.key,
      state: job.state,
      stage: job.stage,
      ratio: job.ratio,
      detail: job.detail,
      elapsedMs: job.elapsedMs || 0,
      ...(job.state === 'ready' ? { meta: publicMeta(job.manifest, job.key) } : {}),
      ...(job.state === 'error' ? { error: job.error || '快速预览生成失败' } : {}),
    };
  }

  function cachedOrJob(sourcePath) {
    const resolved = resolveSource(sourcePath);
    const cached = readCached(resolved.key);
    if (cached) {
      const existing = jobs.get(resolved.key);
      const job = existing ?? { key: resolved.key, sourcePath: resolved.resolved, state: 'ready', stage: 'done', ratio: 1, elapsedMs: cached.elapsedMs, manifest: cached };
      job.state = 'ready'; job.manifest = cached; jobs.set(resolved.key, job);
      return job;
    }
    return jobs.get(resolved.key) ?? null;
  }

  function pump() {
    if (disposed || running || !queue.length) return;
    const nextKey = queue.shift();
    const job = jobs.get(nextKey);
    if (!job || job.state !== 'queued') { pump(); return; }
    running = job;
    job.state = 'running';
    job.stage = 'starting';
    job.ratio = 0;
    job.detail = null;
    job.startedAt = Date.now();
    job.elapsedMs = 0;
    job.logs = '';
    const files = paths(job.key);
    const tempOutput = path.join(cacheDir, `.${job.key}.${process.pid}.${Date.now()}.tmp.glb`);
    const tempManifest = path.join(cacheDir, `.${job.key}.${process.pid}.${Date.now()}.tmp.json`);
    job.tempOutput = tempOutput;
    job.tempManifest = tempManifest;
    const node = findNodeExecutable(options.nodePath);
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    if (node.electron) env.ELECTRON_RUN_AS_NODE = '1';
    logger.info?.(`[dsh-su-studio] SKP preview (${quality}): ${Math.round(job.sourceBytes / 1048576)} MiB -> ${node.executable}`);
    let child;
    try {
      child = spawn(node.executable, [`--max-old-space-size=${maxHeapMb}`, '--expose-gc', workerPath, job.sourcePath, tempOutput, tempManifest, quality, String(textureMax ?? 0)], {
        env,
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        windowsHide: true,
      });
    } catch (error) {
      finishError(job, error?.message ?? String(error));
      return;
    }
    job.child = child;
    child.stderr?.setEncoding?.('utf8');
    child.stderr?.on('data', chunk => {
      job.logs = (job.logs + chunk).slice(-6000);
      if (options.verboseWorkerLogs) logger.info?.(chunk.trimEnd());
    });
    child.on('message', message => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'progress') {
        job.stage = typeof message.stage === 'string' ? message.stage : job.stage;
        job.ratio = Math.max(0, Math.min(1, Number(message.ratio) || 0));
        job.detail = message.detail ?? job.detail;
        job.elapsedMs = Date.now() - job.startedAt;
        job.updatedAt = Date.now();
      } else if (message.type === 'error') {
        job.error = String(message.message || '快速预览生成失败');
      }
    });
    child.on('error', error => {
      if (job.finished) return;
      finishError(job, `无法启动预览生成进程：${error?.message ?? error}`);
    });
    child.on('exit', (code, signal) => {
      if (job.finished) return;
      if (code === 0) {
        try {
          const manifest = JSON.parse(fs.readFileSync(tempManifest, 'utf8'));
          if (!fs.statSync(tempOutput).isFile() || fs.statSync(tempOutput).size !== manifest.previewBytes) throw new Error('生成的预览文件不完整');
          fs.renameSync(tempOutput, files.output);
          fs.renameSync(tempManifest, files.manifest);
          job.manifest = manifest;
          job.state = 'ready';
          job.stage = 'done';
          job.ratio = 1;
          job.detail = null;
          job.elapsedMs = manifest.elapsedMs;
          job.error = null;
          job.finished = true;
          logger.info?.(`[dsh-su-studio] SKP ${quality} preview cached: ${manifest.previewBytes} bytes in ${Math.round(manifest.elapsedMs / 1000)}s`);
        } catch (error) {
          finishError(job, `预览缓存写入失败：${error?.message ?? error}`);
          return;
        }
        job.child = null; job.tempOutput = null; job.tempManifest = null;
        running = null;
        pump();
      } else {
        const reason = job.error || `预览生成进程退出（${signal || code}）`;
        finishError(job, reason);
      }
    });
  }

  function safeUnlink(file) {
    if (!file) return;
    try { fs.unlinkSync(file); } catch {}
  }

  function finishError(job, message) {
    if (job.finished) return;
    job.finished = true;
    safeUnlink(job.tempOutput);
    safeUnlink(job.tempManifest);
    job.child = null; job.tempOutput = null; job.tempManifest = null;
    job.state = 'error';
    job.stage = 'error';
    job.error = message;
    job.elapsedMs = job.startedAt ? Date.now() - job.startedAt : 0;
    logger.warn?.(`[dsh-su-studio] SKP ${quality} preview failed: ${message}`);
    if (running === job) { running = null; pump(); }
  }

  return {
    cacheDir,
    quality,
    textureMax,
    status(sourcePath) {
      try {
        const job = cachedOrJob(sourcePath);
        if (job) return snapshot(job);
        return { ok: true, state: 'missing', stage: 'idle', ratio: 0, elapsedMs: 0 };
      } catch (error) {
        return { ok: false, state: 'error', error: error?.message ?? String(error) };
      }
    },
    prepare(sourcePath) {
      let resolved;
      try { resolved = resolveSource(sourcePath); } catch (error) {
        return { ok: false, state: 'error', error: error?.message ?? String(error) };
      }
      const cached = readCached(resolved.key);
      if (cached) {
        const job = { key: resolved.key, sourcePath: resolved.resolved, state: 'ready', stage: 'done', ratio: 1, elapsedMs: cached.elapsedMs, manifest: cached };
        jobs.set(resolved.key, job);
        return snapshot(job);
      }
      let job = jobs.get(resolved.key);
      if (job && (job.state === 'queued' || job.state === 'running' || job.state === 'ready')) return snapshot(job);
      if (job?.state === 'error') jobs.delete(resolved.key);
      job = {
        key: resolved.key,
        sourcePath: resolved.resolved,
        sourceBytes: resolved.stat.size,
        state: 'queued',
        stage: 'queued',
        ratio: 0,
        elapsedMs: 0,
        detail: null,
        finished: false,
      };
      jobs.set(resolved.key, job);
      queue.push(resolved.key);
      pump();
      return snapshot(job);
    },
    previewPath(key) {
      if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return null;
      const files = paths(key);
      const cached = readCached(key);
      if (!cached) return null;
      return { path: files.output, bytes: cached.previewBytes, mtimeMs: 0 };
    },
    dispose() {
      disposed = true;
      queue.length = 0;
      const job = running;
      running = null;
      if (job) {
        job.finished = true;
        try { job.child?.kill(); } catch {}
        safeUnlink(job.tempOutput);
        safeUnlink(job.tempManifest);
        job.child = null;
      }
    },
  };
}
