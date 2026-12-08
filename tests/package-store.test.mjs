import test from 'node:test';
import assert from 'node:assert/strict';
import {recordPackage, packageEntry, installed, widgetInfo, syncInstalled, catalogGroups, unlinkUnpacked} from '../ui/widget-catalog.js';
import {initial} from '../ui/model.js';

const info = {apiVersion: 2, id: 'plugin.status', title: 'Status', tier: 'declarative', origin: 'installed',
  description: 'Server status', version: '1.0.0', iconData: 'data:image/png;base64,iVBOR', sources: {min: 1, max: 1},
  view: {entry: 'index.html'}, data: [{id: 's', path: 'x', every: 5}]};

test('a v2 package records only catalog fields in the layout', () => {
  assert.deepEqual(packageEntry({...info, actions: [{id: 'toggle'}], view: {entry: 'index.html', viewport: 'native'},
    sources: {min: 1, max: 1, auth: 'bearer', addressLabel: 'Hub URL', test: ['api/']}}), {apiVersion: 2, id: 'plugin.status',
    title: 'Status', tier: 'declarative', description: 'Server status', version: '1.0.0', iconData: 'data:image/png;base64,iVBOR',
    feed: 'plugin.status', sources: {min: 1, max: 1, addressLabel: 'Hub URL'}, viewport: 'native', actions: ['toggle']});
  assert.deepEqual(packageEntry({...info, discover: {bonjour: '_sonos._tcp', port: 1400, schemes: ['http', 'ws'], household: 'hhid'}}).discover,
    {bonjour: '_sonos._tcp', port: 1400, household: 'hhid'}, 'a discovering widget keeps what Connections lists, not its schemes');
  assert.equal(packageEntry(info).discover, undefined);
  assert.equal(packageEntry({...info, sources: {min: 1, max: 1, auth: 'basic', usernameLabel: 'Username'}}).sources.usernameLabel, 'Username',
    'the connection form asks for a username when the manifest labels one');
  const view = packageEntry({...info, sources: undefined});
  assert.equal(view.feed, undefined, 'a view-only package needs no connection');
});

test('installing records the package and updating keeps its placements', () => {
  const config = initial();
  assert.equal(recordPackage(config, info), true);
  assert.ok(installed(config, 'plugin.status'));
  assert.equal(widgetInfo(config, 'plugin.status').category, 'Installed packages', 'a package without a category');
  config.pages[0].slots[0] = {...config.pages[0].slots[0], kind: 'plugin.status', source: 'conn-1'};
  assert.equal(recordPackage(config, {...info, title: 'Status 2'}), false);
  assert.equal(config.plugins.length, 1);
  assert.equal(config.plugins[0].title, 'Status 2');
  assert.equal(config.pages[0].slots[0].source, 'conn-1', 'a v2 update keeps the chosen connection');
});

test('replacing a v1 package with v2 clears its JSON-feed connections', () => {
  const config = initial();
  config.plugins.push({apiVersion: 1, id: 'plugin.status', title: 'Old', feed: 'json', field: 'x', view: 'number', unit: '', accent: '#b8e883'});
  config.pages[0].slots[0] = {...config.pages[0].slots[0], kind: 'plugin.status', source: 'json-1'};
  recordPackage(config, info);
  assert.equal(config.pages[0].slots[0].source, '');
});

test('background updates and pulled versions reach the layout, and placements stay', () => {
  const config = initial();
  recordPackage(config, {...info, version: '1.0.0'});
  config.pages[0].slots[0] = {...config.pages[0].slots[0], kind: 'plugin.status', source: 'status-1'};
  assert.equal(syncInstalled(config, [{...info, version: '1.0.0'}]), 0, 'nothing changed on disk');
  assert.equal(syncInstalled(config, [{...info, version: '1.1.0'}]), 1);
  assert.equal(config.plugins.find(p => p.id === 'plugin.status').version, '1.1.0');
  assert.equal(config.pages[0].slots[0].source, 'status-1', 'an update keeps the placement and its connection');
  syncInstalled(config, [{...info, version: '1.1.0', disabled: 'Leaks keys.'}]);
  assert.equal(config.plugins.find(p => p.id === 'plugin.status').disabled, 'Leaks keys.');
  syncInstalled(config, [{...info, version: '1.2.0'}]);
  assert.equal(config.plugins.find(p => p.id === 'plugin.status').disabled, undefined, 'an update lifts it');
});

test('a package installed on disk but missing from the layout is recorded again', () => {
  const config = initial();
  assert.equal(syncInstalled(config, [{...info, id: 'plugin.lost', version: '1.0.0'}]), 1);
  assert.equal(config.plugins.find(p => p.id === 'plugin.lost').version, '1.0.0', 'it shows in the widget library again');
  assert.equal(syncInstalled(config, [{...info, id: 'plugin.lost', version: '1.0.0'}]), 0, 'once');
  assert.equal(syncInstalled(config, [{...info, id: 'plans', origin: 'bundled'}]), 0, 'bundled widgets have their own catalog');
  config.plugins.push({apiVersion: 1, id: 'plugin.old', title: 'Old', feed: 'json'});
  assert.equal(syncInstalled(config, [{...info, id: 'plugin.old'}]), 0, 'a version 1 entry is never replaced behind the user’s back');
});

test('the layout entry keeps the connection form Rust resolved', () => {
  const forms = [{type: 'nzbget', typeLabel: 'NZBGet', steps: ['Use your NZBGet sign-in.'], name: {}, address: {label: 'NZBGet URL'},
    username: {label: 'Username'}, credential: {label: 'Password', optional: false}}];
  const entry = packageEntry({...info, sources: {min: 1, max: 1, auth: 'basic'}, connectionForms: forms});
  assert.deepEqual(entry.connectionForms, forms);
  assert.notEqual(entry.connectionForms, forms, 'a copy, not the package list’s object');
  assert.equal(packageEntry(info).connectionForms, undefined);
});

test('connection types reach the catalog without their auth or Test routes', () => {
  const entry = packageEntry({...info, sources: {min: 1, max: 1, auth: 'none', types: [
    {id: 'sabnzbd', label: 'SABnzbd', auth: {query: 'apikey'}, test: ['api?mode=version'], credentialLabel: 'API key'},
    {id: 'nzbget', label: 'NZBGet', auth: 'basic', usernameLabel: 'Username'}]}});
  assert.deepEqual(entry.sources.types, [{id: 'sabnzbd', label: 'SABnzbd', credentialLabel: 'API key'}, {id: 'nzbget', label: 'NZBGet', usernameLabel: 'Username'}]);
});

test('an installed package sits in the category its manifest declares', () => {
  const config = initial();
  recordPackage(config, {...info, id: 'plugin.nas', title: 'NAS', category: 'Servers & storage'});
  recordPackage(config, {...info, id: 'plugin.alarm', title: 'Alarm', category: 'Security'});
  recordPackage(config, {...info, id: 'plugin.loose', title: 'Loose'});
  assert.equal(widgetInfo(config, 'plugin.nas').category, 'Servers & storage', 'Widgets opens the right group');
  const groups = new Map(catalogGroups(config));
  assert.ok(groups.get('Servers & storage').includes('plugin.nas'), 'beside the bundled widgets of that category');
  assert.deepEqual(groups.get('Security'), ['plugin.alarm'], 'a new category makes its own group');
  assert.deepEqual(groups.get('Installed packages'), ['plugin.loose'], 'a package without one keeps the old group');
  const names = [...groups.keys()];
  assert.equal(names.at(-1), 'Installed packages', 'listed last');
  assert.ok(names.indexOf('Security') > names.indexOf('Mac system'), 'after the bundled categories');
  assert.equal(names.filter(name => name === 'Servers & storage').length, 1);
  assert.equal(catalogGroups(config).flatMap(([, kinds]) => kinds).filter(kind => kind === 'plugin.nas').length, 1, 'listed once');
  recordPackage(config, {...info, id: 'plugin.blank', title: 'Blank', category: '  '});
  assert.equal(widgetInfo(config, 'plugin.blank').category, 'Installed packages', 'a blank category counts as none');
});

test('removing an unpacked folder hands its placements to the installed copy', () => {
  const config = initial();
  recordPackage(config, {...info, title: 'Working copy', version: '1.1.0', origin: 'unpacked', path: '/work/status'});
  config.pages[0].slots[0] = {...config.pages[0].slots[0], kind: 'plugin.status', source: 'conn-1'};
  assert.equal(config.plugins[0].unpacked, true);
  unlinkUnpacked(config, 'plugin.status', info);
  assert.equal(config.plugins.length, 1);
  assert.deepEqual([config.plugins[0].title, config.plugins[0].unpacked, config.plugins[0].path], ['Status', undefined, undefined]);
  assert.deepEqual([config.pages[0].slots[0].kind, config.pages[0].slots[0].source], ['plugin.status', 'conn-1']);
});

test('removing the only copy keeps its sections, which show it as missing', () => {
  const config = initial();
  recordPackage(config, {...info, origin: 'unpacked', path: '/work/status'});
  config.plugins.push({apiVersion: 1, id: 'plugin.legacy', title: 'Legacy', feed: 'json', field: 'x', view: 'number', unit: '', accent: '#b8e883'});
  config.pages[0].slots[0] = {...config.pages[0].slots[0], kind: 'plugin.status', source: 'conn-1'};
  unlinkUnpacked(config, 'plugin.status', null);
  assert.deepEqual(config.plugins.map(p => p.id), ['plugin.legacy']);
  assert.equal(widgetInfo(config, 'plugin.status'), null);
  assert.deepEqual([config.pages[0].slots[0].kind, config.pages[0].slots[0].source], ['plugin.status', 'conn-1'], 'loading the folder again restores them');
  recordPackage(config, {...info, origin: 'unpacked', path: '/work/status'});
  assert.ok(installed(config, 'plugin.status'));
});
