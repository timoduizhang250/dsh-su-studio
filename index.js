/**
 * dsh-su-studio host half.
 *
 * The SKP parser/renderer runs entirely in the Web client bundle. The host
 * half adds the Hew integration: a tiny same-origin JSON API that starts the
 * official Hew bundled under vendor/hew/win-x64 with WebView2 remote debugging,
 * injects the floating zh-CN overlay, and checks for, verifies, and installs
 * official Hew updates into that bundled copy.
 */
import { createReadStream, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHewService } from './lib/hew-host.js';
import { HEW_WEB_EMBED_PATH, startHewWebServer } from './lib/hew-web-server.js';
import { createSkpPreviewService } from './lib/skp-preview-service.mjs';
import { createEnscapeLibrary, DEFAULT_CACHE_DIR, DEFAULT_LIBRARY_ROOT } from './lib/enscape-library.mjs';
import { registerEnscapeTools } from './lib/enscape-tools.mjs';

export const name = 'dsh-su-studio';
export const inject = ['webServer', 'tools'];

const PREFIX = '/dsh-su-studio/hew';
const VIEWER_DIR = fileURLToPath(new URL('./vendor/hew/viewer/', import.meta.url));
const WEB_DIR = fileURLToPath(new URL('./vendor/hew/web/', import.meta.url));
const SKP_WORKER_FILE = fileURLToPath(new URL('./lib/skp-worker.js', import.meta.url));
const VIEWER_ASSETS = new Map([
  ['hew-viewer.js', 'text/javascript; charset=utf-8'],
  ['hew-viewer.wasm', 'application/wasm'],
]);

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('请求体过大'), { code: 'body-too-large' });
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
    throw Object.assign(new Error('请求体不是合法 JSON'), { code: 'bad-json' });
  }
}

function readStudioSettings(file) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function writeStudioSettings(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  renameSync(tmp, file);
}

/** Serve the unmodified official web viewer beside its wasm file. */
async function serveViewerAsset(req, res) {
  const pathname = String(req.url || '').split(/[?#]/, 1)[0];
  const name = pathname.slice(`${PREFIX}/viewer/`.length);
  const type = VIEWER_ASSETS.get(name);
  if (!type) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' });
    res.end('Method not allowed');
    return;
  }
  try {
    const body = await readFile(path.join(VIEWER_DIR, name));
    res.writeHead(200, {
      'content-type': type,
      'content-length': body.length,
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (err) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`Hew viewer asset unavailable: ${err?.message || String(err)}`);
  }
}

/**
 * Serve the SKP viewer's classic Web Worker from the DSH origin. The client
 * bundle and the worker share an origin, so no blob URL or cross-origin worker
 * permission is needed. It is our own built asset, not part of vendor/.
 */
async function serveSkpWorker(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' });
    res.end('Method not allowed');
    return;
  }
  try {
    const body = await readFile(SKP_WORKER_FILE);
    res.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (err) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`SKP worker asset unavailable: ${err?.message || String(err)}`);
  }
}

export function apply(ctx) {
  const webServer = ctx.webServer ?? ctx.get?.('webServer') ?? ctx.get?.('webserver');
  if (!webServer || typeof webServer.register !== 'function') return;
  const service = createHewService({ logger: ctx.logger?.('dsh-su-studio') ?? console });
  const logger = ctx.logger?.('dsh-su-studio') ?? console;
  const skpPreview = createSkpPreviewService({ logger });
  const settingsPath = path.join(service.stateDir, 'studio-settings.json');
  const studioSettings = readStudioSettings(settingsPath);
  // Offline Enscape proxies: host tools read only the readable metadata,
  // glTF transforms and preview images; source assets are never modified.
  const enscape = createEnscapeLibrary({
    libraryRoot: process.env.ENSCAPE_LIBRARY_ROOT
      || studioSettings.enscapeLibraryRoot
      || DEFAULT_LIBRARY_ROOT,
    cacheDir: process.env.ENSCAPE_PROXY_CACHE_DIR || DEFAULT_CACHE_DIR,
    logger,
  });
  const disposeEnscapeTools = registerEnscapeTools(ctx.tools ?? ctx.get?.('tools'), enscape, { logger });
  // The full Hew Web editor lives on its own loopback origin. Its build uses
  // origin-root URLs and registers a root-scoped service worker, which should
  // never be mounted under the DSH UI's own origin.
  const hewWeb = startHewWebServer({ root: WEB_DIR });

  const allowed = (req, res) => {
    if (req.headers['x-dsh-su-studio'] !== '1') {
      sendJson(res, 403, { ok: false, code: 'forbidden', message: '缺少 dsh-su-studio 请求头。' });
      return false;
    }
    return true;
  };

  const statusHandler = async (req, res) => {
    if (!allowed(req, res)) return;
    if (req.method !== 'GET') { sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: '只支持 GET。' }); return; }
    try {
      const [hew, enscapeStatus] = await Promise.all([
        service.status(false),
        enscape.status(),
      ]);
      sendJson(res, 200, { ...hew, enscape: enscapeStatus });
    }
    catch (err) { sendJson(res, 500, { ok: false, code: 'status-failed', message: err?.message || String(err) }); }
  };

  const actionHandler = async (req, res) => {
    if (!allowed(req, res)) return;
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: '只支持 POST。' }); return; }
    const type = String(req.headers['content-type'] || '');
    if (!type.toLowerCase().startsWith('application/json')) {
      sendJson(res, 415, { ok: false, code: 'unsupported-media-type', message: '请使用 application/json。' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const action = typeof body?.action === 'string' ? body.action : '';
      if (!action) { sendJson(res, 400, { ok: false, code: 'missing-action', message: '缺少 action。' }); return; }
      let result;
      if (action === 'set-enscape-library') {
        try {
          await enscape.setLibraryRoot(body?.path);
          writeStudioSettings(settingsPath, {
            ...studioSettings,
            enscapeLibraryRoot: enscape.libraryRoot,
          });
          studioSettings.enscapeLibraryRoot = enscape.libraryRoot;
          const enscapeStatus = await enscape.status();
          result = {
            ok: true,
            ...enscapeStatus,
            message: enscapeStatus.indexed > 0
              ? `已保存资源库目录并重建索引（${enscapeStatus.indexed} 个素材）。`
              : '已保存目录，但没有发现可识别的素材；请确认路径是否指向 Enscape 资源库。',
          };
        } catch (err) {
          result = {
            ok: false,
            code: err?.code || 'invalid_library_root',
            message: err?.message || String(err),
          };
        }
      } else {
        result = await service.handleAction(action, body);
      }
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 500, { ok: false, code: err?.code || 'action-failed', message: err?.message || String(err) });
    }
  };

  const webInfoHandler = async (req, res) => {
    if (!allowed(req, res)) return;
    if (req.method !== 'GET') { sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: '只支持 GET。' }); return; }
    try {
      await hewWeb.ready;
      sendJson(res, 200, {
        ok: true,
        url: hewWeb.url,
        port: hewWeb.port,
        // The iframe uses the network-only embed document, which carries the
        // cross-origin file-picker compatibility shim. `url` stays the origin
        // root for direct browser access and for clients of the older API.
        embedUrl: new URL(HEW_WEB_EMBED_PATH, hewWeb.url).href,
      });
    } catch (err) {
      sendJson(res, 503, { ok: false, code: err?.code || 'web-unavailable', message: err?.message || String(err) });
    }
  };

  // Large SKP files are read by a Node helper (with a larger heap) into a
  // compact, instanced preview GLB.  The DSH renderer only receives that small
  // cached derivative; the original file is never uploaded or modified.
  const skpPreviewStatusHandler = async (req, res) => {
    if (!allowed(req, res)) return;
    if (req.method !== 'GET') { sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: '只支持 GET。' }); return; }
    let requestUrl;
    try { requestUrl = new URL(req.url || '/', 'http://127.0.0.1'); } catch { sendJson(res, 400, { ok: false, code: 'bad-url', message: '无效的请求地址。' }); return; }
    const sourcePath = requestUrl.searchParams.get('path');
    if (!sourcePath) { sendJson(res, 400, { ok: false, code: 'missing-path', message: '缺少 path。' }); return; }
    sendJson(res, 200, skpPreview.status(sourcePath));
  };

  const skpPreviewPrepareHandler = async (req, res) => {
    if (!allowed(req, res)) return;
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: '只支持 POST。' }); return; }
    const type = String(req.headers['content-type'] || '');
    if (!type.toLowerCase().startsWith('application/json')) { sendJson(res, 415, { ok: false, code: 'unsupported-media-type', message: '请使用 application/json。' }); return; }
    try {
      const body = await readJsonBody(req);
      sendJson(res, 200, skpPreview.prepare(body?.path));
    } catch (err) {
      sendJson(res, 500, { ok: false, code: err?.code || 'preview-prepare-failed', message: err?.message || String(err) });
    }
  };

  const skpPreviewFileHandler = async (req, res) => {
    if (!allowed(req, res)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') { sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: '只支持 GET/HEAD。' }); return; }
    let requestUrl;
    try { requestUrl = new URL(req.url || '/', 'http://127.0.0.1'); } catch { sendJson(res, 400, { ok: false, code: 'bad-url', message: '无效的请求地址。' }); return; }
    const file = skpPreview.previewPath(requestUrl.searchParams.get('key') || '');
    if (!file) { sendJson(res, 404, { ok: false, code: 'not-found', message: '快速预览缓存不存在或已失效。' }); return; }
    const etag = `"skp-preview-${path.basename(file.path, '.glb')}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { etag, 'cache-control': 'public, max-age=31536000, immutable' }); res.end(); return; }
    res.writeHead(200, {
      'content-type': 'model/gltf-binary',
      'content-length': file.bytes,
      'cache-control': 'public, max-age=31536000, immutable',
      etag,
      'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = createReadStream(file.path);
    stream.on('error', () => { res.destroy(); });
    stream.pipe(res);
  };

  const disposeStatus = webServer.register({ kind: 'exact', path: `${PREFIX}/status`, auth: 'anonymous', handler: statusHandler });
  const disposeAction = webServer.register({ kind: 'exact', path: `${PREFIX}/action`, auth: 'anonymous', handler: actionHandler });
  const disposeWebInfo = webServer.register({ kind: 'exact', path: `${PREFIX}/web-info`, auth: 'anonymous', handler: webInfoHandler });
  const disposeViewer = webServer.register({ kind: 'prefix', path: `${PREFIX}/viewer/`, auth: 'anonymous', handler: serveViewerAsset });
  const disposeSkpWorker = webServer.register({ kind: 'exact', path: `${PREFIX}/skp-worker.js`, auth: 'anonymous', handler: serveSkpWorker });
  const disposeSkpPreviewStatus = webServer.register({ kind: 'exact', path: `${PREFIX}/skp-preview/status`, auth: 'anonymous', handler: skpPreviewStatusHandler });
  const disposeSkpPreviewPrepare = webServer.register({ kind: 'exact', path: `${PREFIX}/skp-preview/prepare`, auth: 'anonymous', handler: skpPreviewPrepareHandler });
  const disposeSkpPreviewFile = webServer.register({ kind: 'exact', path: `${PREFIX}/skp-preview-file`, auth: 'anonymous', handler: skpPreviewFileHandler });
  ctx.effect(() => () => {
    disposeEnscapeTools();
    skpPreview.dispose();
    disposeSkpPreviewFile();
    disposeSkpPreviewPrepare();
    disposeSkpPreviewStatus();
    disposeSkpWorker();
    disposeViewer();
    disposeWebInfo();
    disposeAction();
    disposeStatus();
    void hewWeb.close();
  }, 'dsh-su-studio: Hew host routes');
}
