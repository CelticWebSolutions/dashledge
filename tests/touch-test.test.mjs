import test from 'node:test';
import assert from 'node:assert/strict';
import {requestTest, readRequest, placeTarget, judge, describe} from '../ui/touch-test.js';

test('a request is followed only while it’s fresh', () => {
  const request = requestTest(1000);
  assert.deepEqual(readRequest(JSON.stringify(request), 1500), request);
  assert.equal(readRequest(JSON.stringify(request), 1000 + 31000), null, 'left behind');
  assert.equal(readRequest(JSON.stringify(request), 500), null, 'from the future');
  assert.equal(readRequest('{oops', 1500), null);
  assert.equal(readRequest(JSON.stringify({at: 1000}), 1500), null, 'no id');
});

test('the circle stays clear of the bezels and the page selector’s strip', () => {
  for (const random of [() => 0, () => 0.5, () => 0.9999]) {
    const {x, y, r} = placeTarget(2560, 720, random);
    assert.ok(x - r > 0 && x + r < 2560, 'inside the width');
    assert.ok(y - r > 0 && y + r <= 720 * 0.8, 'above the bottom fifth');
  }
  const small = placeTarget(300, 120, () => 0.5);
  assert.equal(small.r, 28, 'never smaller than a fingertip');
});

test('a tap is judged in the Edge’s pixels and described plainly', () => {
  const target = {x: 640, y: 180, r: 40};
  const hit = judge(target, {x: 650, y: 170}, 2);
  assert.deepEqual(hit, {x: 1300, y: 340, distance: 0, onTarget: true});
  assert.equal(describe(hit), 'Last tap 1,300 × 340, on target.');
  const miss = judge(target, {x: 740, y: 180}, 2);
  assert.equal(miss.onTarget, false);
  assert.equal(miss.distance, 120, 'measured from the circle’s edge');
  assert.equal(describe(miss), 'Last tap 1,480 × 360, 120 px outside the circle.');
  assert.match(describe({cancelled: true}), /No tap reached the Edge/);
  assert.equal(describe(null), '');
});
