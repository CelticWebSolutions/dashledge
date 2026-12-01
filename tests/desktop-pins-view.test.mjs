import test from 'node:test';
import assert from 'node:assert/strict';
import {desktops, pinName, whereText, subtitle, columns, thumbBoxes, badgeText, startSize, pinChoices, pagePinned, pinEdit} from '../ui/desktop-pins-view.js';

const monitors = [
  {id: 'STUDIO', name: 'Studio Display', x: 0, y: 0, width: 2560, height: 1440, main: true},
  {id: 'EDGE', name: 'XENEON EDGE', x: 0, y: 1440, width: 2560, height: 720},
  {id: 'LG', name: 'LG UltraFine', x: 2560, y: 0, width: 1920, height: 1080},
];
const spaces = {active: 'S2', spaces: [
  {key: 'desktop1:STUDIO', display: 'STUDIO', index: 1}, {key: 'S2', display: 'STUDIO', index: 2}, {key: 'S3', display: 'STUDIO', index: 3},
  {key: 'E1', display: 'EDGE', index: 1}]};
const config = {pages: [
  {id: 'sys', name: 'System', preset: 'Four', slots: [{id: 'cpu1', kind: 'cpu'}, {id: 'g', kind: 'gpu'}, {id: 'e', kind: 'empty'}, {id: 'm', kind: 'memory'}]},
  {id: 'day', name: 'Everyday', preset: 'One', slots: [{id: 'c', kind: 'clock'}]}]};
const titleOf = k => ({cpu: 'CPU', gpu: 'GPU', memory: 'Memory', clock: 'Local time'})[k] || k;
const cpu = {id: 'a1', page: 'sys', slot: 'cpu1', spaces: {only: ['desktop1:STUDIO', 'S2']}, layer: 'behind', size: [320, 360],
  frames: {S2: {x: 1280, y: 720, w: 640, h: 360, display: 'STUDIO'}}};
const day = {id: 'a2', page: 'day', slot: null, spaces: 'every', layer: 'above', size: [960, 270], frames: {every: {x: 0, y: 0, w: 960, h: 270, display: 'STUDIO'}}};

test('Desktops leave out the Edge and say which one is in front', () => {
  const list = desktops(spaces, monitors, 'EDGE');
  assert.deepEqual(list.map(d => [d.label, d.current, d.displayName]), [
    ['Desktop 1', false, 'Studio Display'], ['Desktop 2', true, 'Studio Display'], ['Desktop 3', false, 'Studio Display']]);
  assert.deepEqual(desktops(null, monitors), []);
});

test('Desktops name their display only when there are several', () => {
  const two = {active: 'L1', spaces: [...spaces.spaces, {key: 'L1', display: 'LG', index: 1}]};
  const list = desktops(two, monitors, 'EDGE');
  assert.equal(list.at(-1).long, 'Desktop 1 on LG UltraFine');
  assert.equal(whereText({spaces: {only: ['S2', 'S3']}}, list), 'Desktops 2, 3 on Studio Display');
  assert.equal(whereText({spaces: {only: ['S2', 'L1']}}, list), 'Desktop 2 on Studio Display, Desktop 1 on LG UltraFine');
});

test('rows name the widget, its page and where it shows', () => {
  const list = desktops(spaces, monitors, 'EDGE');
  assert.equal(subtitle(cpu, config, titleOf, list), 'System page · Desktops 1, 2');
  assert.equal(pinName(cpu, config, titleOf).title, 'CPU');
  assert.equal(subtitle(day, config, titleOf, list), 'Whole page · Every Space');
  assert.equal(subtitle({...cpu, slot: 'e'}, config, titleOf, list), 'Removed from your layout');
  assert.equal(subtitle({...cpu, orphaned: true}, config, titleOf, list), 'Removed from your layout');
  assert.equal(whereText({spaces: {only: ['deleted']}}, list), 'No Space yet');
});

test('columns: each Desktop, Every Space, then pins left without a Space', () => {
  const list = desktops(spaces, monitors, 'EDGE');
  const lost = {...cpu, id: 'a3', spaces: {only: ['deleted']}};
  const cols = columns([cpu, day, lost], list);
  assert.deepEqual(cols.map(c => [c.label, c.pins.map(p => p.id)]), [
    ['Desktop 1', ['a1']], ['Desktop 2', ['a1']], ['Desktop 3', []], ['Every Space', ['a2']], ['No Space', ['a3']]]);
  assert.equal(cols[1].sub, 'This Space');
});

test('thumbnails place each pin where it sits on its display', () => {
  const [box] = thumbBoxes([cpu], 'S2', monitors[0]);
  assert.deepEqual(box, {id: 'a1', page: false, x: .5, y: .5, w: .25, h: .25});
  assert.deepEqual(thumbBoxes([cpu], 'desktop1:STUDIO', monitors[0]), [], 'no frame yet on Desktop 1');
  assert.deepEqual(thumbBoxes([cpu], 'S2', monitors[2]), [], 'on another display');
  assert.equal(thumbBoxes([day], 'S3', monitors[0])[0].page, true);
});

test('the badge counts pins and the Spaces they use', () => {
  const list = desktops(spaces, monitors, 'EDGE');
  assert.equal(badgeText([], list), 'Nothing pinned');
  assert.equal(badgeText([cpu], list), '1 pinned · 2 Spaces');
  assert.equal(badgeText([cpu, day], list), '2 pinned · Every Space');
});

test('a new pin starts at a share of its size on the Edge, never under 120 points', () => {
  assert.deepEqual(startSize(config, {page: 'sys', slot: 'cpu1'}, 1 / 2), [240, 270]);
  assert.deepEqual(startSize(config, {page: 'day', slot: ''}, 1 / 2), [960, 270]);
  assert.deepEqual(startSize(config, {page: 'sys', slot: 'cpu1'}, 0.1), [120, 135]);
});

test('choices list each widget and each page', () => {
  const c = pinChoices(config, titleOf);
  assert.deepEqual(c.widgets.map(w => w.label), ['CPU · System page', 'GPU · System page', 'Memory · System page', 'Local time · Everyday page']);
  assert.deepEqual(c.pages.map(p => p.label), ['System', 'Everyday']);
});

test('Pages & layouts says where a page or its widgets are pinned', () => {
  const list = desktops(spaces, monitors, 'EDGE');
  assert.equal(pagePinned(config.pages[1], [day], list), 'On the desktop · Every Space');
  assert.equal(pagePinned(config.pages[0], [cpu], list), '1 widget on the desktop');
  assert.equal(pagePinned(config.pages[0], [cpu, {...cpu, id: 'x', slot: 'g'}], list), '2 widgets on the desktop');
  assert.equal(pagePinned(config.pages[0], [{...cpu, orphaned: true}], list), '');
});

test('edits match what desktop_pin_save reads', () => {
  assert.deepEqual(pinEdit({page: 'sys', slot: 'cpu1', every: false, keys: ['S2'], above: false, size: [320, 360]}),
    {id: null, page: 'sys', slot: 'cpu1', spaces: {only: ['S2']}, layer: 'behind', size: [320, 360]});
  assert.deepEqual(pinEdit({id: 'a2', page: 'day', every: true, keys: [], above: true, size: [960, 270]}).spaces, 'every');
});

test('a Desktop’s picker groups widgets by page and says what’s already there', async () => {
  const {addChoices} = await import('../ui/desktop-pins-view.js');
  const groups = addChoices(config, [cpu, day], 'S2', titleOf);
  assert.deepEqual(groups.map(g => g.title), ['System page', 'Everyday page', 'Whole pages']);
  const find = (label, list = groups) => list.flatMap(g => g.items).find(i => i.label === label);
  assert.equal(find('CPU').state, 'added');
  assert.equal(find('GPU').state, 'new');
  assert.equal(find('Everyday').state, 'everywhere');
  assert.equal(find('CPU', addChoices(config, [cpu], 'S3', titleOf)).state, 'elsewhere');
  assert.equal(find('Everyday', addChoices(config, [day], 'every', titleOf)).state, 'added');
  assert.ok(!groups[0].items.some(i => i.slot === 'e'), 'empty sections are left out');
});

test('adding to a Desktop extends the widget’s pin instead of copying it', async () => {
  const {addChoices, addToSpace} = await import('../ui/desktop-pins-view.js');
  const find = (groups, label) => groups.flatMap(g => g.items).find(i => i.label === label);
  const elsewhere = find(addChoices(config, [cpu], 'S3', titleOf), 'CPU');
  assert.deepEqual(addToSpace(elsewhere, 'S3', [1, 1]),
    {id: 'a1', page: 'sys', slot: 'cpu1', spaces: {only: ['desktop1:STUDIO', 'S2', 'S3']}, layer: 'behind', size: [320, 360]});
  const fresh = find(addChoices(config, [], 'S3', titleOf), 'GPU');
  assert.deepEqual(addToSpace(fresh, 'S3', [240, 270]), {id: null, page: 'sys', slot: 'g', spaces: {only: ['S3']}, layer: 'behind', size: [240, 270]});
  assert.equal(addToSpace(fresh, 'every', [240, 270]).spaces, 'every');
  assert.equal(addToSpace(elsewhere, 'every', [1, 1]).spaces, 'every');
});

test('removing takes a pin off one Desktop, or unpins it from its last one', async () => {
  const {removeFromSpace} = await import('../ui/desktop-pins-view.js');
  assert.deepEqual(removeFromSpace(cpu, 'S2'), {remove: 'a1', space: 'S2'});
  assert.deepEqual(removeFromSpace({...cpu, spaces: {only: ['S2']}}, 'S2'), {remove: 'a1'});
  assert.deepEqual(removeFromSpace(day, 'every'), {remove: 'a2'});
});
