// Local-only end-to-end probe for the host-generated SKP preview. Serves the
// shipped lib/client.js plus the real preview service over loopback, opens the
// local host-harness in headless Chromium and reports load/interaction timings.
// Not part of the published plugin. Usage:
//   SKP_PROBE_FILE=C:\path\model.skp node test/host-preview-probe.mjs
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createSkpPreviewService } from '../lib/skp-preview-service.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const source = process.env.SKP_PROBE_FILE;
if (!source) throw new Error('请设置 SKP_PROBE_FILE 指向本机要验收的 SKP 文件');
const viewerMode = process.env.SKP_PROBE_VIEWER === 'better' ? 'better' : 'document';
const zoomSteps = Math.max(0, Math.min(80, Number(process.env.SKP_PROBE_ZOOM || 0)));
const zoomX = Number(process.env.SKP_PROBE_ZOOM_X || 0.5);
const zoomY = Number(process.env.SKP_PROBE_ZOOM_Y || 0.48);
const out = path.resolve(process.env.SKP_PROBE_SCREENSHOT || path.join(root, 'test', '.output', `skp-preview-probe-${viewerMode}.png`));
await mkdir(path.dirname(out), { recursive: true });
const quiet = { info() {}, warn() {} };
const preview = createSkpPreviewService({ logger: quiet });
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};
const readBody = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
};
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const name = url.pathname;
    if (name === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (name === '/' || name === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(await readFile(path.join(here, 'host-harness.html')));
      return;
    }
    if (name === '/client.js' || name === '/host-harness.js') {
      const file = name === '/client.js' ? path.join(root, 'lib', 'client.js') : path.join(here, '.build', 'host-harness.js');
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(await readFile(file));
      return;
    }
    if (name.startsWith('/dsh-su-studio/hew/')) {
      if (req.headers['x-dsh-su-studio'] !== '1') { json(res, 403, { ok: false, message: 'missing preview header' }); return; }
      if (name === '/dsh-su-studio/hew/skp-preview/prepare' && req.method === 'POST') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { json(res, 400, { ok: false, message: 'invalid json' }); return; }
        json(res, 200, preview.prepare(body?.path));
        return;
      }
      if (name === '/dsh-su-studio/hew/skp-preview/status' && req.method === 'GET') {
        json(res, 200, preview.status(url.searchParams.get('path') || ''));
        return;
      }
      if (name === '/dsh-su-studio/hew/skp-preview-file' && (req.method === 'GET' || req.method === 'HEAD')) {
        const file = preview.previewPath(url.searchParams.get('key') || '');
        if (!file) { json(res, 404, { ok: false, message: 'preview cache miss' }); return; }
        res.writeHead(200, {
          'content-type': 'model/gltf-binary', 'content-length': file.bytes,
          'cache-control': 'public, max-age=31536000, immutable', etag: `"skp-preview-${path.basename(file.path)}"`,
        });
        if (req.method === 'HEAD') { res.end(); return; }
        createReadStream(file.path).on('error', () => res.destroy()).pipe(res);
        return;
      }
    }
    res.writeHead(404); res.end('not found');
  } catch (error) {
    json(res, 500, { ok: false, message: String(error?.stack || error) });
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const chromeCandidates = [
  process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
];
const chrome = chromeCandidates.find((candidate) => candidate && existsSync(candidate));
if (!chrome) { server.close(); preview.dispose(); throw new Error('Chrome/Edge not found'); }
const browser = await chromium.launch({
  executablePath: chrome, headless: true,
  args: process.env.SKP_PROBE_SOFTWARE === '1'
    ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox', '--enable-precise-memory-info']
    : ['--ignore-gpu-blocklist', '--disable-gpu-sandbox', '--enable-precise-memory-info'],
});
const context = await browser.newContext({ viewport: { width: 610, height: 1080 }, deviceScaleFactor: 1, colorScheme: 'dark' });
const page = await context.newPage();
const diagnostics = { consoleErrors: [], consoleWarnings: [], pageErrors: [], requestFailures: [] };
page.on('console', (msg) => {
  if (msg.type() === 'error') diagnostics.consoleErrors.push(msg.text().slice(0, 500));
  if (msg.type() === 'warning') diagnostics.consoleWarnings.push(msg.text().slice(0, 500));
});
page.on('pageerror', (error) => diagnostics.pageErrors.push(String(error?.message || error).slice(0, 800)));
page.on('requestfailed', (request) => diagnostics.requestFailures.push(`${request.method()} ${request.url()} ${request.failure()?.errorText || ''}`));
await page.addInitScript(() => {
  window.__RAF_TIMESTAMPS__ = [];
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => raf((timestamp) => { window.__RAF_TIMESTAMPS__.push(timestamp); return callback(timestamp); });
  window.__HEAP_SAMPLES__ = [];
});
const targetStat = statSync(source);
const start = Date.now();
await page.goto(`http://127.0.0.1:${port}/?viewer=${viewerMode}&path=${encodeURIComponent(source)}&size=${targetStat.size}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
let ready = false;
let lastText = '';
const progress = [];
const deadline = Date.now() + Number(process.env.SKP_PROBE_TIMEOUT_MS || 150000);
while (Date.now() < deadline) {
  const state = await page.evaluate(() => ({
    text: document.querySelector('.skp-state')?.innerText || '',
    canvas: Boolean(document.querySelector('.skp-canvas')),
    alert: Boolean(document.querySelector('.skp-state[role="alert"]')),
    overlayError: document.querySelector('.skp-viewer-overlay.error')?.innerText || '',
    hint: Boolean(document.querySelector('.skp-hint')),
    overlay: Boolean(document.querySelector('.skp-viewer-overlay')),
    probe: window.__HOST_PROBE__,
  })).catch(() => null);
  if (state?.text && state.text !== lastText) { lastText = state.text; progress.push({ t: Date.now() - start, text: state.text.slice(0, 300) }); }
  if (state?.canvas && state.hint && !state.overlay) { ready = true; break; }
  if (state?.overlayError) { lastText = state.overlayError; progress.push({ t: Date.now() - start, text: state.overlayError.slice(0, 800) }); break; }
  if (state?.alert && !state.overlay) break;
  await new Promise((resolve) => setTimeout(resolve, 250));
}
const readyMs = Date.now() - start;
if (!ready) {
  try { await page.screenshot({ path: out.replace(/\.png$/i, '-failed.png'), timeout: 6000 }); }
  catch (error) { diagnostics.failureScreenshotError = String(error?.message || error).slice(0, 500); }
}
await page.waitForTimeout(900);
let info = null;
let interaction = null;
if (ready) {
  const beforeDrag = await page.evaluate(() => ({
    probe: window.__HOST_PROBE__, rafCount: window.__RAF_TIMESTAMPS__.length,
    now: performance.now(),
    rootRect: (() => { const r = document.querySelector('.skp-root')?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; })(),
    canvasRect: (() => { const r = document.querySelector('.skp-canvas')?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; })(),
    canvasPx: (() => { const c = document.querySelector('.skp-canvas'); return c ? { w: c.width, h: c.height } : null; })(),
    text: (document.querySelector('.skp-root')?.innerText || '').slice(0, 2000),
    viewerClass: document.querySelector('.skp-viewer')?.className,
    inspectorPresent: Boolean(document.querySelector('.skp-inspector')),
    stats: document.querySelector('.skp-viewer3d')?.__skpViewerStats || null,
    resources: performance.getEntriesByType('resource').filter((e) => /skp-preview/.test(e.name)).map((e) => ({ name: e.name.split('/').slice(-1)[0], duration: Math.round(e.duration), encodedBodySize: e.encodedBodySize, decodedBodySize: e.decodedBodySize, transferSize: e.transferSize })),
    gl: (() => {
      const canvas = document.querySelector('.skp-canvas'); const gl = canvas ? (canvas.getContext('webgl2') || canvas.getContext('webgl')) : null;
      if (!gl) return null; const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return { renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight] };
    })(),
    heap: performance.memory ? { usedMB: Math.round(performance.memory.usedJSHeapSize / 1048576), totalMB: Math.round(performance.memory.totalJSHeapSize / 1048576) } : null,
  }));
  info = beforeDrag;
  console.log('EARLY ' + JSON.stringify({ ready, readyMs, probe: beforeDrag.probe, rafCount: beforeDrag.rafCount, stats: beforeDrag.stats, viewerClass: beforeDrag.viewerClass, inspectorPresent: beforeDrag.inspectorPresent, gl: beforeDrag.gl, heap: beforeDrag.heap, resources: beforeDrag.resources }));
  try { await page.screenshot({ path: out, timeout: 6000 }); }
  catch (error) { diagnostics.screenshotError = String(error?.message || error).slice(0, 500); }
  try {
    let wheel = null;
    if (beforeDrag.canvasRect && zoomSteps > 0) {
      const rect = beforeDrag.canvasRect;
      const zx = rect.x + rect.w * zoomX, zy = rect.y + rect.h * zoomY;
      await page.mouse.move(zx, zy);
      for (let i = 0; i < zoomSteps; i++) {
        await page.mouse.wheel(0, -120);
        await page.waitForTimeout(18);
      }
      const during = await page.evaluate(() => ({
        now: performance.now(),
        interaction: document.querySelector('.skp-viewer3d')?.__skpViewerStats?.interaction || null,
      }));
      try { await page.screenshot({ path: out.replace(/\.png$/i, '-zooming.png'), timeout: 6000 }); }
      catch (error) { diagnostics.zoomingScreenshotError = String(error?.message || error).slice(0, 500); }
      const wheelReleasedAt = Date.now();
      let after = during;
      const wheelDeadline = Date.now() + 5000;
      while (Date.now() < wheelDeadline) {
        after = await page.evaluate(() => ({
          now: performance.now(),
          interaction: document.querySelector('.skp-viewer3d')?.__skpViewerStats?.interaction || null,
        }));
        if (after.interaction && after.interaction.active === false) break;
        await page.waitForTimeout(60);
      }
      wheel = { during, after, restoreMs: Date.now() - wheelReleasedAt };
    }
    // Exercise a sustained orbit, capture the interaction preview mid-drag,
    // then verify the full-detail model returns after the idle delay.
    const rect = beforeDrag.canvasRect;
    if (rect) {
      await page.evaluate(() => { window.__RAF_TIMESTAMPS__ = []; });
      const cx = rect.x + rect.w * 0.55, cy = rect.y + rect.h * 0.52;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      let midDrag = null;
      let beforeRelease = null;
      for (let i = 1; i <= 45; i++) {
        const angle = i * 0.3;
        await page.mouse.move(cx + Math.cos(angle) * 70, cy + Math.sin(angle) * 35);
        await page.waitForTimeout(18);
        if (i === 22) {
          midDrag = await page.evaluate(() => ({
            now: performance.now(),
            rafCount: window.__RAF_TIMESTAMPS__.length,
            interaction: document.querySelector('.skp-viewer3d')?.__skpViewerStats?.interaction || null,
          }));
          try { await page.screenshot({ path: out.replace(/\.png$/i, '-interacting.png'), timeout: 6000 }); }
          catch (error) { diagnostics.interactingScreenshotError = String(error?.message || error).slice(0, 500); }
        }
      }
      beforeRelease = await page.evaluate(() => ({
        now: performance.now(),
        rafCount: window.__RAF_TIMESTAMPS__.length,
        interaction: document.querySelector('.skp-viewer3d')?.__skpViewerStats?.interaction || null,
      }));
      await page.mouse.up();
      const releasedAt = Date.now();
      let restored = null;
      const restoreDeadline = Date.now() + 8000;
      while (Date.now() < restoreDeadline) {
        restored = await page.evaluate(() => ({
          now: performance.now(),
          rafCount: window.__RAF_TIMESTAMPS__.length,
          interaction: document.querySelector('.skp-viewer3d')?.__skpViewerStats?.interaction || null,
        }));
        if (restored.interaction && restored.interaction.active === false) break;
        await page.waitForTimeout(100);
      }
      const restoreMs = Date.now() - releasedAt;
      try { await page.screenshot({ path: out.replace(/\.png$/i, '-restored.png'), timeout: 6000 }); }
      catch (error) { diagnostics.restoredScreenshotError = String(error?.message || error).slice(0, 500); }
      interaction = await page.evaluate(() => {
        const frames = window.__RAF_TIMESTAMPS__;
        const gaps = frames.slice(1).map((t, i) => t - frames[i]).sort((a, b) => a - b);
        return {
          probe: window.__HOST_PROBE__,
          now: performance.now(),
          rafCount: frames.length,
          frameGapMs: gaps.length ? {
            median: Math.round(gaps[Math.floor(gaps.length * 0.5)] * 10) / 10,
            p95: Math.round(gaps[Math.floor(gaps.length * 0.95)] * 10) / 10,
          } : null,
          lastFrames: frames.slice(-20).map((t) => Math.round(t)),
        };
      });
      Object.assign(interaction, { wheel, midDrag, beforeRelease, restored, restoreMs });
    }
    // Default must be collapsed; once opened, inspector should appear.
    await page.locator('.skp-verdict').click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(500);
    interaction.afterInspectorClick = await page.evaluate(() => ({ viewerClass: document.querySelector('.skp-viewer')?.className, inspectorPresent: Boolean(document.querySelector('.skp-inspector')), inspectorText: (document.querySelector('.skp-inspector')?.innerText || '').slice(0, 600) }));
    try { await page.screenshot({ path: out.replace(/\.png$/i, '-inspector.png'), timeout: 6000 }); }
    catch (error) { diagnostics.inspectorScreenshotError = String(error?.message || error).slice(0, 500); }
  } catch (error) {
    diagnostics.interactionError = String(error?.message || error).slice(0, 1000);
  }
}
const finalProbe = await page.evaluate(() => window.__HOST_PROBE__).catch(() => null);
const result = { source, sourceBytes: targetStat.size, ready, readyMs, viewerMode, out, progress, diagnostics, probe: finalProbe, info, interaction };
console.log(JSON.stringify(result, null, 2));
await context.close();
await browser.close();
await new Promise((resolve) => server.close(resolve));
preview.dispose();
if (!ready) process.exitCode = 1;
