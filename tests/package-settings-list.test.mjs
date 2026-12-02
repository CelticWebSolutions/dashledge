import test from 'node:test';
import assert from 'node:assert/strict';

// Just enough DOM for the settings form's list editor.
class FakeElement extends EventTarget {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  append(...nodes) { for (const node of nodes) if (typeof node !== 'string') { node.parentNode = this; this.children.push(node); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  contains() { return false; }
  get isConnected() { return true; }
  get text() { return [this.textContent, ...this.children.map(child => child.text)].filter(Boolean).join(' '); }
}
globalThis.document = {createElement: tag => new FakeElement(tag), activeElement: null};
globalThis.window = new EventTarget();
globalThis.localStorage = {store: {}, getItem(k) { return this.store[k] ?? null; }, setItem(k, v) { this.store[k] = String(v); }};
globalThis.CustomEvent ??= class extends Event { constructor(type, init) { super(type); this.detail = init?.detail; } };
const {settingsForm, optionMatches, chosenFirst, moveChoice, groupedRows, SEARCH_AFTER} = await import('../ui/package-settings.js');

const find = (node, cls) => [
  ...(node.className.split(' ').includes(cls) ? [node] : []),
  ...node.children.flatMap(child => find(child, cls))];
const rows = form => find(find(form, 'package-settings-list')[0], 'package-settings-row');
const labelOf = row => row.children[1].children[0].textContent;
const services = ['GitHub', 'Cloudflare', 'Vercel', 'Slack', 'Discord', 'OpenAI', 'Claude', 'Twilio', 'Zoom', 'npm']
  .map(label => ({value: label.toLowerCase(), label}));

test('search matches every word in the label, detail or value', () => {
  assert.ok(optionMatches({value: 'gcp', label: 'Google Cloud', detail: 'incidents feed'}, 'cloud google'));
  assert.ok(optionMatches({value: 'gcp', label: 'Google Cloud'}, '  GCP '));
  assert.ok(optionMatches({value: 'x', label: 'X'}, ''), 'an empty search shows everything');
  assert.ok(!optionMatches({value: 'gcp', label: 'Google Cloud'}, 'cloud aws'));
});

test('an ordered list shows the chosen ones first, in order, and moves them', () => {
  assert.deepEqual(chosenFirst(services.slice(0, 4), ['slack', 'github']).map(o => o.value), ['slack', 'github', 'cloudflare', 'vercel']);
  assert.deepEqual(moveChoice(['a', 'b', 'c'], 'c', -1), ['a', 'c', 'b']);
  assert.deepEqual(moveChoice(['a', 'b', 'c'], 'a', -1), ['a', 'b', 'c'], 'the first stays put');
  assert.deepEqual(moveChoice(['a', 'b', 'c'], 'c', 1), ['a', 'b', 'c'], 'the last stays put');
  assert.deepEqual(moveChoice(['a', 'b'], 'missing', 1), ['a', 'b']);
});

test('a long list gets a search field that filters rows without changing the value', () => {
  assert.ok(services.length > SEARCH_AFTER);
  const draft = {svc: ['github']}, changes = [];
  const form = settingsForm({schema: [{id: 'svc', label: 'Services', type: 'multi', options: services, default: ['github']}],
    draft, onChange: next => changes.push([...next.svc])});
  const search = find(form, 'package-settings-search')[0];
  assert.equal(search.hidden, false);
  assert.equal(rows(form).length, services.length);
  search.value = 'cl';
  search.oninput();
  assert.deepEqual(rows(form).map(labelOf), ['Cloudflare', 'Claude']);
  search.value = 'nothing like it';
  search.oninput();
  assert.equal(rows(form).length, 0);
  assert.match(form.text, /Nothing matches “nothing like it”/);
  assert.deepEqual(draft.svc, ['github'], 'searching never changes the value');
  assert.equal(changes.length, 0);
});

test('a short list has no search field', () => {
  const form = settingsForm({schema: [{id: 'svc', label: 'Services', type: 'multi', options: services.slice(0, 3), default: ['*']}],
    draft: {svc: ['*']}});
  assert.equal(find(form, 'package-settings-search')[0].hidden, true);
});

test('an ordered list puts chosen rows first with arrows that rearrange them', () => {
  const draft = {svc: ['vercel', 'github']}, changes = [];
  const schema = [{id: 'svc', label: 'Services', type: 'multi', ordered: true, options: services, default: ['github']}];
  const form = settingsForm({schema, draft, onChange: next => changes.push([...next.svc])});
  assert.deepEqual(rows(form).slice(0, 3).map(labelOf), ['Vercel', 'GitHub', 'Cloudflare']);
  const moves = find(form, 'package-settings-move');
  assert.equal(moves.length, 4, 'two arrows for each of the two chosen rows only');
  assert.equal(moves[0].getAttribute('aria-label'), 'Move up: Vercel');
  assert.equal(moves[0].disabled, true, 'the first can’t move up');
  moves[1].onclick();
  assert.deepEqual(draft.svc, ['github', 'vercel']);
  assert.deepEqual(changes.at(-1), ['github', 'vercel']);
  assert.deepEqual(rows(form).slice(0, 2).map(labelOf), ['GitHub', 'Vercel']);
  // Ticking another adds it at the end of the order.
  const zoom = rows(form).find(row => labelOf(row) === 'Zoom').children[0];
  zoom.checked = true;
  zoom.onchange();
  assert.deepEqual(draft.svc, ['github', 'vercel', 'zoom']);
  assert.equal(labelOf(rows(form)[2]), 'Zoom');
});

test('an unordered list keeps its offered order and has no arrows', () => {
  const draft = {svc: ['vercel', 'github']};
  const form = settingsForm({schema: [{id: 'svc', label: 'Services', type: 'multi', options: services, default: ['github']}], draft});
  assert.deepEqual(rows(form).slice(0, 2).map(labelOf), ['GitHub', 'Cloudflare']);
  assert.equal(find(form, 'package-settings-move').length, 0);
});

test('options with groups are listed under a heading per group, chosen first when ordered', () => {
  const options = [
    {value: 'light.lamp', label: 'Lamp', group: 'Living room'},
    {value: 'lock.front', label: 'Front door'},
    {value: 'light.bed', label: 'Bed light', group: 'Bedroom'},
    {value: 'light.tv', label: 'TV backlight', group: 'Living room'},
  ];
  const shape = rows => rows.map(row => row.heading ? '# ' + row.heading : row.option.value);
  assert.deepEqual(shape(groupedRows(options)),
    ['# Living room', 'light.lamp', 'light.tv', '# Bedroom', 'light.bed', '# Other', 'lock.front']);
  assert.deepEqual(shape(groupedRows(chosenFirst(options, ['light.bed', 'lock.front']), ['light.bed', 'lock.front'], true)),
    ['# Chosen', 'light.bed', 'lock.front', '# Living room', 'light.lamp', 'light.tv']);
  // Without groups the list is unchanged, with no headings.
  assert.deepEqual(shape(groupedRows(services.slice(0, 2))), ['github', 'cloudflare']);
  // Search looks at the group too.
  assert.ok(optionMatches(options[0], 'living lamp'));
  assert.ok(!optionMatches(options[1], 'living'));
});

test('the editor draws group headings and searches a long grouped list', () => {
  const rooms = ['Kitchen', 'Bedroom', 'Office'];
  const offered = Array.from({length: 30}, (_, i) => ({value: 'light.l' + i, label: 'Light ' + i, group: rooms[i % 3]}));
  localStorage.setItem('edge.packageChoices', JSON.stringify({'plugin.x|c1': {entities: {at: 1, options: offered}}}));
  const schema = [{id: 'entities', label: 'Entities', type: 'multi', dynamic: true, ordered: true, default: []}];
  const draft = {entities: ['light.l4']};
  const form = settingsForm({schema, draft, choices: {kind: 'plugin.x', source: 'c1'}});
  const headings = find(form, 'package-settings-heading').map(h => h.textContent);
  assert.deepEqual(headings, ['Chosen', 'Kitchen', 'Bedroom', 'Office']);
  assert.equal(rows(form).length, 30);
  const search = find(form, 'package-settings-search')[0];
  search.value = 'office';
  search.oninput();
  assert.deepEqual(find(form, 'package-settings-heading').map(h => h.textContent), ['Office']);
  assert.equal(rows(form).length, 10);
});
