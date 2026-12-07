import './helpers/bundled-packages.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {originalKinds} from '../ui/model.js';
import {handOff, handoffs, waitingHandoff, handoffTitle, finishHandoffs, forgetHandoffs} from '../ui/upgrade-handoff.js';
import {needsYou} from '../ui/overview.js';
import {marketplaceGroups} from '../ui/marketplace.js';

const PLUGIN = 'plugin.dashledge.cluster';
// A pretend bundled widget `cluster` that became the first-party plugin above.
const table = carried => ({cluster: {id: PLUGIN, title: 'Cluster', carry: config => carried.push(config.sources.length)}});

// A layout saved while `cluster` was bundled: a full-screen page, a tile beside another
// widget with its own colours, two connections, a default and a hidden flag elsewhere.
const saved = () => ({
  version: 1,
  pages: [
    {id: 'p1', name: 'Lab', preset: 'Two', slots: [
      {id: 's1', kind: 'omlx', source: 'o1', volume: ''},
      {id: 's2', kind: 'cluster', source: 'c2', volume: '', colors: {accent: '#f00'}}]},
    {id: 'p2', name: 'Cluster', preset: 'One', slots: [{id: 's3', kind: 'cluster', source: 'c1', volume: ''}]},
  ],
  sources: [
    {id: 'o1', kind: 'omlx', name: 'Studio Mac', address: 'http://localhost:8000'},
    {id: 'c1', kind: 'cluster', name: 'Home', address: 'https://pve.local:8006'},
    {id: 'c2', kind: 'cluster', name: '', address: 'https://lab.local:8006/pve', gpuGuests: {101: 'root@worker.local'}},
  ],
  widgetDefaults: {cluster: 'c1', omlx: 'o1'},
  removedWidgets: ['weather'],
  plugins: [],
});

test('every hand-off names a first-party plugin and a widget that is no longer bundled', () => {
  for (const [kind, plugin] of Object.entries(handoffs)) {
    assert.ok(!originalKinds.includes(kind), kind + ' is still bundled');
    assert.match(plugin.id, /^plugin\.dashledge\.[a-z0-9-]+$/);
    assert.ok(plugin.title);
  }
});

test('the hand-off table matches the pairs Rust allows a credential to move between', () => {
  const rust = readFileSync(new URL('../src-tauri/src/handoff.rs', import.meta.url), 'utf8');
  const listed = rust.match(/pub\(crate\) const HANDOFFS: &\[\(&str, &str\)\] = &\[([^\]]*)\];/);
  assert.ok(listed, 'HANDOFFS in handoff.rs');
  const pairs = [...listed[1].matchAll(/\("([^"]+)",\s*"([^"]+)"\)/g)].map(m => [m[1], m[2]]);
  assert.deepEqual(pairs, Object.entries(handoffs).map(([kind, plugin]) => [kind, plugin.id]));
});

test('placements, connections and the default move to the plugin, keeping everything else', () => {
  const carried = [], config = saved();
  assert.equal(handOff(config, table(carried)), true);
  assert.deepEqual(config.pages[0].slots[1], {id: 's2', kind: PLUGIN, source: 'c2', volume: '', colors: {accent: '#f00'}});
  assert.deepEqual(config.pages[1].slots, [{id: 's3', kind: PLUGIN, source: 'c1', volume: ''}]);
  assert.deepEqual(config.pages[0].slots[0], {id: 's1', kind: 'omlx', source: 'o1', volume: ''});
  assert.deepEqual(config.sources.map(s => [s.id, s.kind, s.address]),
    [['o1', 'omlx', 'http://localhost:8000'], ['c1', PLUGIN, 'https://pve.local:8006'], ['c2', PLUGIN, 'https://lab.local:8006/pve']]);
  assert.deepEqual(config.widgetDefaults, {omlx: 'o1', [PLUGIN]: 'c1'});
  assert.deepEqual(config.removedWidgets, ['weather']);
  assert.deepEqual(config.handoffs, {[PLUGIN]: {from: 'cluster', title: 'Cluster'}});
  assert.deepEqual(carried, [3], 'carry runs once, before the connections move');
  // Every later load leaves it alone.
  const after = JSON.stringify(config);
  assert.equal(handOff(config, table(carried)), false);
  assert.equal(JSON.stringify(config), after);
  assert.deepEqual(carried, [3]);
});

test('a hidden widget with nothing placed or saved only loses its hidden flag', () => {
  const carried = [], config = {version: 1, pages: [{id: 'p', name: 'A', preset: 'One', slots: [{id: 's', kind: 'empty'}]}],
    sources: [], plugins: [], removedWidgets: ['cluster', 'weather'], widgetDefaults: {cluster: ''}};
  assert.equal(handOff(config, table(carried)), true);
  assert.deepEqual(config.removedWidgets, ['weather']);
  assert.deepEqual(config.widgetDefaults, {[PLUGIN]: ''});
  assert.equal(config.handoffs, undefined, 'nothing waits for an install');
  assert.deepEqual(carried, []);
});

test('a layout without the retired widget is untouched', () => {
  const config = saved();
  for (const page of config.pages) page.slots = page.slots.filter(s => s.kind !== 'cluster');
  config.sources = config.sources.filter(s => s.kind !== 'cluster');
  delete config.widgetDefaults.cluster;
  const before = JSON.stringify(config);
  assert.equal(handOff(config, table([])), false);
  assert.equal(JSON.stringify(config), before);
});

test('the plugin waits, named, until it is installed', () => {
  const config = saved();
  handOff(config, table([]));
  assert.deepEqual(waitingHandoff(config, PLUGIN), {from: 'cluster', title: 'Cluster'});
  assert.equal(handoffTitle(config, PLUGIN), 'Cluster');
  assert.equal(waitingHandoff(config, 'omlx'), null);
  config.plugins.push({id: PLUGIN, apiVersion: 2, title: 'Cluster'});
  assert.equal(waitingHandoff(config, PLUGIN), null);
});

test('credentials move once the plugin is installed, one request per address', async () => {
  const config = saved();
  handOff(config, table([]));
  const calls = [];
  const invoke = async (method, args) => { calls.push([method, args]); return true; };
  // Not installed yet: nothing is asked of Rust.
  assert.deepEqual(await finishHandoffs(config, invoke), {finished: [], error: null});
  assert.deepEqual(calls, []);
  config.plugins.push({id: PLUGIN, apiVersion: 2, title: 'Cluster'});
  config.sources.push({id: 'c3', kind: PLUGIN, name: 'Same server', address: 'https://pve.local:8006'});
  assert.deepEqual(await finishHandoffs(config, invoke), {finished: [PLUGIN], error: null});
  assert.deepEqual(calls, [
    ['handoff_credential', {from: 'cluster', to: PLUGIN, address: 'https://pve.local:8006'}],
    ['handoff_credential', {from: 'cluster', to: PLUGIN, address: 'https://lab.local:8006/pve'}]]);
  assert.equal(forgetHandoffs(config, [PLUGIN]), true);
  assert.equal(config.handoffs, undefined);
  assert.equal(forgetHandoffs(config, []), false);
});

test('a refused or failed move stays to try again, and names why', async () => {
  const config = saved();
  handOff(config, table([]));
  config.plugins.push({id: PLUGIN, apiVersion: 2, title: 'Cluster'});
  const locked = async (_, {address}) => { if (address.includes('lab')) throw Error('Keychain access was declined'); return true; };
  assert.deepEqual(await finishHandoffs(config, locked), {finished: [], error: 'Keychain access was declined'});
  assert.ok(config.handoffs[PLUGIN], 'still waiting');
  // Nothing saved at an address isn't a failure: the plugin asks for a credential as usual.
  assert.deepEqual(await finishHandoffs(config, async () => false), {finished: [PLUGIN], error: null});
});

test('Overview lists the plugin to install, once, with where it is placed', () => {
  const config = saved();
  handOff(config, table([]));
  const items = needsYou(config, {stateOf: () => ({key: 'ready'}), titleOf: kind => kind});
  const rows = items.filter(item => item.kind === PLUGIN);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'Cluster moved to the Plugin Directory');
  assert.match(rows[0].detail, /^Lab · Section 2 and Cluster · Section 1 wait for it\. Install it/);
  assert.deepEqual(rows[0].action, {label: 'Install…', route: {tab: 'Marketplace', widget: PLUGIN}});
  config.plugins.push({id: PLUGIN, apiVersion: 2, title: 'Cluster'});
  assert.ok(!needsYou(config, {stateOf: () => ({key: 'ready'})}).some(item => item.id === 'handoff:' + PLUGIN));
});

test('the Plugin Directory lists a waiting replacement under Needs your attention', () => {
  const view = {plugins: [
    {id: PLUGIN, title: 'Cluster', category: 'Servers & storage', available: '1.0.0'},
    {id: 'plugin.dashledge.other', title: 'Other', category: 'Servers & storage', available: '1.0.0'}]};
  assert.deepEqual(marketplaceGroups(view, '', id => id === PLUGIN).attention.map(p => p.id), [PLUGIN]);
  assert.deepEqual(marketplaceGroups(view).attention, []);
  view.plugins[0].installed = '1.0.0';
  assert.deepEqual(marketplaceGroups(view, '', id => id === PLUGIN).attention, []);
});

// A layout from before 0.45.0: Proxmox GPU guests, ComfyUI workers, one with its own SSH.
const lab = () => ({
  pages: [{id: 'p', name: 'Lab', preset: 'Two', slots: [
    {id: 's', kind: 'proxmox', source: 'x', volume: ''}, {id: 't', kind: 'comfy', source: 'c1', volume: ''}]}],
  sources: [
    {id: 'x', kind: 'proxmox', name: 'PVE', address: 'https://pve.local:8006',
      gpuGuests: {101: 'root@worker.local', 102: {target: 'me@gpu.local', identityFile: '~/.ssh/lab'}, 103: 'root@spare.local'}},
    {id: 'c1', kind: 'comfy', name: 'Worker', address: 'http://Worker.local:8188'},
    {id: 'c2', kind: 'comfy', name: 'GPU', address: 'http://gpu.local:8188'},
    {id: 'c3', kind: 'comfy', name: 'Own', address: 'http://spare.local:8188', gpuSsh: {target: 'mine@spare.local'}},
    {id: 'c4', kind: 'comfy', name: 'Other', address: 'http://other.local:8188'},
  ],
  widgetDefaults: {comfy: 'c2'},
  plugins: [],
});

test('Proxmox GPU guests become GPU load over SSH on the ComfyUI connection on the same host', () => {
  // Proxmox's hand-off alone, as 0.45.0 shipped it.
  const config = lab();
  assert.equal(handOff(config, {proxmox: handoffs.proxmox}), true);
  assert.deepEqual(config.sources.map(s => [s.id, s.kind, s.gpuSsh ?? null]), [
    ['x', 'plugin.dashledge.proxmox', null],
    ['c1', 'comfy', {target: 'root@worker.local'}],
    ['c2', 'comfy', {target: 'me@gpu.local', identityFile: '~/.ssh/lab'}],
    ['c3', 'comfy', {target: 'mine@spare.local'}],
    ['c4', 'comfy', null],
  ]);
  assert.equal('gpuGuests' in config.sources[0], false, 'the mappings go with the bundled widget');
  assert.deepEqual(config.handoffs, {'plugin.dashledge.proxmox': {from: 'proxmox', title: 'Proxmox'}});
  // A second load changes nothing.
  assert.equal(handOff(config, {proxmox: handoffs.proxmox}), false);
});

// What upgrading from before 0.45.0 straight to this release leaves.
const MOVED = [
  ['x', 'plugin.dashledge.proxmox', undefined, undefined],
  ['c1', 'plugin.dashledge.comfyui', 'comfyui', undefined],
  ['c2', 'plugin.dashledge.comfyui', 'comfyui', undefined],
  ['c3', 'plugin.dashledge.comfyui', 'comfyui', undefined],
  ['c4', 'plugin.dashledge.comfyui', 'comfyui', undefined],
];
const NOTE = 'GPU load over SSH doesn’t move to the plugin. Pair Dashledge Host Helper on worker.local, gpu.local and spare.local for GPU load.';

test('ComfyUI moves to its plugin; GPU load over SSH, its own or a Proxmox guest’s, becomes a note to pair Host Helper', () => {
  const config = lab();
  assert.equal(handOff(config), true);
  assert.deepEqual(config.sources.map(s => [s.id, s.kind, s.type, s.gpuSsh]), MOVED);
  assert.equal('gpuGuests' in config.sources[0], false);
  assert.deepEqual(config.pages[0].slots.map(s => [s.id, s.kind, s.source]),
    [['s', 'plugin.dashledge.proxmox', 'x'], ['t', 'plugin.dashledge.comfyui', 'c1']]);
  assert.deepEqual(config.widgetDefaults, {'plugin.dashledge.comfyui': 'c2'});
  assert.deepEqual(config.handoffs, {
    'plugin.dashledge.proxmox': {from: 'proxmox', title: 'Proxmox'},
    'plugin.dashledge.comfyui': {from: 'comfy', title: 'ComfyUI', note: NOTE},
  });
  assert.equal(waitingHandoff(config, 'plugin.dashledge.comfyui').note, NOTE);
  assert.equal(handOff(config), false, 'a second load changes nothing');
});

test('the two hand-offs agree whichever runs first', () => {
  const config = lab();
  handOff(config, {comfy: handoffs.comfy, proxmox: handoffs.proxmox});
  assert.deepEqual(config.sources.map(s => [s.id, s.kind, s.type, s.gpuSsh]), MOVED);
  assert.equal(config.handoffs['plugin.dashledge.comfyui'].note, NOTE);
});

test('a layout already on 0.45.0 keeps the guests Proxmox gave ComfyUI as the note', () => {
  const config = lab();
  handOff(config, {proxmox: handoffs.proxmox});
  handOff(config);
  assert.deepEqual(config.sources.map(s => [s.id, s.kind, s.type, s.gpuSsh]), MOVED);
  assert.equal(config.handoffs['plugin.dashledge.comfyui'].note, NOTE);
});

test('ComfyUI without GPU load over SSH moves with no note, and a typed connection keeps its type', () => {
  const config = {pages: [], plugins: [], sources: [
    {id: 'c', kind: 'comfy', name: '', address: 'http://worker.local:8188'},
    {id: 'd', kind: 'comfy', name: '', address: 'http://other.local:8188', type: 'comfyui'}]};
  assert.equal(handOff(config), true);
  assert.deepEqual(config.sources.map(s => [s.kind, s.type]), [['plugin.dashledge.comfyui', 'comfyui'], ['plugin.dashledge.comfyui', 'comfyui']]);
  assert.deepEqual(config.handoffs, {'plugin.dashledge.comfyui': {from: 'comfy', title: 'ComfyUI'}});
});

test('the note shows wherever the hand-off waits', () => {
  for (const [file, use] of [['dashboard.js', /moved\.note/], ['overview.js', /handoff\.note/], ['marketplace.js', /moved\.note/]])
    assert.match(readFileSync(new URL('../ui/' + file, import.meta.url), 'utf8'), use, file);
});
