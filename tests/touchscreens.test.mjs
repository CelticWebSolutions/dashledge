import test from 'node:test';
import assert from 'node:assert/strict';
import {touchscreenOptions, touchId} from '../ui/touchscreens.js';
import {defaults} from '../ui/general.js';

test('Automatic is the default and stands for the Edge', () => {
  assert.equal(defaults.touchVendor, 0);
  assert.equal(defaults.touchProduct, 0);
  const options = touchscreenOptions([{vendor: 0x27c0, product: 0x0859, name: 'Touch', maker: 'Corsair'}], 0, 0);
  assert.deepEqual(options, [['', 'Automatic · XENEON EDGE']]);
});

test('another panel is listed by name and ID', () => {
  const options = touchscreenOptions([{vendor: 0x0eef, product: 0x0001, name: 'eGalaxTouch', maker: 'eGalax Inc.'}], 0, 0);
  assert.deepEqual(options[1], ['3823:1', 'eGalax Inc. eGalaxTouch · 0eef:0001']);
});

test('a chosen panel that is unplugged stays selectable', () => {
  const options = touchscreenOptions([], 0x0eef, 0x0001);
  assert.deepEqual(options.at(-1), ['3823:1', 'Disconnected touchscreen · 0eef:0001']);
  assert.equal(touchId(0x27c0, 0x0859), '27c0:0859');
});
