import test from 'node:test';
import assert from 'node:assert/strict';
import {widgetTrust, widgetState, needsConnection, NEEDS_YOU, ATTENTION} from '../ui/widget-state.js';
import {recordPackage} from '../ui/widget-catalog.js';
import {initial, makePage} from '../ui/model.js';

const info = {apiVersion: 2, id: 'plugin.dashledge.status', title: 'Status', tier: 'declarative', origin: 'installed', version: '1.0.0',
  sources: {min: 1, max: 1}, view: {entry: 'index.html'}};

function layout() {
  const config = initial();
  recordPackage(config, info);
  recordPackage(config, {...info, id: 'plugin.someone.clock', title: 'Clock', sources: undefined});
  config.pages = [makePage('Home', 'Two', ['cpu', 'empty'])];
  return config;
}

test('trust says who a widget comes from', () => {
  const config = layout(), market = new Set(['plugin.dashledge.status', 'plugin.someone.clock']);
  assert.equal(widgetTrust(config, 'cpu').label, 'Built in');
  assert.equal(widgetTrust(config, 'plugin.dashledge.status', {marketIds: market}).label, 'Dashledge');
  assert.equal(widgetTrust(config, 'plugin.someone.clock', {marketIds: market}).label, 'Marketplace');
  assert.equal(widgetTrust(config, 'plugin.someone.clock').label, 'Unverified', 'installed from a file');
  config.plugins[1].unpacked = true;
  assert.equal(widgetTrust(config, 'plugin.someone.clock', {marketIds: market}).label, 'Unpacked', 'a loaded folder wins');
});

test('state follows the most urgent need, with one action for it', () => {
  const config = layout();
  const state = kind => widgetState(config, kind);
  assert.deepEqual([state('plugin.dashledge.status').key, state('plugin.dashledge.status').action], ['connect', 'Connect']);
  assert.deepEqual([state('plugin.someone.clock').key, state('plugin.someone.clock').action], ['place', 'Add to page'], 'needs no connection');
  assert.equal(state('cpu').label, 'On 1 page');

  config.sources.push({id: 'c1', kind: 'plugin.dashledge.status', name: '', address: 'http://status.local/'});
  assert.equal(state('plugin.dashledge.status').key, 'place');
  config.pages[0].slots[1] = {...config.pages[0].slots[1], kind: 'plugin.dashledge.status', source: 'c1'};
  config.pages.push(makePage('More', 'One', ['plugin.dashledge.status']));
  assert.equal(state('plugin.dashledge.status').label, 'On 2 pages');

  const market = {update: '1.1.0', updateAdds: []};
  assert.deepEqual(widgetState(config, 'plugin.dashledge.status', {market}).label, 'Update 1.1.0');
  assert.equal(widgetState(config, 'plugin.dashledge.status', {market: {...market, updateAdds: ['images']}}).key, 'approve');
  config.plugins[0].disabled = 'Leaks keys.';
  assert.equal(widgetState(config, 'plugin.dashledge.status', {market}).key, 'pulled', 'pulled beats an update');
});

test('bundled widgets and JSON widgets need a connection too', () => {
  const config = layout();
  assert.equal(needsConnection(config, 'unraid', {sources: {min: 1, max: 1}}), true);
  assert.equal(needsConnection(config, 'cpu', null), false);
  assert.equal(widgetState(config, 'unraid', {bundled: {sources: {max: 1}}}).key, 'connect');
  config.plugins.push({apiVersion: 1, id: 'plugin.json', title: 'JSON', feed: 'json', field: 'x'});
  assert.equal(widgetState(config, 'plugin.json').key, 'connect');
  config.plugins.push({apiVersion: 1, id: 'plugin.mac', title: 'Mac', feed: 'mac', field: 'cpu'});
  assert.equal(widgetState(config, 'plugin.mac').key, 'place');
});

test('which states ask for attention', () => {
  assert.ok(NEEDS_YOU.has('connect') && NEEDS_YOU.has('pulled') && !NEEDS_YOU.has('place') && !NEEDS_YOU.has('ready'));
  assert.ok(ATTENTION.has('connect') && !ATTENTION.has('update'));
});
