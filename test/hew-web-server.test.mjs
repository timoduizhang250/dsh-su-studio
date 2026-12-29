// Exercises the loopback static host for the vendored Hew Web editor:
// safe path resolution, root-relative assets, MIME types, read-only verbs,
// port fallback and clean teardown on plugin reload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  HEW_WEB_EMBED_PATH,
  HEW_WEB_EMBED_SHIM,
  HEW_WEB_EMBED_SHIM_PATH,
  resolveWebAsset,
  startHewWebServer,
} from '../lib/hew-web-server.js';

test('resolveWebAsset maps root-relative paths and rejects traversal', async () => {
  const root = path.resolve('web-test-root');
  assert.equal(resolveWebAsset(root, '/'), path.join(root, 'index.html'));
  assert.equal(resolveWebAsset(root, '/assets/app.js'), path.join(root, 'assets', 'app.js'));
  assert.equal(resolveWebAsset(root, '/samples/a.hew'), path.join(root, 'samples', 'a.hew'));
  for (const bad of [
    '/../secret.txt',
    '/assets/../../secret.txt',
    '/assets/%2e%2e/%2e%2e/secret.txt',
    '/assets/%5c..%5csecret.txt',
    '/assets/a%00.js',
    '/assets/%E0%A4%A',
    '/C:/Windows/win.ini',
    '/%5c%5cserver%5cshare',
  ]) {
    assert.equal(resolveWebAsset(root, bad), null, `must reject ${bad}`);
  }
});

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hew-web-test-'));
  await mkdir(path.join(root, 'assets'));
  await mkdir(path.join(root, 'samples'));
  await writeFile(
    path.join(root, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>Hew</title><script type="module" src="/assets/app.js"></script></head><body><div id="root"></div></body></html>',
  );
  await writeFile(path.join(root, 'sw.js'), 'self.addEventListener("fetch",()=>{});');
  await writeFile(path.join(root, 'assets', 'app.js'), 'export const x = 1;');
  await writeFile(path.join(root, 'assets', 'lib.wasm'), Buffer.from([0, 97, 115, 109]));
  await writeFile(path.join(root, 'assets', 'font.ttf'), Buffer.alloc(16, 1));
  await writeFile(path.join(root, 'manifest.webmanifest'), '{"name":"Hew"}');
  await writeFile(path.join(root, 'samples', 'a.hew'), Buffer.from([7, 8, 9]));
  return root;
}

test('serves vendor web assets from its own loopback origin with GET/HEAD', async () => {
  const root = await fixture();
  const port = await freePort();
  const host = startHewWebServer({ root, port, attempts: 1 });
  try {
    const info = await host.ready;
    assert.equal(info.port, port);
    assert.equal(info.url, `http://127.0.0.1:${port}/`);
    const base = info.url;

    const home = await fetch(base);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /^text\/html/);
    assert.equal(home.headers.get('cache-control'), 'no-cache');
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
    assert.match(await home.text(), /<title>Hew<\/title>/);

    const js = await fetch(`${base}assets/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /^text\/javascript/);
    assert.match(js.headers.get('cache-control'), /max-age=86400/);
    assert.equal(await js.text(), 'export const x = 1;');

    const wasm = await fetch(`${base}assets/lib.wasm`);
    assert.equal(wasm.headers.get('content-type'), 'application/wasm');
    const wasmBytes = new Uint8Array(await wasm.arrayBuffer());
    assert.deepEqual(Array.from(wasmBytes), [0, 97, 115, 109]);

    const font = await fetch(`${base}assets/font.ttf`);
    assert.equal(font.headers.get('content-type'), 'font/ttf');
    await font.arrayBuffer();

    const sw = await fetch(`${base}sw.js`);
    assert.equal(sw.headers.get('cache-control'), 'no-cache');
    assert.match(await sw.text(), /addEventListener/);

    const manifest = await fetch(`${base}manifest.webmanifest`);
    assert.match(manifest.headers.get('content-type'), /^application\/manifest\+json/);

    const sample = await fetch(`${base}samples/a.hew`);
    assert.equal(sample.status, 200);
    assert.deepEqual(Array.from(new Uint8Array(await sample.arrayBuffer())), [7, 8, 9]);

    const head = await fetch(`${base}assets/app.js`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(Buffer.byteLength('export const x = 1;')));
    assert.equal(await head.text(), '');

    const post = await fetch(base, { method: 'POST', body: 'x' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
    await post.text();

    const missing = await fetch(`${base}assets/nope.js`);
    assert.equal(missing.status, 404);
    await missing.text();

    const traversal = await fetch(`${base}assets/%2e%2e/%2e%2e/secret.txt`);
    assert.ok([400, 404].includes(traversal.status), `traversal must not be served (got ${traversal.status})`);
    await traversal.text();
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('falls back to the next loopback port when the preferred one is busy and releases it on close', async () => {
  const root = await fixture();
  const preferred = await freePort();
  const blocker = http.createServer((req, res) => res.end('busy'));
  await new Promise((resolve, reject) => { blocker.once('error', reject); blocker.listen(preferred, '127.0.0.1', resolve); });
  const host = startHewWebServer({ root, port: preferred, attempts: 3 });
  try {
    const info = await host.ready;
    assert.ok(info.port > preferred && info.port <= preferred + 2, `unexpected fallback port ${info.port}`);
    assert.equal(info.url, `http://127.0.0.1:${info.port}/`);
    assert.match(await (await fetch(info.url)).text(), /<title>Hew<\/title>/);
    await host.close();
    const probe = net.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(info.port, '127.0.0.1', resolve); });
    await new Promise((resolve) => probe.close(resolve));
  } finally {
    await host.close();
    await new Promise((resolve) => blocker.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

test('embedded editor document carries the file-picker shim before Hew scripts, leaving the direct origin untouched', async () => {
  const root = await fixture();
  const port = await freePort();
  const host = startHewWebServer({ root, port, attempts: 1 });
  try {
    const info = await host.ready;
    const directHtml = await (await fetch(info.url)).text();
    assert.ok(directHtml.includes('<script type="module"'), 'fixture keeps its module script');
    assert.ok(!directHtml.includes(HEW_WEB_EMBED_SHIM_PATH), 'direct browser keeps native file pickers');

    const embeddedUrl = new URL(HEW_WEB_EMBED_PATH, info.url);
    const embedded = await fetch(embeddedUrl);
    assert.equal(embedded.status, 200);
    assert.match(embedded.headers.get('content-type'), /^text\/html/);
    assert.equal(embedded.headers.get('cache-control'), 'no-cache');
    assert.equal(embedded.headers.get('x-content-type-options'), 'nosniff');
    const html = await embedded.text();
    const shimAt = html.indexOf(`<script src="${HEW_WEB_EMBED_SHIM_PATH}"></script>`);
    const moduleAt = html.indexOf('<script type="module"');
    assert.ok(shimAt !== -1, 'embed document references the shim');
    assert.ok(moduleAt !== -1 && shimAt < moduleAt, 'classic shim runs before deferred module scripts');
    const tagText = `<script src="${HEW_WEB_EMBED_SHIM_PATH}"></script>`;
    assert.equal(html.indexOf(HEW_WEB_EMBED_SHIM_PATH, shimAt + tagText.length), -1, 'shim injected exactly once');
    assert.match(html, /<title>Hew<\/title>/);

    const head = await fetch(embeddedUrl, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(html)));
    assert.equal(await head.text(), '');

    const shim = await fetch(new URL(HEW_WEB_EMBED_SHIM_PATH, info.url));
    assert.equal(shim.status, 200);
    assert.match(shim.headers.get('content-type'), /^text\/javascript/);
    assert.equal(shim.headers.get('cache-control'), 'no-cache');
    assert.equal(await shim.text(), HEW_WEB_EMBED_SHIM);
    assert.match(HEW_WEB_EMBED_SHIM, /window\.self === window\.top/);
    assert.match(HEW_WEB_EMBED_SHIM, /window\.top\.location\.origin/);
    assert.match(HEW_WEB_EMBED_SHIM, /delete window\[name\]/);
    for (const picker of ['showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker']) {
      assert.ok(HEW_WEB_EMBED_SHIM.includes(`'${picker}'`));
    }

    // The path is on Hew's navigation-route denylist, so an older installed
    // service worker cannot answer this embed navigation with cached root HTML.
    const builtWorker = await readFile('vendor/hew/web/sw.js', 'utf8');
    assert.ok(builtWorker.includes('denylist:[/^\\/relay(\\/|$)/'), 'embed path bypasses Hew\'s navigation route');
    assert.match(embeddedUrl.pathname, /^\/relay(\/|$)/);

    // Unknown relay paths stay 404 rather than exposing a directory or index.
    const missing = await fetch(new URL('/relay/not-a-real-endpoint', info.url));
    assert.equal(missing.status, 404);
    await missing.text();
  } finally {
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('reports web-unavailable instead of throwing when no port can bind', async () => {
  const root = await fixture();
  const preferred = await freePort();
  const blocker = http.createServer();
  await new Promise((resolve, reject) => { blocker.once('error', reject); blocker.listen(preferred, '127.0.0.1', resolve); });
  // Occupy the whole attempted range if free; the first port is guaranteed busy.
  const extras = [];
  for (let i = 1; i < 2; i += 1) {
    const extra = http.createServer();
    try {
      await new Promise((resolve, reject) => { extra.once('error', reject); extra.listen(preferred + i, '127.0.0.1', resolve); });
      extras.push(extra);
    } catch { /* already busy: still unavailable */ }
  }
  const host = startHewWebServer({ root, port: preferred, attempts: 2 });
  try {
    await assert.rejects(host.ready, (err) => err && err.code === 'web-unavailable');
    assert.equal(host.url, '');
    await host.close();
  } finally {
    await host.close();
    await new Promise((resolve) => blocker.close(resolve));
    for (const extra of extras) await new Promise((resolve) => extra.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});
