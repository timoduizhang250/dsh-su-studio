import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';

// Local-only browser harness for the host-prepared SKP preview. It loads the
// shipped lib/client.js and drives the real RemoteSkpDocument path against a
// loopback copy of the host preview routes in host-preview-probe.mjs.
const loadedModule = (window as any).__SKP_MODULE__;
if (!loadedModule || loadedModule.id !== 'dsh-su-studio') throw new Error('lib/client.js did not register with __ModuleLoader__');
const clientExports = loadedModule.factory((id: string) => {
  if (id === 'react') return React;
  throw new Error('unexpected runtime require: ' + id);
});
const { SkpDocumentBody, SkpFileViewerBody, zh, interpolate, apply } = clientExports;
const params = new URLSearchParams(location.search);
const theme = params.get('theme') || 'dark';
const filePath = params.get('path');
const fileSize = Number(params.get('size') || '0');
const viewerMode = params.get('viewer') === 'better' ? 'better' : 'document';
if (!filePath) throw new Error('host harness needs ?path=');
document.documentElement.dataset.theme = theme;
document.documentElement.style.colorScheme = theme;

const probe: any = { mode: viewerMode, loadedVersion: null, failed: 0, reloads: 0, readCalls: 0, start: Date.now() };
(window as any).__HOST_PROBE__ = probe;
let registeredFileViewer: any = null;
const betterSidebar = {
  registerFileViewer(viewer: any) {
    registeredFileViewer = viewer;
    probe.fileViewerRegistered = viewer && viewer.id;
    return { dispose() { if (registeredFileViewer === viewer) registeredFileViewer = null; } };
  },
};
const fakeCtx = {
  effect() {},
  locale: { register() { return () => {}; }, bind() { return (key: string) => key; } },
  documentPreviews: { register() { return () => {}; } },
  slots: { inject(_name: string, cb: any) { return cb(); }, register() { return () => {}; } },
  sidebarRightTabs: { register() { return () => {}; } },
  sidebarRight: { openTab() { return {}; } },
  inject(names: string[], cb: any) {
    return cb(names.includes('betterSidebar') ? { get(name: string) { return name === 'betterSidebar' ? betterSidebar : undefined; } } : {});
  },
  remote: {
    workspaceFiles: {
      async readBytes(_sessionId: string, _path: string, options: any, signal?: AbortSignal) {
        probe.readCalls += 1;
        if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        if (!options?.range || options.range.offset !== 0 || options.range.length > 1) throw new Error('host probe should only read one byte');
        return {
          ok: true,
          value: {
            data: new Uint8Array([0]), bytes: fileSize, eof: fileSize <= 1, version: 'probe-v1',
            absolutePath: filePath, offset: 0,
          },
        };
      },
    },
  },
};
apply(fakeCtx);

function HostHarness() {
  const [revision, setRevision] = useState(1);
  const address = useMemo(() => `dsh-resource://file/session/harness/${encodeURIComponent(filePath as string)}`, []);
  const content = useMemo(() => ({
    kind: 'renderer', revision,
    loaded(version: string) { probe.loadedVersion = version; },
    failed() { probe.failed += 1; },
    reload() { probe.reloads += 1; setRevision((n: number) => n + 1); },
  }), [revision]);
  const t = (key: string, values?: Record<string, unknown>) => interpolate(zh[key] ?? key, values);
  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', minHeight: 0, position: 'relative' }}>
      <SkpDocumentBody resourceAddress={address} content={content} t={t} />
    </div>
  );
}

// Drives the exact optional better-sidebar extension seat and its async
// `load(path, scope)` result, instead of injecting `customData` by hand.
function BetterHarness() {
  const [customData, setCustomData] = useState<any>(null);
  const [attempt, setAttempt] = useState(0);
  const t = (key: string, values?: Record<string, unknown>) => interpolate(zh[key] ?? key, values);
  useEffect(() => {
    let cancelled = false;
    if (!registeredFileViewer || typeof registeredFileViewer.load !== 'function') {
      probe.loadError = 'better-sidebar did not register a file viewer';
      return undefined;
    }
    const scope = { sessionId: 'host-harness', cwd: params.get('cwd') || '/' };
    Promise.resolve(registeredFileViewer.load(filePath, scope, undefined)).then((result: any) => {
      if (cancelled) return;
      probe.loadResult = {
        ok: result?.ok,
        kind: result?.kind,
        preview: result?.preview,
        absolutePath: result?.absolutePath,
        total: result?.total,
        hasBytes: result?.bytes != null,
        error: result?.error,
      };
      probe.readCallsAfterLoad = probe.readCalls;
      setCustomData(result);
    }).catch((error: any) => {
      if (!cancelled) probe.loadError = String(error?.message || error);
    });
    return () => { cancelled = true; };
  }, [attempt]);
  if (!customData) return <div id="better-load-pending">{probe.loadError || 'loading better-sidebar viewer…'}</div>;
  const viewerContext = { locale: { bind() { return t; } } };
  return (
    <SkpFileViewerBody
      ctx={viewerContext}
      path={filePath}
      title={fileNameFromTitle(filePath as string)}
      customData={customData}
      onReload={() => { setCustomData(null); setAttempt((n: number) => n + 1); }}
    />
  );
}

function fileNameFromTitle(path: string) {
  return path.replace(/[?#].*$/, '').replace(/\\/g, '/').split('/').pop() || 'model.skp';
}

createRoot(document.getElementById('app')!).render(viewerMode === 'better' ? <BetterHarness /> : <HostHarness />);
