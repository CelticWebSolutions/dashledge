import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

// widgets/example/samples/mse-player.js against a SourceBuffer that behaves like WebKit
// with a camera's long keyframe interval: remove() evicts nothing, because the group of
// pictures being played can't go. Each appended segment adds one second of video.
const source = await readFile(new URL('../widgets/example/samples/mse-player.js', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness() {
  const log = {appends: 0, removes: 0, opened: 0, closed: 0};
  let streams = [];
  class Buffer extends EventTarget {
    updating = false;
    end = 0;
    get buffered() { return this.end ? {length: 1, start: () => 0, end: () => this.end} : {length: 0}; }
    finish() { this.updating = true; setImmediate(() => { this.updating = false; this.dispatchEvent(new Event('updateend')); }); }
    appendBuffer() { log.appends++; this.end += 1; this.finish(); }
    // Past 100 removes the old remove loop is proven: stop answering so the test ends.
    remove() { if (++log.removes < 100) this.finish(); }
  }
  class Source extends EventTarget {
    static isTypeSupported() { return true; }
    addSourceBuffer() { return new Buffer(); }
  }
  const video = {
    paused: false, currentTime: 0, srcObject: null,
    play: async () => {},
  };
  // Attaching the source opens it, as a browser does once the video takes it.
  let attached = null;
  Object.defineProperty(video, 'srcObject', {
    get: () => attached,
    set: value => { attached = value; if (value) setImmediate(() => value.dispatchEvent(new Event('sourceopen'))); },
  });
  const context = {
    setTimeout, clearTimeout, setInterval, clearInterval, Date, JSON, String, Math, Event,
    document: {hidden: false, addEventListener() {}, removeEventListener() {}},
    Dashledge: {stream: {open: async () => {
      log.opened++;
      const stream = {send() {}, close() { log.closed++; }};
      streams.push(stream);
      setImmediate(() => { stream.onopen?.(); stream.onmessage?.({data: JSON.stringify({type: 'mse', value: 'video/mp4; codecs="avc1.640029"'})}); });
      return stream;
    }}},
  };
  context.window = context;
  context.ManagedMediaSource = Source;
  vm.runInNewContext(source, context);
  const player = context.playLive(video, 'live', {camera: 'front_door'}, {onState: state => log.state = state});
  const send = async count => {
    for (let i = 0; i < count; i++) {
      streams.at(-1).onmessage({data: new ArrayBuffer(8)});
      // Let the append finish, and any remove it triggers, before the next segment.
      for (let j = 0; j < 4; j++) await tick();
    }
  };
  return {log, video, player, send, ready: async () => { for (let j = 0; j < 4; j++) await tick(); }};
}

test('segments keep appending when a trim removes nothing', async () => {
  const {log, player, send, ready} = harness();
  await ready();
  await send(40);
  player.stop();
  // Past 15 s buffered the old player called remove() on every pump and never appended
  // again, freezing the picture after about 13 s on a camera.
  assert.equal(log.appends, 40);
  assert.ok(log.removes <= 1, `trims at most once per 5 s, not on every pump (${log.removes})`);
  assert.equal(log.opened, 1);
});

test('a buffer that grows past 90 s untrimmed starts the stream afresh', async () => {
  const {log, player, send, ready} = harness();
  await ready();
  await send(92);
  assert.equal(log.state, 'reconnecting');
  assert.ok(log.closed >= 1, 'the stream was closed to start over');
  player.stop();
});
