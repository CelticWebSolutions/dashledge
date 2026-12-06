import test from 'node:test';
import assert from 'node:assert/strict';
import {desktopParams, desktopTarget} from '../ui/desktop-host.js';

const page = {id: 'p1', name: 'Everyday', preset: 'Four', slots: [
  {id: 's1', kind: 'clock'}, {id: 's2', kind: 'cpu'}, {id: 's3', kind: 'empty'}, {id: 's4', kind: 'notes'}]};
const config = {pages: [page, {id: 'p2', name: 'Other', preset: 'One', slots: [{id: 'x', kind: 'gpu'}]}]};

test('only a desktop window is a desktop host', () => {
  assert.equal(desktopParams('?page=p1'), null);
  assert.deepEqual(desktopParams('?host=desktop&page=p1&slot=s2'), {page: 'p1', slot: 's2'});
});

test('a whole page uses the Edge canvas', () => {
  const t = desktopTarget({page: 'p1', slot: ''}, config);
  assert.equal(t.view, page);
  assert.deepEqual(t.canvas, [1920, 540]);
  assert.deepEqual(desktopTarget({page: 'p1', slot: ''}, config, true).canvas, [540, 1920]);
});

test('one section shows alone at the size it has on the Edge', () => {
  const t = desktopTarget({page: 'p1', slot: 's2'}, config);
  assert.equal(t.single, true);
  assert.equal(t.view.id, 'p1');
  assert.deepEqual(t.view.slots.map(s => s.id), ['s2']);
  assert.equal(t.view.preset, 'One');
  assert.deepEqual(t.canvas, [480, 540]);
});

test('a custom region keeps its shape, turned on a vertical Edge', () => {
  const custom = {...page, regions: [{x: 0, y: 0, w: .5, h: .5}, {x: .5, y: 0, w: .5, h: 1}, {x: 0, y: .5, w: .25, h: .5}, {x: .25, y: .5, w: .25, h: .5}]};
  const c = {pages: [custom]};
  assert.deepEqual(desktopTarget({page: 'p1', slot: 's1'}, c).canvas, [960, 270]);
  assert.deepEqual(desktopTarget({page: 'p1', slot: 's2'}, c, true).canvas, [540, 960]);
});

test('a removed page or section is reported, not shown', () => {
  assert.deepEqual(desktopTarget({page: 'gone', slot: ''}, config), {missing: 'page'});
  assert.deepEqual(desktopTarget({page: 'p1', slot: 'gone'}, config), {missing: 'section'});
  assert.deepEqual(desktopTarget({page: 'p1', slot: 's3'}, config), {missing: 'section'});
});

// A pinned section's canvas is known only once the dashboard draws it. Locking the window's
// shape before that (on the frame's load) used the Edge's 32:9 and squashed the window; on
// Wayland and X11 the next lock could read the size before the squash landed and leave it.
test('a desktop window locks its shape only once the dashboard has drawn', async () => {
  const {readFile} = await import('node:fs/promises');
  const desktop = await readFile(new URL('../ui/desktop.js', import.meta.url), 'utf8');
  const dashboard = await readFile(new URL('../ui/dashboard.js', import.meta.url), 'utf8');
  assert.doesNotMatch(desktop, /addEventListener\('load',lockShape\)/);
  assert.match(desktop, /function lockShape\(\)\{\s*if\(!drawn\)return;/);
  assert.match(desktop, /addEventListener\('dashboardfit',\(\)=>\{drawn=true;lockShape\(\)\}\)/);
  // A whole page has no data-canvas, so the dashboard still says when it first draws.
  assert.match(dashboard, /\|\|!fitted\)\{fitted=true;/);
});
