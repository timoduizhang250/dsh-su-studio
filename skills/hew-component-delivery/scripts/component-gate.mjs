#!/usr/bin/env node
// Componentization gate for hew-component-delivery.
// Read-only: queries a saved .hew through hew-cli, never mutates the document.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const USAGE = `Usage: node component-gate.mjs <checkpoint.hew> [--stage part|final] [--log file] [--cli hew-cli] [--quiet]

Exit code 0 only when the gate passes. The gate rejects:
  - any top-level raw object or raw group;
  - no top-level component instance;
  - an automatically named component definition or top-level instance;
  - for --stage final, anything other than exactly one top-level instance.

Set HEW_CLI or pass --cli when hew-cli is not on PATH.`;

function failUsage(message) {
  console.error(message + '\n\n' + USAGE);
  process.exitCode = 2;
}

function parse(argv) {
  const out = { stage: 'part', log: null, cli: process.env.HEW_CLI || 'hew-cli', quiet: false, file: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { console.log(USAGE); process.exit(0); }
    if (arg === '--stage' || arg === '--log' || arg === '--cli') {
      const value = argv[++i];
      if (!value) throw new Error(`${arg} needs a value`);
      out[arg.slice(2)] = value;
    } else if (arg === '--quiet') out.quiet = true;
    else if (arg.startsWith('--')) throw new Error(`unknown option: ${arg}`);
    else if (out.file) throw new Error('only one checkpoint file may be checked at a time');
    else out.file = arg;
  }
  if (!out.file) throw new Error('missing checkpoint .hew path');
  if (!['part', 'final'].includes(out.stage)) throw new Error('--stage must be part or final');
  return out;
}

function autoName(name) {
  const text = String(name ?? '').trim();
  if (!text) return 'empty name';
  // Hew-generated default labels. A semantic name such as "Bench Leg - Oak" stays valid.
  if (/^(?:Component|Definition|Group|Material|Tag|Layer|Style)\s*\d+$/i.test(text)) return 'default name';
  if (/^(?:组件|组)\s*\d+$/.test(text)) return 'default name';
  if (/^组.*#\d+$/.test(text)) return 'default name';
  return null;
}

let opts;
try {
  opts = parse(process.argv.slice(2));
} catch (error) {
  failUsage(error.message);
  process.exit();
}

const file = resolve(opts.file);
if (!existsSync(file)) {
  console.error(`checkpoint not found: ${file}`);
  process.exitCode = 2;
} else {
  const result = spawnSync(opts.cli, ['dispatch', 'hew.query.scene', '{}', '--file', file], {
    encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, windowsHide: true,
  });
  let envelope;
  try {
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`hew-cli exited ${result.status}: ${(result.stderr || result.stdout || '').trim().slice(0, 500)}`);
    envelope = JSON.parse(String(result.stdout).replace(/^\uFEFF/, '').trim());
    if (envelope.error) throw new Error(envelope.error.message || JSON.stringify(envelope.error));
  } catch (error) {
    console.error(`component gate could not read the checkpoint: ${error.message}`);
    process.exitCode = 2;
  }
  if (envelope) {
    const scene = envelope.result?.scene ?? envelope.result ?? envelope;
    if (!Array.isArray(scene.tree) || !Array.isArray(scene.components)) {
      console.error('component gate: hew.query.scene returned an unexpected shape');
      process.exitCode = 2;
    } else {
      const tree = scene.tree;
      const components = scene.components;
      const top = { object: 0, group: 0, instance: 0, other: 0 };
      for (const node of tree) {
        if (node.kind === 'object' || node.kind === 'group' || node.kind === 'instance') top[node.kind]++;
        else top.other++;
      }
      const definitionsById = new Map(components.map((c) => [c.id, c]));
      const used = components.filter((c) => (c.usage ?? c.instance_count ?? 0) > 0);
      const shared = used.filter((c) => (c.usage ?? c.instance_count ?? 0) > 1).length;
      const failures = [];
      const warnings = [];
      if (top.object > 0) failures.push(`${top.object} top-level raw object(s); componentize them before continuing`);
      if (top.group > 0) failures.push(`${top.group} top-level raw group(s); make one semantic Component definition instead`);
      if (top.other > 0) failures.push(`${top.other} top-level node(s) of an unsupported kind`);
      if (top.instance === 0) failures.push('no top-level component instance; create the first component before opening the gate');
      if (opts.stage === 'final' && top.instance !== 1) failures.push(`final stage requires exactly 1 top-level total component, got ${top.instance}`);

      const badDefinitions = used.filter((c) => !c.name || autoName(c.name)).map((c) => ({ id: c.id, name: c.name }));
      if (badDefinitions.length) failures.push(`automatically named/unused-looking component definition(s): ${badDefinitions.map((c) => `${c.id} "${c.name ?? ''}"`).join(', ')}; rename the definition id (cmp_…), not only its instance`);

      const badInstances = tree.filter((n) => n.kind === 'instance' && autoName(n.name)).map((n) => ({ id: n.id, name: n.name, definition: n.def }));
      if (badInstances.length) failures.push(`automatically named top-level instance(s): ${badInstances.map((n) => `${n.id} "${n.name ?? ''}"`).join(', ')}`);
      for (const n of tree.filter((n) => n.kind === 'instance')) {
        if (!n.def || !definitionsById.has(n.def)) failures.push(`top-level instance ${n.id} does not reference a definition in scene.components`);
      }
      const unused = components.filter((c) => (c.usage ?? c.instance_count ?? 0) === 0);
      if (unused.length) warnings.push(`${unused.length} unused component definition(s); optional cleanup before final audit`);
      if (opts.stage === 'part' && top.instance === 1) warnings.push('only 1 top-level instance so far; if modeling is complete use --stage final');

      const record = {
        at: new Date().toISOString(), file, stage: opts.stage, ok: failures.length === 0,
        topLevel: top, components: components.length, usedDefinitions: used.length, sharedDefinitions: shared,
        definitions: components.map((c) => ({ id: c.id, name: c.name, usage: c.usage ?? c.instance_count ?? 0 })),
        autoNamedDefinitions: badDefinitions, failures, warnings,
      };
      if (opts.log) {
        const logPath = resolve(opts.log);
        mkdirSync(dirname(logPath), { recursive: true });
        appendFileSync(logPath, JSON.stringify(record) + '\n', 'utf8');
      }
      if (!opts.quiet || !record.ok) {
        console.log(JSON.stringify({ ...record, definitions: undefined }, null, 2));
      }
      process.exitCode = record.ok ? 0 : 1;
    }
  }
}
