import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import vm from 'node:vm';

const root = new URL('../widgets/packages/comfy/', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');

test('ComfyUI renders natively with every px size scaled', async () => {
  assert.equal(JSON.parse(await read('widget.json')).view.viewport, 'native');
  const css = await read('view/style.css');
  const fixed = css.replace(/@media[^{]*\{/g, '').match(/(?<![\w.#-])(\d*\.?\d+)px\b/g) || [];
  assert.deepEqual(fixed.filter(v => !['0px', '1px'].includes(v) && !css.includes('calc(' + v + '*var(--px-scale,1))')), []);
  assert.ok(!(await readdir(new URL('view/', root))).includes('touch-map.js'));
});

test('ComfyUI picks a layout for every section size', async () => {
  const context = {};
  vm.runInNewContext(await read('view/model.js'), context);
  const {layoutFor, roomy} = context.comfyModel;
  // Reference px each preset gives a section on a split page; One is the solo page / --px-scale.
  const sizes = {
    'One': [1920, 540, 'full'], 'Featured main': [1266, 540, 'wide'], 'Two': [953, 540, 'wide'],
    'Three': [631, 540, 'tall'], 'Four': [470, 540, 'tall'], 'Five': [373, 540, 'tall'],
    'Six': [631, 263, 'strip'], 'Featured side': [631, 263, 'strip'], 'Five, split once': [373, 263, 'strip'],
    'Custom floor': [172, 118, 'tiny'], 'Narrow column': [250, 540, 'tiny'], 'Thin strip': [953, 150, 'tiny'],
  };
  for (const [name, [w, h, want]] of Object.entries(sizes)) assert.equal(layoutFor(w, h), want, name);
  assert.equal(layoutFor(0, 0), 'wide', 'unmeasured frame keeps the default layout');
  assert.ok(roomy('full') && roomy('wide') && !roomy('tall') && !roomy('strip') && !roomy('tiny'));
  const {previews} = context.comfyModel;
  assert.deepEqual(['full', 'wide', 'tall', 'strip', 'tiny'].filter(previews), ['full', 'wide', 'tall'], 'tall keeps the latest output');
});

test('ComfyUI loads its model before the widget and styles every layout', async () => {
  const html = await read('view/index.html'), css = await read('view/style.css');
  assert.ok(html.indexOf('src="model.js"') > 0 && html.indexOf('src="model.js"') < html.indexOf('src="widget.js"'));
  for (const layout of ['tall', 'strip', 'tiny']) assert.ok(css.includes(`[data-layout=${layout}]`), layout);
});

test('ComfyUI image settings default to today’s behaviour and pick live frames first', async () => {
  const context = {};
  vm.runInNewContext(await read('view/model.js'), context);
  const {imageSettings, pickImage} = context.comfyModel;
  const manifest = JSON.parse(await read('widget.json'));
  const defaults = Object.fromEntries(manifest.settings.map(s => [s.id, s.default]));
  assert.ok(manifest.permissions.includes('settings'));
  assert.deepEqual({...imageSettings(defaults)}, {live: 'show', output: 'reveal'});
  assert.deepEqual({...imageSettings({live: 'nope', output: 7})}, {live: 'show', output: 'reveal'});
  const live = 'live-0-0123456789abcdef.jpg', output = '0-0123456789abcdef0123.jpg';
  const rendering = {status: 'Rendering', active: {id: 'job'}, live: {file: live, id: 'job'}, preview: output};
  const pick = (w, s, i = 0, stale = false) => ({...pickImage(w, i, imageSettings(s), stale)});
  assert.deepEqual(pick(rendering, {}), {kind: 'live', file: live, policy: 'show'});
  assert.deepEqual(pick(rendering, {live: 'hide'}), {kind: 'output', file: output, policy: 'reveal'});
  assert.deepEqual(pick(rendering, {live: 'hide', output: 'hide'}), {kind: null, file: null, policy: null});
  assert.equal(pick({...rendering, live: {file: live, id: 'older job'}}, {}).kind, 'output', 'a frame from another job');
  assert.equal(pick({...rendering, active: null, status: 'Idle'}, {output: 'show'}).policy, 'show');
  assert.equal(pick(rendering, {}, 1).kind, null, 'another worker’s files');
  assert.equal(pick({...rendering, live: {file: '../x.jpg', id: 'job'}, preview: 'a.jpg'}, {}).kind, null);
  assert.equal(pick(rendering, {}, 0, true).kind, null, 'stale');
  assert.equal(pick({...rendering, status: 'Offline'}, {}).kind, null);
});

test('an expanded ComfyUI card leaves out the frame only for an image the settings hide', async () => {
  const context = {};
  vm.runInNewContext(await read('view/model.js'), context);
  const {imageSettings, imageHeld} = context.comfyModel;
  const held = (w, s, stale = false) => imageHeld(w, imageSettings(s), stale);
  const idle = {status: 'Idle', active: null}, rendering = {status: 'Rendering', active: {id: 'job'}};
  assert.equal(held(idle, {}), false, 'output waits for a tap: the frame stays');
  assert.equal(held(idle, {output: 'hide'}), true);
  assert.equal(held(rendering, {output: 'hide'}), false, 'live frames may still arrive');
  assert.equal(held(rendering, {output: 'hide', live: 'hide'}), true);
  assert.equal(held(rendering, {live: 'hide'}), false);
  assert.equal(held({status: 'Offline'}, {output: 'hide'}), false);
  assert.equal(held(idle, {output: 'hide'}, true), false, 'stale');
});
