import test from 'node:test';
import assert from 'node:assert/strict';
import {slotsNeedingFix} from '../ui/page-actions.js';
import {recordPackage} from '../ui/widget-catalog.js';
import {initial, makePage, slot} from '../ui/model.js';

const status = {apiVersion: 2, id: 'plugin.status', title: 'Status', tier: 'declarative', origin: 'installed', version: '1.0.0',
  sources: {min: 1, max: 1}, view: {entry: 'index.html'}};

function layout() {
  const config = initial();
  recordPackage(config, status);
  recordPackage(config, {...status, id: 'plugin.view', title: 'View only', sources: undefined});
  const page = makePage('Home', 'Four');
  page.slots = [{...slot('plugin.status')}, {...slot('plugin.view')}, slot(), {...slot('plans'), source: ''}];
  config.pages = [page];
  return {config, page};
}

test('the Edge page picker counts the tiles that need a fix', () => {
  const {config, page} = layout();
  const bundled = s => s.kind === 'plans' && !s.source;
  assert.equal(slotsNeedingFix(config, page, bundled), 2, 'a package and a bundled widget without connections');
  assert.equal(slotsNeedingFix(config, page), 1, 'bundled widgets count only when the caller says so');

  config.sources.push({id: 'c1', kind: 'plugin.status', name: '', address: 'http://status.local/'});
  page.slots[0].source = 'c1';
  assert.equal(slotsNeedingFix(config, page), 0, 'connected, view-only and empty tiles need nothing');

  config.sources[0].kind = 'other';
  assert.equal(slotsNeedingFix(config, page), 1, 'a connection of another kind doesn’t count');

  config.sources[0].kind = 'plugin.status';
  config.plugins.find(p => p.id === 'plugin.view').disabled = 'Leaks keys.';
  assert.equal(slotsNeedingFix(config, page), 1, 'a pulled package needs a fix');
});

test('a legacy JSON widget needs a connection, a Mac one doesn’t', () => {
  const {config, page} = layout();
  config.plugins.push({apiVersion: 1, id: 'plugin.json', title: 'JSON', feed: 'json', field: 'x'},
    {apiVersion: 1, id: 'plugin.mac', title: 'Mac', feed: 'mac', field: 'cpu'});
  page.slots = [slot('plugin.json'), slot('plugin.mac')];
  assert.equal(slotsNeedingFix(config, page), 1);
  config.sources.push({id: 'j1', kind: 'json', name: '', address: 'http://json.local/'});
  page.slots[0].source = 'j1';
  assert.equal(slotsNeedingFix(config, page), 0);
});
