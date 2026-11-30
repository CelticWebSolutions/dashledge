import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const root = new URL('../widgets/packages/unraid/', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');

test('Unraid ships no personal hostname and names the server from its data', async () => {
  const files = ['widget.json', 'view/index.html', 'view/widget.js', 'view/assignments.js', 'view/catalog-icons.js',
    'collector/capture.mjs', 'collector/telemetry.mjs'];
  for (const file of files) assert.doesNotMatch(await read(file), /goliath/i, file);
  const view = await read('view/widget.js');
  assert.match(view, /Dashledge\?\.displayName\(s\.hostname\)/);
  assert.match(view, /s\?\.kind==='unraid'/, 'the view accepts the collector’s snapshot kind');
  assert.match(await read('collector/capture.mjs'), /await run\('unraid'\)/);
});

test('Unraid renders natively with px sizes scaled to their reference size', async () => {
  const manifest = JSON.parse(await read('widget.json'));
  assert.equal(manifest.view.viewport, 'native');
  const css = await read('view/style.css');
  const fixed = css.replace(/@media[^{]*\{/g, '').match(/(?<![\w.#-])(\d*\.?\d+)px\b/g) || [];
  const unscaled = fixed.filter(v => !['0px', '1px'].includes(v) && !css.includes('calc(' + v + '*var(--px-scale,1))'));
  assert.deepEqual(unscaled, []);
  assert.ok(!(await readdir(new URL('view/', root))).includes('touch-map.js'));
});

vm.runInThisContext(readFileSync(new URL('../widgets/packages/unraid/view/model.js', import.meta.url), 'utf8'));
const {layoutFor} = globalThis.unraidModel;

test('Unraid picks a composition for every section size, in reference px', () => {
  assert.equal(layoutFor(2560 / (4 / 3), 720 / (4 / 3)), 'full', 'One: the whole Edge, native');
  assert.equal(layoutFor(1266, 540), 'wide', 'Featured main');
  assert.equal(layoutFor(953, 540), 'wide', 'Two');
  assert.equal(layoutFor(631, 540), 'tall', 'Three');
  assert.equal(layoutFor(470, 540), 'tall', 'Four');
  assert.equal(layoutFor(373, 540), 'tall', 'Five');
  assert.equal(layoutFor(631, 263), 'strip', 'Six and Featured side');
  assert.equal(layoutFor(172, 118), 'tiny', 'custom floor');
  assert.equal(layoutFor(90, 65), 'tiny', 'smallest custom split');
  assert.equal(layoutFor(260, 540), 'tiny', 'a narrow column');
  assert.equal(layoutFor(1920, 300), 'strip', 'a short band across the Edge');
  assert.equal(layoutFor(0, 0), 'tiny', 'before the frame has a size');
});

test('Unraid wires its layout into the view and styles every tier', async () => {
  const html = await read('view/index.html');
  assert.ok(html.indexOf('src="model.js"') < html.indexOf('src="widget.js"'), 'model.js loads before widget.js');
  const view = await read('view/widget.js');
  assert.match(view, /unraidModel\.layoutFor\(innerWidth\/s,innerHeight\/s\)/);
  assert.match(view, /dataset\.layout=mode/);
  assert.match(view, /new ResizeObserver\(relayout\)/);
  const css = await read('view/style.css');
  for (const tier of ['tall', 'strip', 'tiny']) assert.match(css, new RegExp(`\\[data-layout=${tier}\\]`), tier);
  assert.doesNotMatch(css, /max-height:2[46]0px/, 'the old short rules that missed Six are gone');
  assert.doesNotMatch(css, /\[data-layout=tiny\] \.heading/, 'tiny keeps the inspector’s ‹ Overview button');
});
