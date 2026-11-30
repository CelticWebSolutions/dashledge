import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// The view's model is a classic script (views load it with <script>); run it the same way.
vm.runInThisContext(readFileSync(new URL('../widgets/packages/proxmox/view/model.js', import.meta.url), 'utf8'));
const M = globalThis.proxmoxModel;

const read = path => readFile(new URL('../widgets/packages/proxmox/' + path, import.meta.url), 'utf8');

test('Proxmox renders natively with scaled px sizes and scaled node pages', async () => {
  assert.equal(JSON.parse(await read('widget.json')).view.viewport, 'native');
  const css = await read('view/style.css');
  const fixed = css.replace(/@media[^{]*\{/g, '').match(/(?<![\w.#-])(\d*\.?\d+)px\b/g) || [];
  assert.deepEqual(fixed.filter(v => !['0px', '1px'].includes(v) && !css.includes('calc(' + v + '*var(--px-scale,1))')), []);
  assert.match(await read('view/widget.js'), /clientWidth\/\(275\*scale\)/);
});

test('the cluster title uses the connection name, the cluster’s own name, or the host', async () => {
  const view = await read('view/widget.js');
  assert.match(view, /Dashledge\?\.displayName\(data\?\.name\)/);
  assert.doesNotMatch(await read('collector/api.mjs'), /"Proxmox cluster"/, 'no made-up name competes with the host');
});

test('layoutFor picks a composition for every section size, in reference px', () => {
  assert.equal(M.layoutFor(2560, 720, 4 / 3), 'full', 'One: the solo page renders natively');
  assert.equal(M.layoutFor(1920, 540), 'full', 'the whole reference canvas');
  assert.equal(M.layoutFor(1266, 540), 'wide', 'Featured main');
  assert.equal(M.layoutFor(953, 540), 'wide', 'Two');
  assert.equal(M.layoutFor(631, 540), 'tall', 'Three');
  assert.equal(M.layoutFor(470, 540), 'tall', 'Four');
  assert.equal(M.layoutFor(373, 540), 'tall', 'Five');
  assert.equal(M.layoutFor(631, 263), 'strip', 'Six and Featured side');
  assert.equal(M.layoutFor(172, 118), 'tiny', 'custom floor');
  assert.equal(M.layoutFor(90, 65), 'tiny', 'smallest custom split');
  assert.equal(M.layoutFor(280, 540), 'tiny', 'a column too narrow for the VM count');
  assert.equal(M.layoutFor(1000, 600), 'wide');
  assert.equal(M.layoutFor(1000, 600, 4 / 3), 'tall', 'scale divides before the tiers apply');
  assert.equal(M.layoutFor(0, 0), 'full', 'an unmeasured frame keeps the full layout');
  assert.equal(M.layoutFor(631, 263, 0), 'strip', 'a missing scale counts as 1');
});

test('the view never scrolls and lays out from html[data-layout]', async () => {
  const css = await read('view/style.css');
  assert.match(css, /body\{[^}]*height:100vh;overflow:hidden/);
  assert.doesNotMatch(css, /min-height:100vh/);
  assert.doesNotMatch(css, /@media\((max|min)-width:(520|850|851)px\)/, 'width breakpoints gave way to layout tiers');
  for (const tier of ['tall', 'strip', 'tiny']) assert.match(css, new RegExp('data-layout=' + tier));
  const html = await read('view/index.html');
  assert.ok(html.indexOf('src="model.js"') < html.indexOf('src="widget.js"'), 'the model loads before the view');
  assert.match(html, /id="vm-open"[^>]*aria-controls="vm-panel"/);
  assert.match(html, /id="vm-close"/);
  const view = await read('view/widget.js');
  assert.match(view, /proxmoxModel\.layoutFor\(window\.innerWidth,window\.innerHeight/);
  assert.match(view, /new ResizeObserver\(/);
  assert.match(view, /root\.dataset\.layout = layout/);
});
