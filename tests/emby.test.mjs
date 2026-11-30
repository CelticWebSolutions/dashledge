import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const root = new URL('../widgets/packages/emby/', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');

test('Emby ships no personal hostname and names the server it reads', async () => {
  for (const file of ['widget.json', 'view/index.html', 'view/widget.js', 'collector/capture.mjs'])
    assert.doesNotMatch(await read(file), /goliath/i, file);
  const view = await read('view/widget.js');
  assert.match(view, /Dashledge\?\.displayName\(value\('info'\)\?\.ServerName\)/);
  assert.match(view, /'No active streams on '\+serverName\(\)/);
});

test('Emby renders natively with every px size scaled', async () => {
  assert.equal(JSON.parse(await read('widget.json')).view.viewport, 'native');
  const css = await read('view/style.css');
  const fixed = css.replace(/@media[^{]*\{/g, '').match(/(?<![\w.#-])(\d*\.?\d+)px\b/g) || [];
  assert.deepEqual(fixed.filter(v => !['0px', '1px'].includes(v) && !css.includes('calc(' + v + '*var(--px-scale,1))')), []);
  assert.ok(!(await readdir(new URL('view/', root))).includes('touch-map.js'));
});

vm.runInThisContext(readFileSync(new URL('../widgets/packages/emby/view/model.js', import.meta.url), 'utf8'));
const M = globalThis.embyModel;

test('Emby picks a composition for every section size', () => {
  const at = (w, h, n) => M.layoutFor(w, h, n);
  // One (solo): the native 2560 × 720 frame is 1920 × 540 reference px.
  assert.deepEqual(at(1920, 540, 4), {mode: 'full', columns: 3, carousel: true}, 'One, four streams');
  assert.deepEqual(at(1920, 540, 2), {mode: 'full', columns: 2, carousel: false}, 'One, two streams');
  assert.deepEqual(at(1266, 540, 4), {mode: 'wide', columns: 3, carousel: true}, 'Featured main');
  assert.deepEqual(at(953, 540, 4), {mode: 'wide', columns: 2, carousel: true}, 'Two');
  assert.deepEqual(at(953, 540, 1), {mode: 'wide', columns: 1, carousel: false});
  assert.deepEqual(at(631, 540, 4), {mode: 'tall', columns: 1, carousel: true}, 'Three');
  assert.deepEqual(at(470, 540, 4), {mode: 'tall', columns: 1, carousel: true}, 'Four');
  assert.deepEqual(at(470, 540, 1), {mode: 'tall', columns: 1, carousel: false}, 'Four, one stream');
  assert.deepEqual(at(373, 540, 4), {mode: 'tall', columns: 1, carousel: true}, 'Five');
  assert.deepEqual(at(631, 263, 4), {mode: 'strip', columns: 1, carousel: true}, 'Six and Featured side');
  assert.deepEqual(at(1900, 263, 4), {mode: 'strip', columns: 3, carousel: true}, 'a wide short custom band');
  assert.deepEqual(at(172, 118, 4), {mode: 'tiny', columns: 1, carousel: true}, 'custom floor');
  assert.deepEqual(at(90, 65, 0), {mode: 'tiny', columns: 1, carousel: false}, 'smallest split');
  for (const [w, h] of [[1920, 540], [470, 540], [631, 263], [172, 118]])
    assert.deepEqual(at(w, h, 0), {...at(w, h, 0), columns: 1, carousel: false}, 'idle shows the one recently added hero');
  assert.equal(at(299, 540, 1).mode, 'tiny');
  assert.equal(at(300, 330, 1).mode, 'tall');
  assert.equal(at(300, 329, 1).mode, 'strip');
  assert.equal(at(1699, 540, 1).mode, 'wide');
  assert.equal(at(1700, 540, 1).mode, 'full');
});

test('Emby measures in reference px and re-measures on resize', async () => {
  const html = await read('view/index.html');
  assert.ok(html.indexOf('src="model.js"') > 0 && html.indexOf('src="model.js"') < html.indexOf('src="widget.js"'), 'model.js loads before widget.js');
  const view = await read('view/widget.js');
  assert.match(view, /getPropertyValue\('--px-scale'\)/);
  assert.match(view, /layoutFor\(innerWidth\/scale,innerHeight\/scale,count\)/);
  assert.match(view, /root\.dataset\.layout=next\.mode/);
  assert.match(view, /new ResizeObserver/);
  const css = await read('view/style.css');
  assert.doesNotMatch(css, /@media\((max|min)-(width|height)/, 'sizes come from data-layout, not viewport media queries');
  assert.match(css, /\[data-layout=tall\][^{]*\) :is\(#rail,#additions\)\{display:none/);
});
