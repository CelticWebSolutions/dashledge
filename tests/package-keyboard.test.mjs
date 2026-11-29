import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

// Just enough DOM for the shared touch keyboard sheet the bridge opens.
class FakeElement extends EventTarget {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.classList = {add() {}};
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  append(...nodes) { for (const node of nodes) if (typeof node !== 'string') { node.parentNode = this; this.children.push(node); } }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  focus() { document.activeElement = this; }
  remove() {}
  showModal() { this.open = true; }
  close() {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
    this.onclose?.();
  }
  closest(selector) {
    for (let node = this; node; node = node.parentNode)
      if (selector.startsWith('.') && node.className.split(' ').includes(selector.slice(1))) return node;
    return null;
  }
  click() { this.onclick?.(); this.dispatchEvent(new Event('click')); }
  get text() { return [this.textContent, ...this.children.map(child => child.text)].filter(Boolean).join(' '); }
}
const find = (node, cls) => [
  ...(node.className.split(' ').includes(cls) ? [node] : []),
  ...node.children.flatMap(child => find(child, cls))];
globalThis.document = {body: new FakeElement('body'), createElement: tag => new FakeElement(tag), activeElement: null};
globalThis.window = new EventTarget();
globalThis.window.__TAURI__ = {core: {invoke: async () => 'done'}};
globalThis.localStorage = {store: {}, getItem(k) { return this.store[k] ?? null; }, setItem(k, v) { this.store[k] = String(v); }};
globalThis.CustomEvent ??= class extends Event { constructor(type, init) { super(type); this.detail = init?.detail; } };
const {registerFrame, handleMessage, cleanSuggestions} = await import('../ui/package-bridge.js');

function frameFor(permissions = ['keyboard']) {
  const posted = [];
  const frame = new EventTarget();
  frame.contentWindow = {postMessage: message => posted.push(message)};
  const unregister = registerFrame(frame, {viewer: 'v', feed: 'pkg-1', kind: 'plugin.places', title: 'Places', permissions});
  frame.dispatchEvent(new Event('load'));
  return {entry: unregister.entry, posted};
}
// Open a keyboard; the reply arrives only once the sheet is submitted or closed.
function open(entry, posted, args, id = 1) {
  tap(entry);
  const replied = handleMessage(entry, {dashledge: 1, type: 'command', id, name: 'keyboard.open', args})
    .then(() => posted.findLast(m => m.type === 'reply' && m.id === id));
  const sheet = document.body.children.at(-1);
  const input = find(sheet, 'sp-search')[0];
  return {replied, sheet, input};
}
// A fresh Edge touch on the frame, as touch.js stamps it; each opens at most one sheet.
const tap = entry => { entry.frame.__lastTouch = Math.max(Date.now(), (entry.frame.__lastTouch ?? 0) + 1); };
const suggest = (entry, args) => handleMessage(entry, {dashledge: 1, type: 'command', id: 99, name: 'keyboard.suggest', args});
const type = (input, value) => { input.value = value; input.dispatchEvent(new Event('input')); };
const key = (target, name) => target.dispatchEvent(Object.assign(new Event('keydown'), {key: name, isComposing: false}));
const inputs = posted => posted.filter(m => m.type === 'keyboard');

test('suggestions are capped, de-duplicated plain text with string IDs', () => {
  const many = Array.from({length: 14}, (_, i) => ({id: i, title: 'Place ' + i}));
  assert.equal(cleanSuggestions(many).items.length, 10);
  const {items, note} = cleanSuggestions({items: [
    {id: 'a', title: 'Buffalo\u0007', detail: 'New York'},
    {id: 'a', title: 'Again'},
    {id: {}, title: 'Object ID'},
    {id: 'b', title: '   '},
    {id: 'c', title: 'x'.repeat(200), detail: 'y'.repeat(300)},
    null, 'text',
  ], note: 'No place called “Bufalo”\u0000'});
  assert.deepEqual(items.map(item => item.id), ['a', 'c']);
  assert.equal(items[0].title, 'Buffalo', 'control characters are removed');
  assert.equal(items[1].title.length, 80);
  assert.equal(items[1].detail.length, 120);
  assert.equal(note, 'No place called “Bufalo”');
  assert.deepEqual(cleanSuggestions('nope'), {items: [], note: ''});
});

test('a plain keyboard still resolves with the text and sends nothing while typing', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {entry, posted} = frameFor();
  const {replied, sheet, input} = open(entry, posted, {title: 'Rename', value: 'Old'});
  assert.equal(input.value, 'Old');
  type(input, 'New name');
  t.mock.timers.tick(500);
  assert.equal(inputs(posted).length, 0);
  assert.equal(find(sheet, 'package-suggestions').length, 0);
  assert.equal((await suggest(entry, {seq: 1, items: [{id: 'x', title: 'X'}]}), posted.at(-1).value), false,
    'rows are refused without a suggestions sheet');
  key(input, 'Enter');
  assert.equal((await replied).value, 'New name');
});

test('typed text reaches the view, its latest rows show and a tap resolves with the row', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {entry, posted} = frameFor();
  const {replied, sheet, input} = open(entry, posted, {title: 'Where?', value: 'Buf', suggest: true});
  assert.deepEqual(inputs(posted).at(-1), {dashledge: 1, type: 'keyboard', event: 'input', seq: 1, text: 'Buf'},
    'the starting text is sent at once');

  await suggest(entry, {seq: 1, items: [{id: 'c:1', title: 'Buffalo', detail: 'New York, US'}, {id: 'c:2', title: 'Bufalo'}], note: ''});
  assert.equal(posted.at(-1).value, true);
  let rows = find(sheet, 'package-suggestion');
  assert.deepEqual(rows.map(row => row.text), ['Buffalo New York, US', 'Bufalo']);

  type(input, 'Bur');
  type(input, 'Burl');
  t.mock.timers.tick(119);
  assert.equal(inputs(posted).length, 1, 'quiet typing is waited for');
  t.mock.timers.tick(1);
  assert.deepEqual(inputs(posted).map(m => [m.seq, m.text]), [[1, 'Buf'], [2, 'Burl']], 'one ask after a pause');

  await suggest(entry, {seq: 1, items: [{id: 'old', title: 'Stale'}]});
  assert.equal(posted.at(-1).value, false, 'an answer to older text is dropped');
  assert.deepEqual(find(sheet, 'package-suggestion').map(row => row.text), ['Buffalo New York, US', 'Bufalo']);
  await suggest(entry, {seq: 2, items: [], note: 'No place called Burl'});
  assert.equal(find(sheet, 'package-suggestion').length, 0);
  assert.equal(find(sheet, 'sp-library-status')[0].textContent, 'No place called Burl');

  await suggest(entry, {seq: 2, items: [{id: 'c:9', title: 'Burlington', detail: 'Vermont, US'}, {id: 7, title: 'Burley'}]});
  rows = find(sheet, 'package-suggestion');
  assert.ok(rows.every(row => row.tagName === 'BUTTON' && row.type === 'button'), 'rows are buttons');
  // The view opens its next sheet as soon as the first resolves.
  const next = replied.then(() => open(entry, posted, {title: 'Name it', value: 'Burlington'}, 2));
  rows[1].click();
  assert.deepEqual((await replied).value, {text: 'Burl', id: '7'});
  assert.equal(sheet.open, false);
  const second = await next;
  assert.equal(second.sheet.open, true, 'the frame’s sheet was freed before the reply');
  second.sheet.close();
  assert.equal((await second.replied).value, null);
  assert.equal(entry.keyboard, null);
});

test('the action key, a physical Enter and the arrows work with suggestions', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {entry, posted} = frameFor();
  let {replied, sheet, input} = open(entry, posted, {suggest: true, actionLabel: 'Search'});
  type(input, 'Springfield');
  find(sheet, 'sp-key-submit')[0].click();
  assert.deepEqual((await replied).value, {text: 'Springfield', id: null}, 'a touch on the action key');
  t.mock.timers.tick(500);
  assert.equal(inputs(posted).length, 1, 'nothing is sent after the sheet resolves');

  ({replied, sheet, input} = open(entry, posted, {suggest: true}, 2));
  await suggest(entry, {seq: 1, items: [{id: 'a', title: 'A'}, {id: 'b', title: 'B'}]});
  const rows = find(sheet, 'package-suggestion');
  key(input, 'ArrowDown');
  assert.equal(document.activeElement, rows[0]);
  const fromRow = (row, name) => {
    const event = Object.assign(new Event('keydown'), {key: name});
    Object.defineProperty(event, 'target', {value: row});
    row.parentNode.dispatchEvent(event);
  };
  fromRow(rows[0], 'ArrowDown');
  assert.equal(document.activeElement, rows[1]);
  fromRow(rows[1], 'ArrowDown');
  assert.equal(document.activeElement, rows[1], 'the last row stays put');
  fromRow(rows[0], 'ArrowUp');
  assert.equal(document.activeElement, input, 'up from the first row returns to the field');
  type(input, 'Spring');
  key(input, 'Enter');
  assert.deepEqual((await replied).value, {text: 'Spring', id: null}, 'Enter from a physical keyboard');
});

test('the keyboard opens once per tap, never over itself or straight after it closes', async () => {
  const {entry, posted} = frameFor();
  const sheets = () => document.body.children.length;
  const ask = id => handleMessage(entry, {dashledge: 1, type: 'command', id, name: 'keyboard.open', args: {title: 'Again'}})
    .then(() => posted.findLast(m => m.type === 'reply' && m.id === id));
  const before = sheets();
  assert.match((await ask(10)).error, /only after a tap/, 'a view can’t open the keyboard by itself');
  assert.equal(sheets(), before);

  const {replied, sheet} = open(entry, posted, {title: 'First'}, 11);
  assert.match((await ask(12)).error, /one at a time/);
  find(sheet, 'sp-search')[0].value = 'done';
  key(find(sheet, 'sp-search')[0], 'Enter');
  assert.equal((await replied).value, 'done');
  // Reopening from the reply, with the same tap, is refused.
  assert.match((await ask(13)).error, /only after a tap/);
  assert.equal(sheets(), before + 1, 'no new sheet appeared');
});

test('suggestions need the keyboard permission', async () => {
  const {entry, posted} = frameFor([]);
  await suggest(entry, {seq: 1, items: [{id: 'a', title: 'A'}]});
  assert.equal(posted.at(-1).error, 'Unknown widget command');
});

test('the SDK asks the view’s suggest() and answers with the sequence it was given', async () => {
  const script = await readFile(new URL('../ui/package-sdk.js', import.meta.url), 'utf8');
  const listeners = new Map(), sent = [];
  let answer = null;
  const host = {postMessage: message => {
    sent.push(message);
    if (message.type === 'command' && message.name === 'keyboard.open')
      answer = value => listeners.get('message')({source: host, data: {dashledge: 1, type: 'reply', id: message.id, value}});
    else if (message.type === 'command')
      queueMicrotask(() => listeners.get('message')({source: host, data: {dashledge: 1, type: 'reply', id: message.id, value: true}}));
  }};
  const win = {parent: host, addEventListener: (name, cb) => listeners.set(name, cb)};
  const doc = {documentElement: {dataset: {}, style: {setProperty() {}}}, addEventListener() {}, querySelector() { return null; }};
  vm.runInNewContext(script, {window: win, document: doc, Event, setTimeout, queueMicrotask, console});
  const D = win.Dashledge;
  const deliver = data => listeners.get('message')({source: host, data: {dashledge: 1, ...data}});
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(D.keyboard.suggestions, true);

  const plain = D.keyboard.open({title: 'Rename', suggest: 'not a function'});
  assert.deepEqual({...sent.at(-1).args}, {title: 'Rename'}, 'a plain keyboard sends no suggest flag');
  answer('Text');
  assert.equal(await plain, 'Text');

  const asked = [];
  const choice = D.keyboard.open({title: 'Where?', suggest: async text => {
    asked.push(text);
    if (text === 'boom') throw new Error('lookup failed');
    return {items: [{id: 3, title: 'Buffalo', detail: 'New York', extra: () => {}}, {title: 'No ID'}], note: 'Two'};
  }});
  assert.deepEqual({...sent.at(-1).args}, {title: 'Where?', suggest: true}, 'the function stays in the frame');
  deliver({type: 'keyboard', event: 'input', seq: 4, text: 'Buf'});
  await settle();
  const reply = sent.findLast(m => m.name === 'keyboard.suggest').args;
  assert.equal(reply.seq, 4);
  assert.deepEqual(reply.items.map(item => ({...item})), [{id: 3, title: 'Buffalo', detail: 'New York'}, {id: '', title: 'No ID', detail: ''}]);
  assert.equal(reply.note, 'Two');
  deliver({type: 'keyboard', event: 'input', seq: 5, text: 'boom'});
  await settle();
  assert.equal(sent.findLast(m => m.name === 'keyboard.suggest').args.items.length, 0, 'a throw shows no rows');

  answer({text: 'Buf', id: '3'});
  assert.deepEqual({...await choice}, {text: 'Buf', id: '3'});
  const count = sent.length;
  deliver({type: 'keyboard', event: 'input', seq: 6, text: 'late'});
  await settle();
  assert.equal(sent.length, count, 'nothing answers once the keyboard has resolved');
  assert.deepEqual(asked, ['Buf', 'boom']);
});
