import test from 'node:test';
import assert from 'node:assert/strict';
import {readRoute, settingsTarget} from '../ui/settings-route.js';
import {recordPackage} from '../ui/widget-catalog.js';
import {initial} from '../ui/model.js';

const now = 1_800_000_000_000;
const stored = route => JSON.stringify({at: now - 1000, ...route});

test('a stored route is checked before Settings follows it', () => {
  assert.deepEqual(readRoute(stored({tab: 'Voice'}), now), {tab: 'Voice', widget: undefined, slot: undefined, page: undefined, connect: false});
  assert.equal(readRoute(stored({page: 'p1'}), now).page, 'p1', 'a page alone is a route');
  assert.equal(readRoute(stored({tab: 'Voice', at: now - 31000}), now), null, 'a route left behind is ignored');
  assert.equal(readRoute(stored({tab: 'Voice', at: now + 5000}), now), null, 'so is one from the future');
  assert.equal(readRoute(stored({tab: 'Secrets'}), now), null, 'an unknown tab leads nowhere');
  assert.equal(readRoute('{not json', now), null);
  assert.equal(readRoute(stored({widget: 7, slot: 'x'.repeat(201)}), now), null, 'odd values are dropped');
  assert.equal(readRoute(stored({widget: 'plans', connect: 'yes'}), now).connect, false, 'only a literal true opens the form');
});

const status = {apiVersion: 2, id: 'plugin.status', title: 'Status', tier: 'declarative', origin: 'installed', version: '1.0.0',
  sources: {min: 1, max: 1}, view: {entry: 'index.html'}};

function layout() {
  const config = initial();
  recordPackage(config, status);
  config.pages[0].slots[0] = {...config.pages[0].slots[0], id: 'slot-a', kind: 'plugin.status', source: ''};
  return config;
}

test('a tile without a connection opens the connection form, or its placement once one is saved', () => {
  const config = layout();
  const route = {widget: 'plugin.status', slot: 'slot-a', connect: true};
  assert.deepEqual(settingsTarget(config, route), {tab: 'Widget Studio', widget: 'plugin.status', connect: true}, 'nothing saved yet: add one');
  config.sources.push({id: 'c1', kind: 'plugin.status', name: '', address: 'http://status.local/'});
  assert.deepEqual(settingsTarget(config, route), {tab: 'Layouts', page: config.pages[0].id, index: 0}, 'saved: choose it for this placement');
});

test('routes reach a placement, a widget page, the Marketplace or a tab', () => {
  const config = layout();
  assert.deepEqual(settingsTarget(config, {tab: 'Layouts', slot: 'slot-a'}), {tab: 'Layouts', page: config.pages[0].id, index: 0});
  assert.deepEqual(settingsTarget(config, {tab: 'Widget Studio', widget: 'plugin.status'}), {tab: 'Widget Studio', widget: 'plugin.status', connect: false});
  assert.deepEqual(settingsTarget(config, {tab: 'Marketplace', widget: 'plugin.status'}), {tab: 'Marketplace', widget: 'plugin.status'});
  assert.deepEqual(settingsTarget(config, {tab: 'Widget Studio', widget: 'plugin.gone'}), {tab: 'Widget Studio'}, 'a removed widget opens its tab');
  assert.deepEqual(settingsTarget(config, {tab: 'Layouts', slot: 'slot-gone'}), {tab: 'Layouts'}, 'a removed section opens Pages & layouts');
  assert.equal(settingsTarget(config, {slot: 'slot-gone'}), null, 'nowhere to go: Settings opens as usual');
  assert.deepEqual(settingsTarget(config, {tab: 'Layouts', page: config.pages[0].id}), {tab: 'Layouts', page: config.pages[0].id, index: 0}, 'the Edge picker’s Edit this page');
  assert.deepEqual(settingsTarget(config, {tab: 'Layouts', page: 'page-gone'}), {tab: 'Layouts'}, 'a removed page opens Pages & layouts');
  assert.deepEqual(settingsTarget(config, readRoute(stored({tab: 'Connections'}), now)), {tab: 'Connections'}, 'account and Mac access buttons open Connections');
  for (const tab of ['Overview', 'Display', 'Appearance', 'Updates', 'Studio'])
    assert.deepEqual(settingsTarget(config, readRoute(stored({tab}), now)), {tab}, tab + ' is a route');
  assert.deepEqual(settingsTarget(config, readRoute(stored({tab: 'General'}), now)), {tab: 'General'}, 'an old General route still opens Settings; the editor sends it to Display & touch');
  assert.equal(settingsTarget(config, null), null);
});
