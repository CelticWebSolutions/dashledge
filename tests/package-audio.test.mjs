import test from 'node:test';
import assert from 'node:assert/strict';

// The bridge's audio commands: who may start, control and hear the long-form player.
const calls = [];
globalThis.window = new EventTarget();
globalThis.window.__TAURI__ = {core: {invoke: async (cmd, args) => { calls.push([cmd, args]); return {session: 's1', duration: 60}; }}};
globalThis.localStorage = {store: {}, getItem(k) { return this.store[k] ?? null; }, setItem(k, v) { this.store[k] = String(v); }};
globalThis.CustomEvent ??= class extends Event { constructor(type, init) { super(type); this.detail = init?.detail; } };
const {handleMessage, deliverAudio, audioRefusal, registerFrame} = await import('../ui/package-bridge.js');
// A visible document: a frame is on screen unless it sits in a [hidden] page.
globalThis.document = {hidden: false};
const queue = await import('../ui/audio-queue.js');

function entryFor({permissions = ['audio'], kind = 'plugin.dashledge.books'} = {}) {
  const posted = [];
  const frame = new EventTarget();
  frame.contentWindow = {postMessage: message => posted.push(message)};
  return {entry: {frame, viewer: 'v1', feed: 'pkg-1', kind, commands: [], touchCommands: [], permissions, ready: true}, posted};
}
const ask = (entry, name, args, id = 1) => handleMessage(entry, {type: 'command', id, name, args});
const reply = posted => posted.filter(m => m.type === 'reply').at(-1);
const book = {tracks: [{path: 'api/items/1/file/2', duration: 3600}], position: 12, rate: 1.5, key: 'play_1', meta: {title: 'Dracula'}};

test('starting a book needs the view on screen and a tap in it', async () => {
  const {entry, posted} = entryFor();
  calls.length = 0;
  entry.frame.__lastTouch = Date.now() - 5000;
  await ask(entry, 'audio.play', book);
  assert.match(reply(posted).error, /after a tap/);
  entry.frame.__lastTouch = Date.now();
  entry.frame.closest = selector => (selector === '[hidden]' ? {} : null); // on a hidden page
  await ask(entry, 'audio.play', book, 2);
  assert.match(reply(posted).error, /on screen/);
  assert.equal(calls.length, 0, 'nothing reached Rust');
  delete entry.frame.closest;
  await ask(entry, 'audio.play', book, 3);
  assert.deepEqual(reply(posted).value, {session: 's1', duration: 60});
  assert.equal(calls[0][0], 'package_audio_open');
  assert.deepEqual(calls[0][1], {id: 'pkg-1', viewer: 'v1', tracks: book.tracks, position: 12, rate: 1.5, key: 'play_1', meta: {title: 'Dracula'}});
});

test('a package without the audio permission can’t reach the player', async () => {
  const {entry, posted} = entryFor({permissions: ['media']});
  calls.length = 0;
  entry.frame.__lastTouch = Date.now();
  for (const name of ['audio.play', 'audio.control', 'audio.state']) await ask(entry, name, {op: 'pause'});
  assert.ok(!calls.some(([cmd]) => cmd.startsWith('package_audio')), 'refused before Rust');
  assert.ok(posted.filter(m => m.type === 'reply').every(m => m.error), 'each refused');
});

test('pausing and stopping always work; resuming needs a tap; the rest need the screen', async () => {
  const {entry, posted} = entryFor();
  entry.frame.__lastTouch = Date.now() - 5000;
  entry.frame.closest = selector => (selector === '[hidden]' ? {} : null); // on a hidden page, untouched
  assert.equal(audioRefusal(entry, 'pause'), null);
  assert.equal(audioRefusal(entry, 'stop'), null);
  for (const op of ['play', 'seek', 'skip', 'rate', 'sleep']) assert.match(audioRefusal(entry, op), /on screen/, op);
  assert.match(audioRefusal(entry, 'eject'), /Unknown/);
  delete entry.frame.closest;
  assert.equal(audioRefusal(entry, 'seek'), null, 'on screen');
  assert.match(audioRefusal(entry, 'play'), /after a tap/);
  calls.length = 0;
  await ask(entry, 'audio.control', {op: 'skip', value: '30; rm -rf'});
  assert.deepEqual(calls.at(-1), ['package_audio_control', {id: 'pkg-1', viewer: 'v1', op: 'skip', value: null}], 'only numbers pass');
  await ask(entry, 'audio.control', {op: 'eject'}, 2);
  assert.match(reply(posted).error, /Unknown/);
});

test('what plays reaches only its own package’s ready views', () => {
  const mine = entryFor(), other = entryFor({kind: 'plugin.someone.else'}), unpermitted = entryFor({permissions: []});
  const notReady = entryFor();
  notReady.entry.ready = false;
  // deliverAudio walks the bridge's registered frames, so register these.
  {
    const all = [mine, other, unpermitted, notReady];
    const handles = all.map(({entry}) => registerFrame(entry.frame, {viewer: entry.viewer, feed: entry.feed, kind: entry.kind, permissions: entry.permissions}));
    handles.forEach((h, i) => { h.entry.ready = all[i].entry.ready; h.entry.frame.contentWindow = all[i].entry.frame.contentWindow; });
    deliverAudio({kind: 'plugin.dashledge.books', state: {status: 'playing', position: 5}});
    deliverAudio({kind: 42});
    assert.deepEqual(mine.posted, [{dashledge: 1, type: 'audio', state: {status: 'playing', position: 5}}], 'its own view hears it');
    assert.equal(other.posted.length, 0, 'another package hears nothing');
    assert.equal(unpermitted.posted.length, 0);
    assert.equal(notReady.posted.length, 0);
    handles.forEach(h => h());
  }
});

test('the player’s book arithmetic: tracks, skips, rates and chapters', () => {
  const tracks = [{start: 0, duration: 600}, {start: 600, duration: 900}, {start: 1500, duration: 300}];
  assert.deepEqual(queue.locate(tracks, 650), {index: 1, offset: 50});
  assert.deepEqual(queue.locate(tracks, 9999), {index: 2, offset: 300});
  assert.equal(queue.locate([], 1), null);
  assert.equal(queue.total(tracks), 1800);
  assert.equal(queue.clampPosition(tracks, -30), 0);
  assert.equal(queue.clampPosition(tracks, 5000), 1800);
  assert.equal(queue.cleanRate(9), 3);
  assert.equal(queue.cleanRate(NaN), 1);
  const chapters = [{start: 0, end: 100}, {start: 100, end: 400}, {start: 400, end: 1800}];
  assert.equal(queue.chapterStep(chapters, 150, 1), 400, 'next');
  assert.equal(queue.chapterStep(chapters, 150, -1), 100, 'well into a chapter, previous goes to its start');
  assert.equal(queue.chapterStep(chapters, 101, -1), 0, 'at its start, to the one before');
  assert.equal(queue.chapterStep(chapters, 500, 1), null, 'no next after the last');
  assert.equal(queue.chapterStep([], 5, 1), null);
});
