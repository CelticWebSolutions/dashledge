import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

// widgets/example/samples/mse-player.js against a SourceBuffer that behaves like WebKit
// with a camera's long keyframe interval: remove() evicts nothing, because the group of
// pictures being played can't go. Each appended segment adds one second of video.
const source = await readFile(new URL('../widgets/example/samples/mse-player.js', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness({sliver = false} = {}) {
  const log = {appends: 0, removes: 0, opened: 0, closed: 0};
  let streams = [];
  // Without `sliver`, remove() evicts nothing. With it, remove() evicts what it's asked to,
  // but its first trim leaves a 0.1 s sliver of the removed keyframe behind as its own
  // range for good, as WebKit did on the Edge: buffered 20.1–20.2 and 90.5–105.3.
  class Buffer extends EventTarget {
    updating = false;
    ranges = [];
    get buffered() { const r = this.ranges; return {length: r.length, start: i => r[i][0], end: i => r[i][1]}; }
    finish() { this.updating = true; setImmediate(() => { this.updating = false; this.dispatchEvent(new Event('updateend')); }); }
    appendBuffer() {
      log.appends++;
      const last = this.ranges.at(-1);
      if (last) last[1] += 1; else this.ranges.push([0, 1]);
      this.finish();
    }
    remove(from, to) {
      // Past 100 removes the old remove loop is proven: stop answering so the test ends.
      if (++log.removes >= 100) return;
      if (sliver) {
        const kept = [];
        for (const [a, b] of this.ranges) {
          if (a === this.sticky?.[0]) { kept.push([a, b]); continue; }
          if (b <= from || a >= to) kept.push([a, b]);
          else if (b > to) kept.push([to, b]);
        }
        if (!this.sticky) { this.sticky = [from + 0.1, from + 0.2]; kept.unshift(this.sticky); }
        this.ranges = kept.sort((x, y) => x[0] - y[0]);
      }
      this.finish();
    }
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
  let now = 1e12;
  const clock = {now: () => now};
  const context = {
    setTimeout, clearTimeout, setInterval, clearInterval, Date: clock, JSON, String, Math, Event,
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
      now += 1000;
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
  // Each segment is a second of wall time, so 40 segments allow at most 8 trims.
  assert.ok(log.removes >= 1 && log.removes <= 8, `trims at most once per 5 s, not on every pump (${log.removes})`);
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

test('a sliver left by a trim does not count as buffered video', async () => {
  const {log, player, send, ready} = harness({sliver: true});
  await ready();
  await send(150);
  player.stop();
  // Measured from the sliver, the buffer passed 90 s after about 100 s and the player
  // reconnected a healthy stream. Measured from the range being played, it never does.
  assert.equal(log.opened, 1, 'no reconnect');
  assert.notEqual(log.state, 'reconnecting');
  assert.equal(log.appends, 150);
  assert.ok(log.removes >= 20, `trims kept running every 5 s (${log.removes})`);
});
