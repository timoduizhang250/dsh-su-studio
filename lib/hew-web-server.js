/**
 * Loopback static host for the bundled Hew Web editor.
 *
 * Hew's Web build asks for its WASM, fonts, icons and service worker at
 * origin-root paths. Mounting those under a DSH path would mean rewriting the
 * build and would also put Hew's service worker on the DSH origin. Instead,
 * this serves the vendor directory unchanged from its own loopback origin.
 */
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export const HEW_WEB_DEFAULT_PORT = 49321;
export const HEW_WEB_PORT_ATTEMPTS = 10;
/**
 * Hew's generated service worker intercepts every navigation with a cached
 * `index.html`. This path is on its existing `/relay/` network-only denylist,
 * so an embedded editor always gets our shimmed document from the server —
 * including browsers still controlled by a previously installed worker.
 */
export const HEW_WEB_EMBED_PATH = '/relay/__dsh_embed__';
export const HEW_WEB_EMBED_SHIM_PATH = '/__dsh_embed_shim__.js';

/**
 * Cross-origin iframes cannot use the File System Access pickers: Chromium
 * exposes the functions but rejects each call with a SecurityError. Hew has
 * complete `<input type=file>` / anchor-download fallbacks selected by
 * feature detection, so removing the three globals in embedded documents
 * routes it through those existing paths. Top-level Hew and same-origin
 * frames keep the native pickers.
 */
export const HEW_WEB_EMBED_SHIM = `(() => {
  'use strict';
  if (window.self === window.top) return;
  let crossOrigin = true;
  try { crossOrigin = window.top.location.origin !== window.location.origin; } catch { /* opaque parent */ }
  if (!crossOrigin) return;
  for (const name of ['showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker']) {
    try { delete window[name]; } catch { /* non-configurable in an older browser */ }
    if (name in window) {
      try { delete Window.prototype[name]; } catch { /* likewise */ }
    }
  }
})();
`;

const CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.wasm', 'application/wasm'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.ico', 'image/x-icon'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.hew', 'application/octet-stream'],
]);

function plain(res, status, message, extraHeaders = {}) {
  const body = Buffer.from(`${message}\n`, 'utf8');
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  res.end(res.req?.method === 'HEAD' ? undefined : body);
}

/**
 * Resolve a URL path to a file under `root`, refusing traversal, backslashes,
 * NUL bytes and anything that is not a regular file.
 */
export function resolveWebAsset(root, rawUrl) {
  const rootDir = path.resolve(root);
  const rawPath = String(rawUrl || '/').split(/[?#]/, 1)[0] || '/';
  if (!rawPath.startsWith('/')) return null;
  let pathname;
  try { pathname = decodeURIComponent(rawPath); } catch {
    return null;
  }
  if (pathname.includes('\0') || pathname.includes('\\')) return null;
  if (pathname.split('/').includes('..')) return null;
  const relative = path.posix.normalize(pathname).replace(/^\/+/, '');
  if (relative === '..' || relative.startsWith('../') || path.posix.isAbsolute(relative)) return null;
  const candidate = path.resolve(rootDir, relative === '' || relative === '.' ? 'index.html' : relative);
  if (candidate !== rootDir && !candidate.startsWith(`${rootDir}${path.sep}`)) return null;
  return candidate;
}

/** Put the classic shim before Hew's first script (module scripts are deferred). */
export function injectEmbedShim(html) {
  const tag = `<script src="${HEW_WEB_EMBED_SHIM_PATH}"></script>`;
  const firstScript = html.search(/<script\b/i);
  if (firstScript !== -1) return `${html.slice(0, firstScript)}${tag}\n    ${html.slice(firstScript)}`;
  const headEnd = html.search(/<\/head\s*>/i);
  if (headEnd !== -1) return `${html.slice(0, headEnd)}  ${tag}\n  ${html.slice(headEnd)}`;
  return `${tag}\n${html}`;
}

export function createWebHandler(root) {
  const rootDir = path.resolve(root);

  return async function handle(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      plain(res, 405, 'Method not allowed', { allow: 'GET, HEAD' });
      return;
    }
    let url;
    try { url = new URL(req.url || '/', 'http://127.0.0.1'); } catch { plain(res, 400, 'Bad request'); return; }
    if (url.pathname === HEW_WEB_EMBED_SHIM_PATH) {
      const body = Buffer.from(HEW_WEB_EMBED_SHIM, 'utf8');
      res.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'content-length': body.length,
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    if (url.pathname === HEW_WEB_EMBED_PATH) {
      try {
        const html = injectEmbedShim(await readFile(path.join(rootDir, 'index.html'), 'utf8'));
        const body = Buffer.from(html, 'utf8');
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-length': body.length,
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) { plain(res, 404, 'Not found'); return; }
        plain(res, 500, 'Unable to read Hew web asset');
      }
      return;
    }
    let file = resolveWebAsset(rootDir, url.pathname);
    if (!file) { plain(res, 400, 'Bad path'); return; }
    try {
      let info = await stat(file);
      if (info.isDirectory()) {
        file = path.join(file, 'index.html');
        info = await stat(file);
      }
      if (!info.isFile()) { plain(res, 404, 'Not found'); return; }
      const type = CONTENT_TYPES.get(path.extname(file).toLowerCase()) || 'application/octet-stream';
      const name = path.basename(file).toLowerCase();
      const cache = name === 'sw.js' || name === 'index.html' || name.startsWith('workbox-')
        ? 'no-cache'
        : 'public, max-age=86400';
      res.writeHead(200, {
        'content-type': type,
        'content-length': info.size,
        'cache-control': cache,
        'x-content-type-options': 'nosniff',
      });
      if (req.method === 'HEAD') { res.end(); return; }
      const stream = createReadStream(file);
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) { plain(res, 404, 'Not found'); return; }
      plain(res, 500, 'Unable to read Hew web asset');
    }
  };
}

function listenOn(port, host, handler) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => { void handler(req, res); });
    const onError = (err) => { server.removeListener('listening', onListening); reject(err); };
    const onListening = () => {
      server.removeListener('error', onError);
      server.on('error', () => {});
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    try { server.listen(port, host); } catch (err) { server.removeListener('error', onError); reject(err); }
  });
}

/**
 * Start at HEW_WEB_DEFAULT_PORT, advancing through the following nine ports
 * on EADDRINUSE. A fixed (rather than randomly assigned) origin is important:
 * Hew keeps user models in origin-scoped browser storage.
 */
export function startHewWebServer(options = {}) {
  const root = path.resolve(options.root);
  const host = '127.0.0.1';
  const basePort = Number(options.port) || HEW_WEB_DEFAULT_PORT;
  const attempts = Number(options.attempts) || HEW_WEB_PORT_ATTEMPTS;
  let server = null;
  let url = '';
  let port = 0;
  let closed = false;

  const handler = createWebHandler(root);
  const ready = (async () => {
    let lastError = null;
    for (let i = 0; i < attempts; i += 1) {
      if (closed) throw Object.assign(new Error('Hew web server was closed'), { code: 'web-closed' });
      const candidate = basePort + i;
      try {
        const instance = await listenOn(candidate, host, handler);
        if (closed) { instance.close(); throw Object.assign(new Error('Hew web server was closed'), { code: 'web-closed' }); }
        server = instance;
        port = candidate;
        url = `http://${host}:${candidate}/`;
        return { ok: true, url, port };
      } catch (err) {
        lastError = err;
        if (err && err.code === 'EADDRINUSE') continue;
        break;
      }
    }
    throw Object.assign(
      new Error(`Hew web server could not bind a loopback port: ${lastError?.message || 'unknown error'}`),
      { code: 'web-unavailable', cause: lastError },
    );
  })();
  // A failed start must not surface as an unhandled rejection; /web-info reports it.
  ready.catch(() => {});

  return {
    ready,
    get url() { return url; },
    get port() { return port; },
    async close() {
      closed = true;
      try { await ready; } catch { /* never started */ }
      const instance = server;
      server = null;
      if (!instance) return;
      await new Promise((resolve) => {
        instance.close(() => resolve());
        if (typeof instance.closeAllConnections === 'function') instance.closeAllConnections();
      });
    },
  };
}
