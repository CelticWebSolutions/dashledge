import test from 'node:test';
import assert from 'node:assert/strict';
import {serverGroups, serverHealth, connectionUsers, MAC_ACCESS, accessState, accessValue, accessGroups, networkGroups, helperMachines} from '../ui/connections-view.js';
import {initial, makePage} from '../ui/model.js';

function layout() {
  const config = initial();
  config.sources = [
    {id: 'u1', kind: 'unraid', name: 'Tower', address: 'http://tower.local/'},
    {id: 'd1', kind: 'plugin.dashledge.docker', name: '', address: 'http://tower.local:2375/'},
    {id: 'n1', kind: 'plugin.dashledge.downloads', name: 'Basement', address: 'http://basement.local:6789/', type: 'nzbget'},
    {id: 'j1', kind: 'json', name: '', address: 'https://status.example/api', owner: 'plugin.status'},
  ];
  const home = makePage('Home', 'Three', ['unraid', 'unraid', 'plugin.other']);
  home.slots[0].source = 'u1';home.slots[1].source = 'u1';home.slots[2].source = 'j1';
  config.pages = [home];
  config.widgetDefaults = {unraid: 'u1'};
  return config;
}
const titles = {unraid: 'Unraid', 'plugin.dashledge.docker': 'Docker', 'plugin.dashledge.downloads': 'Download clients', 'plugin.status': 'Status', 'plugin.other': 'Other'};

test('saved connections group by the server they reach', () => {
  const groups = serverGroups(layout(), kind => titles[kind]);
  assert.deepEqual(groups.map(g => g.host), ['basement.local', 'status.example', 'tower.local'], 'by host, ignoring the port');
  const tower = groups.find(g => g.host === 'tower.local');
  assert.deepEqual(tower.connections.map(c => titles[c.users[0]]), ['Docker', 'Unraid'], 'each server’s widgets by title');
  const unraid = tower.connections.find(c => c.source.id === 'u1');
  assert.equal(unraid.placements, 2);
  assert.equal(unraid.isDefault, true);
  assert.equal(tower.connections.find(c => c.source.id === 'd1').placements, 0);
  assert.deepEqual(serverGroups({...layout(), sources: []}), [], 'nothing saved yet');
});

test('a JSON endpoint is used by its owner, linked widgets and placements that chose it', () => {
  const config = layout();
  assert.deepEqual(connectionUsers(config, config.sources[3]), ['plugin.status', 'plugin.other']);
  assert.deepEqual(connectionUsers(config, {id: 'x', kind: 'json', address: 'https://x/'}), [], 'unused');
  assert.deepEqual(connectionUsers(config, config.sources[0]), ['unraid']);
});

test('a server is connected only when every connection passed its last Test', () => {
  assert.equal(serverHealth(['Connected', 'Connected']), 'connected');
  assert.equal(serverHealth(['Connected', undefined]), 'untested');
  assert.equal(serverHealth([]), 'untested');
  assert.equal(serverHealth(['Connected', 'Error: 401 Unauthorized']), 'attention');
  assert.equal(serverHealth(['Testing…']), 'checking');
  assert.equal(serverHealth(['Connected', 'Testing…']), 'checking', 'a test still running is neither done nor failed');
  assert.equal(serverHealth(['Testing…', 'Error: 401 Unauthorized']), 'attention', 'a failure shows at once');
});

test('each Mac permission names its pane and says what its status means', () => {
  const answer = {photos: 'denied', calendars: 'allowed', reminders: 'notAsked', inputMonitoring: 'unknown', dockControl: 'unknown',
    automation: {mail: 'notRunning', music: 'allowed', spotify: 'denied'}};
  for (const item of MAC_ACCESS) assert.ok(accessValue(answer, item.key), item.key);
  assert.equal(accessValue(answer, 'automation.spotify'), 'denied');
  assert.deepEqual(accessState('denied'), {label: 'Off', tone: 'bad', fix: true}, 'only a refusal offers the fix first');
  assert.equal(accessState('allowed').fix, false);
  assert.equal(accessState('notRunning', 'automation.mail').label, 'Checked when Mail is open');
  assert.equal(accessState('notRunning', 'automation.music').label, 'Checked when Music is open');
  assert.equal(accessState('notRunning').label, 'Checked when the app is open');
  assert.equal(accessState('unknown', 'inputMonitoring').label, 'Checked while direct touch is on');
  assert.equal(accessState('unknown', 'dockControl').label, 'Checked while the Dock lock is on');
  assert.equal(accessState(undefined).label, 'Unknown');
  assert.deepEqual([...new Set(MAC_ACCESS.map(item => item.pane))].sort(), ['automation', 'calendars', 'dockControl', 'inputMonitoring', 'photos', 'reminders'],
    'every pane is one access.rs opens');
});

test('Mac access leads with what macOS refused and sets aside what an off setting needs', () => {
  const answer = {inputMonitoring: 'allowed', dockControl: 'denied', photos: 'denied', calendars: 'allowed', reminders: 'notAsked', automation: {mail: 'notRunning', music: 'allowed', spotify: 'allowed'}};
  const g = accessGroups(MAC_ACCESS, answer, {directTouch: true, dockLock: true});
  assert.deepEqual(g.off.map(x => x.item.key), ['dockControl', 'photos']);
  assert.deepEqual(g.allowed.map(x => x.item.key), ['inputMonitoring', 'calendars', 'automation.music', 'automation.spotify']);
  assert.deepEqual(g.waiting.map(x => x.item.key), ['reminders', 'automation.mail']);
  assert.deepEqual(g.unused, []);
  const off = accessGroups(MAC_ACCESS, answer, {directTouch: true, dockLock: false});
  assert.deepEqual(off.unused.map(item => item.key), ['dockControl'], 'the Dock lock is off, so Accessibility isn’t needed');
  assert.ok(!off.off.some(x => x.item.key === 'dockControl'));
});

test('devices a widget found are listed by system, each name once', () => {
  const found = [
    {name: 'Office', address: '192.168.1.225', household: 'Sonos_A'},
    {name: 'Family Room', address: '192.168.1.240', household: 'Sonos_A'},
    {name: 'Family Room', address: '192.168.1.241', household: 'Sonos_A'}, // a rear speaker of the same room
    {name: 'Garage', address: '192.168.1.80', household: 'Sonos_B'},
  ];
  assert.deepEqual(networkGroups(found), [
    {household: 'Sonos_A', count: 3, names: ['Family Room', 'Office']},
    {household: 'Sonos_B', count: 1, names: ['Garage']},
  ]);
  assert.deepEqual(networkGroups([]), []);
  assert.deepEqual(networkGroups([{name: 'Den', address: '10.0.0.2'}]), [{household: '', count: 1, names: ['Den']}]);
});

test('Host Helper lists the widgets that take its code and the machines saved for them', () => {
  const forms = {
    'plugin.dashledge.system': [{pairingCode: 'dashledge-helper'}],
    'plugin.dashledge.gpu': [{type: 'helper', pairingCode: 'dashledge-helper'}, {type: 'glances'}],
    sonarr: [{}],
  };
  const formsOf = kind => forms[kind];
  const sources = [
    {id: 'a', kind: 'plugin.dashledge.system', address: 'https://192.168.1.119:7820/'},
    {id: 'b', kind: 'plugin.dashledge.gpu', type: 'helper', address: 'https://192.168.1.119:7820/'},
    {id: 'c', kind: 'plugin.dashledge.gpu', type: 'glances', address: 'http://192.168.1.119:61208/'},
    {id: 'd', kind: 'plugin.dashledge.system', address: 'https://10.0.0.5:7820/'},
    {id: 'e', kind: 'sonarr', address: 'http://192.168.1.119:8989/'},
    {id: 'f', kind: 'plugin.dashledge.removed', address: 'https://192.168.1.50:7820/'},
  ];
  const {widgets, machines} = helperMachines(['sonarr', 'plugin.dashledge.system', 'plugin.dashledge.gpu', 'plugin.dashledge.system'], sources, formsOf);
  assert.deepEqual(widgets, ['plugin.dashledge.system', 'plugin.dashledge.gpu']);
  assert.deepEqual(machines.map(m => [m.host, m.sources.map(s => s.id), m.kinds]), [
    ['10.0.0.5', ['d'], ['plugin.dashledge.system']],
    ['192.168.1.119', ['a', 'b'], ['plugin.dashledge.system', 'plugin.dashledge.gpu']],
  ]);
  assert.deepEqual(helperMachines(['sonarr'], sources, formsOf), {widgets: [], machines: []});
});
