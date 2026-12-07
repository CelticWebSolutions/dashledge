import test from 'node:test';
import assert from 'node:assert/strict';

// The `webview` capability's dashboard side (`ui/web-views.js`) and its bridge gates
// (`ui/package-bridge.js`), on a fake Edge window: the dashboard sits in a frame of a page
// whose body is `edge-output`, as `edge.html` holds it.
const calls = [];
let shownIDs = null;
let fieldAnswer = null;
const realSetInterval = setInterval;
globalThis.setInterval = (fn, ms) => realSetInterval(fn, ms).unref();
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = id => clearTimeout(id);
globalThis.MutationObserver = class { observe() {} };
globalThis.innerWidth = 2560;
globalThis.innerHeight = 720;
let dialogOpen = false;
globalThis.document = {hidden: false, body: {}, activeElement: null, addEventListener() {},
  querySelector: selector => selector === 'dialog[open]' && dialogOpen ? {} : null};
globalThis.window = new EventTarget();
window.addEventListener = EventTarget.prototype.addEventListener.bind(window);
globalThis.addEventListener = () => {};
window.parent = {document: {body: {classList: {contains: name => name === 'edge-output'}}, querySelector: () => null}};
window.frameElement = null;
window.__TAURI__ = {core: {invoke: async (cmd, args) => {
  calls.push([cmd, args]);
  if (cmd === 'web_views_sync') return shownIDs ?? args.views.map(v => v.feed + ':' + v.viewer);
  if (cmd === 'web_view_input') return args.input.kind === 'field' ? fieldAnswer : null;
  return 'done';
}}};
globalThis.localStorage = {store: {}, getItem(k) { return this.store[k] ?? null; }, setItem(k, v) { this.store[k] = String(v); }};
globalThis.CustomEvent ??= class extends Event { constructor(type, init) { super(type); this.detail = init?.detail; } };

const webViews = await import('../ui/web-views.js');
const {handleMessage, packageState, setSettings} = await import('../ui/package-bridge.js');
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

function entryFor(name, {permissions = ['settings', 'ui', 'webview'], address = 'https://grafana.lan/d/abc?token=secret'} = {}) {
  const posted = [];
  const frame = new EventTarget();
  frame.contentWindow = {postMessage: message => posted.push(message)};
  frame.isConnected = true;
  frame.closest = () => null;
  frame.offsetWidth = 640; frame.offsetHeight = 360;
  frame.getBoundingClientRect = () => ({left: 100, top: 50, right: 740, bottom: 410, width: 640, height: 360});
  const schema = [{id: 'address', type: 'text', label: 'Address', default: ''}, {id: 'zoom', type: 'number', label: 'Zoom', default: 100, min: 50, max: 200}];
  const entry = {frame, viewer: 'v-' + name, feed: 'f-' + name, commands: [], permissions, schema, ready: true,
    settings: {address, zoom: 100}, saveSettings() {}, webviewAddress: 'address', webviewReload: 0};
  const send = (id, command, args = {}) => handleMessage(entry, {type: 'command', id, name: command, args});
  return {entry, posted, send, last: () => posted.at(-1)};
}

test('insets, zoom and hosts are cleaned before they reach Rust', () => {
  assert.deepEqual(webViews.cleanInsets({top: 44.6, right: -3, bottom: 'x', left: 1e9}), {top: 45, right: 0, bottom: 0, left: 4096});
  assert.deepEqual(webViews.cleanInsets(null), {top: 0, right: 0, bottom: 0, left: 0});
  assert.equal(webViews.cleanZoom(10), 3);
  assert.equal(webViews.cleanZoom(0.1), 0.25);
  assert.equal(webViews.cleanZoom('nope'), 1);
  assert.equal(webViews.cleanZoom(-1), 1);
  assert.equal(webViews.pageHost('grafana.lan:3000/d/x'), 'grafana.lan:3000');
  assert.equal(webViews.pageHost('https://user:pw@example.com/'), 'example.com');
  assert.equal(webViews.pageHost('javascript:alert(1)'), '');
  assert.equal(webViews.pageHost('file:///etc/passwd'), '');
  assert.equal(webViews.pageHost('  '), '');
});

test('a page fills its frame less the insets, scaled into the Edge window', () => {
  const rect = {left: 100, top: 50, right: 740, bottom: 410, width: 640, height: 360};
  const placed = webViews.placement(rect, {width: 640, height: 360}, {top: 0, right: 0, bottom: 60, left: 0});
  assert.deepEqual([placed.x, placed.y, placed.w, placed.h], [100, 50, 640, 300]);
  // A frame drawn at half its CSS size takes half-size insets, and the map moves it.
  const half = webViews.placement({left: 0, top: 0, right: 320, bottom: 180, width: 320, height: 180}, {width: 640, height: 360},
    {top: 20, right: 0, bottom: 0, left: 40}, (x, y) => [x * 2, y * 2 + 10]);
  assert.deepEqual([half.x, half.y, half.w, half.h], [40, 30, 600, 340]);
  // Insets that leave no room show nothing.
  assert.equal(webViews.placement(rect, {width: 640, height: 360}, {top: 200, right: 0, bottom: 200, left: 0}), null);
});

test('only a package that declares webview, with an address setting, can use it', async () => {
  const bare = entryFor('bare', {permissions: ['settings']});
  await bare.send(1, 'webview.show');
  assert.equal(bare.last().error, 'Unknown widget command');
  const noAddress = entryFor('noaddr');
  noAddress.entry.webviewAddress = '';
  await noAddress.send(2, 'webview.show');
  assert.equal(noAddress.last().error, 'Unknown widget command');
  assert.equal(calls.filter(([cmd]) => cmd === 'web_views_sync').length, 0);
});

test('the view never sees or sets the address; it gets the host', async () => {
  const {entry, send, last} = entryFor('address');
  const state = packageState(entry);
  assert.deepEqual(state.settings, {zoom: 100});
  assert.doesNotMatch(JSON.stringify(state), /secret|grafana/);
  entry.frame.__lastTouch = Date.now();
  assert.throws(() => setSettings(entry, {address: 'https://evil.example/'}), /address is set in the placement/);
  assert.equal(entry.settings.address, 'https://grafana.lan/d/abc?token=secret');
  assert.deepEqual(setSettings(entry, {zoom: 150}), {zoom: 150});

  await send(3, 'webview.show', {insets: {bottom: 60}, zoom: 1.5});
  const sync = calls.findLast(([cmd]) => cmd === 'web_views_sync')[1].views.find(v => v.viewer === 'v-address');
  assert.deepEqual(sync, {feed: 'f-address', viewer: 'v-address', address: 'https://grafana.lan/d/abc?token=secret', x: 100, y: 50, w: 640, h: 300, zoom: 1.5});
  assert.deepEqual(last().value, {shown: true, reason: '', direct: false, host: 'grafana.lan'});
  await send(4, 'webview.hide');
  assert.equal(last().value, true);
});

test('a page hides while a sheet is open, and when Rust does not show it', async () => {
  const {send, last} = entryFor('sheet');
  dialogOpen = true;
  try {
    await send(1, 'webview.show');
    assert.deepEqual(last().value, {shown: false, reason: 'hidden', direct: false, host: 'grafana.lan'});
  } finally { dialogOpen = false; }
  shownIDs = [];
  try {
    await send(2, 'webview.show', {zoom: 1.1});
    assert.equal(last().value.shown, false);
  } finally { shownIDs = null; }
  await send(3, 'webview.hide');
});

test('controls in the page need the page showing, the screen and a tap; reload is rate limited', async () => {
  const {entry, send, last} = entryFor('controls');
  await send(1, 'webview.back');
  assert.equal(last().error, 'Error: The web page isn’t showing');

  await send(2, 'webview.show');
  assert.equal(last().value.shown, true);
  const inputs = () => calls.filter(([cmd, args]) => cmd === 'web_view_input' && args.viewer === 'v-controls').length;

  // Back, forward, home and Escape act in the page: a tap first.
  for (const [id, name] of [[3, 'webview.back'], [4, 'webview.forward'], [5, 'webview.home'], [6, 'webview.escape'], [7, 'webview.keyboard']]) {
    await send(id, name);
    assert.match(last().error, /tap|touch/i, name);
  }
  assert.equal(inputs(), 0);
  entry.frame.__lastTouch = Date.now();
  await send(8, 'webview.escape');
  assert.equal(last().value, true);
  assert.deepEqual(calls.at(-1)[1].input, {kind: 'key', key: 'Escape'});

  // Reload changes only the tile, but not in a loop.
  await send(9, 'webview.reload');
  assert.equal(last().value, true);
  for (let id = 10; id < 20; id++) await send(id, 'webview.reload');
  assert.equal(last().error, 'Error: Wait a moment before reloading again');
  assert.equal(calls.filter(([cmd, args]) => cmd === 'web_view_input' && args.input.kind === 'reload' && args.viewer === 'v-controls').length, 1);

  // A hidden page refuses everything that acts, even right after a tap.
  entry.frame.closest = selector => selector === '[hidden]' ? {} : null;
  entry.webviewReload = 0;
  entry.frame.__lastTouch = Date.now();
  await settle();
  await send(30, 'webview.back');
  assert.ok(last().error);
  await send(31, 'webview.reload');
  assert.ok(last().error);
  entry.frame.closest = () => null;
  await send(32, 'webview.hide');
});

test('the keyboard opens only for a field whose origin it can name', async () => {
  const {entry} = entryFor('keys');
  assert.equal(webViews.isShown(entry), false);
  const {pageKeyboard} = await import('../ui/package-bridge.js');
  assert.equal(await pageKeyboard(entry, null), false);
  assert.equal(await pageKeyboard(entry, {kind: 'text', origin: 'not a url'}), false);
  assert.equal(await pageKeyboard(entry, {kind: 'text'}), false);
});

test('a native tap opens the keyboard once the field it focused is new, however often it reports', async () => {
  const {entry, send} = entryFor('native');
  await send(1, 'webview.show');
  const opened = [];
  webViews.onField((e, field) => opened.push([e.viewer, field.label]));
  const wait = () => new Promise(resolve => setTimeout(resolve, 340));
  assert.equal(webViews.tappedNatively(5, 5), false, 'a touch outside the page is not its tap');
  // Windows reports one tap several times; the page has focused the field before the first
  // report is answered. The keyboard opens once.
  fieldAnswer = {kind: 'search', label: 'Search', value: '', origin: 'https://grafana.lan'};
  for (let i = 0; i < 3; i++) assert.equal(webViews.tappedNatively(300, 100), true);
  await wait();
  assert.deepEqual(opened, [['v-native', 'Search']]);
  // A scroll while the same field stays focused doesn't reopen it.
  webViews.tappedNatively(300, 200);
  await wait();
  assert.equal(opened.length, 1);
  // A tap elsewhere blurs it; tapping the field again opens the keyboard again.
  fieldAnswer = null;
  webViews.tappedNatively(300, 200);
  await wait();
  fieldAnswer = {kind: 'search', label: 'Search', value: 'cpu', origin: 'https://grafana.lan'};
  webViews.tappedNatively(300, 100);
  await wait();
  assert.equal(opened.length, 2);
  assert.ok(entry.frame.__lastTouch > 0);
  fieldAnswer = null;
  await send(2, 'webview.hide');
});
