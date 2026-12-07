// Settings › Connections: what Dashledge can reach. Saved connections grouped by the
// server they reach, and what each macOS permission is for. Pure data, so it's tested
// without Settings.
import {hostOf} from './display-name.js';

// The widgets that use a saved connection. A server connection belongs to the widget
// kind it was made for; a legacy JSON endpoint to its owner, the widgets it's linked to,
// and any placement that chose it.
export function connectionUsers(config, source) {
  if (source.kind !== 'json') return [source.kind];
  const kinds = [source.owner, ...(source.widgets || []),
    ...config.pages.flatMap(page => page.slots.filter(slot => slot.source === source.id).map(slot => slot.kind))];
  return [...new Set(kinds.filter(Boolean))];
}

// How many placements show this connection, and whether it's a widget's default.
function usage(config, source) {
  const placements = config.pages.reduce((n, page) => n + page.slots.filter(slot => slot.source === source.id).length, 0);
  const isDefault = Object.values(config.widgetDefaults || {}).includes(source.id);
  return {placements, isDefault};
}

// Saved connections by server: [{host, connections: [{source, users, placements, isDefault}]}],
// servers by name and each server's connections by the first widget's title. A host row
// only sums up its connections: each keeps its own credential and Test.
export function serverGroups(config, titleOf = kind => kind) {
  const groups = new Map();
  for (const source of config.sources || []) {
    const host = hostOf(source.address) || source.address || 'No address';
    if (!groups.has(host)) groups.set(host, []);
    groups.get(host).push({source, users: connectionUsers(config, source), ...usage(config, source)});
  }
  const title = entry => titleOf(entry.users[0] || entry.source.kind) || '';
  return [...groups].sort(([a], [b]) => a.localeCompare(b))
    .map(([host, connections]) => ({host, connections: connections.sort((a, b) => title(a).localeCompare(title(b)))}));
}

// A server's state from its connections' last Test: a failure wins, then untested.
export function serverHealth(results) {
  if (results.some(result => result && result !== 'Connected' && result !== 'Testing…')) return 'attention';
  if (results.some(result => result === 'Testing…')) return 'checking';
  if (results.length && results.every(result => result === 'Connected')) return 'connected';
  return 'untested';
}

// macOS permissions Dashledge uses, the pane that changes each, and what it's for.
// `kinds` lists the widgets that need it; an item shows when one is installed.
export const MAC_ACCESS = [
  {key: 'inputMonitoring', pane: 'inputMonitoring', title: 'Input Monitoring', use: 'Direct touch on the Edge', kinds: null, feature: 'directTouch'},
  // An app setting rather than a widget: `feature` names the setting that needs it.
  {key: 'dockControl', pane: 'dockControl', title: 'Accessibility', titleKey: 'dockControlName', use: 'Keeping the Dock off the Edge', kinds: null, feature: 'dockLock'},
  {key: 'photos', pane: 'photos', title: 'Photos', use: 'Apple Photos', kinds: ['photos']},
  {key: 'calendars', pane: 'calendars', title: 'Calendars', use: 'Mail & Calendar agenda', kinds: ['googledesk']},
  {key: 'reminders', pane: 'reminders', title: 'Reminders', use: 'Reminders', kinds: ['reminders']},
  {key: 'automation.mail', pane: 'automation', title: 'Automation · Mail', use: 'Mail & Calendar inbox from Apple Mail', kinds: ['googledesk']},
  {key: 'automation.music', pane: 'automation', title: 'Automation · Music', use: 'Apple Music controls', kinds: ['applemusic']},
  {key: 'automation.spotify', pane: 'automation', title: 'Automation · Spotify', use: 'Spotify controls', kinds: ['spotify']},
];

// The app each automation permission controls, for "Checked when Mail is open".
const AUTOMATION_APPS = {'automation.mail': 'Mail', 'automation.music': 'Music', 'automation.spotify': 'Spotify'};

// What a status from `mac_access` means to the user, and whether its pane needs opening.
export function accessState(state, key = '') {
  switch (state) {
    case 'allowed': return {label: 'Allowed', tone: 'ok', fix: false};
    case 'denied': return {label: 'Off', tone: 'bad', fix: true};
    case 'notAsked': return {label: 'Asked on first use', tone: 'muted', fix: false};
    // macOS answers for another app's automation only while that app is running.
    case 'notRunning': return {label: 'Checked when ' + (AUTOMATION_APPS[key] || 'the app') + ' is open', tone: 'muted', fix: false};
    case 'unsupported': return {label: 'Not on this Mac', tone: 'muted', fix: false};
    default: return {label: key === 'inputMonitoring' ? 'Checked while direct touch is on' : key === 'dockControl' ? 'Checked while the Dock lock is on' : 'Unknown', tone: 'muted', fix: false};
  }
}

// The status for one MAC_ACCESS key from the `mac_access` answer.
export const accessValue = (answer, key) => key.split('.').reduce((value, part) => value?.[part], answer);

// Mac access by what needs doing: permissions macOS refused (each with its fix), those
// allowed, and those macOS hasn't answered for yet. A permission for an app setting
// that's off (direct touch, the Dock lock) isn't needed, so it's listed apart.
export function accessGroups(items, answer, prefs = {}) {
  const groups = {off: [], allowed: [], waiting: [], unused: []};
  for (const item of items) {
    if (item.feature && prefs[item.feature] === false) { groups.unused.push(item); continue; }
    const state = accessState(accessValue(answer, item.key), item.key);
    (state.fix ? groups.off : state.tone === 'ok' ? groups.allowed : groups.waiting).push({item, state});
  }
  return groups;
}

// Devices a discovering widget found, as Connections lists them: one group per system
// (the household its devices share), each room or device name once, sorted.
export function networkGroups(devices) {
  const groups = new Map();
  for (const d of devices || []) {
    const key = d.household || '';
    if (!groups.has(key)) groups.set(key, new Map());
    const names = groups.get(key);
    if (!names.has(d.name)) names.set(d.name, d.address);
  }
  return [...groups.entries()].map(([household, names]) => ({
    household,
    count: [...devices].filter(d => (d.household || '') === household).length,
    names: [...names.keys()].sort((a, b) => a.localeCompare(b)),
  })).sort((a, b) => b.count - a.count);
}

// Dashledge Host Helper: the installed widgets whose connection form takes its pairing
// code (`sources.setup.pairingCode`), and the machines saved for them, one per host with
// the widgets that read it. `formsOf(kind)` is the widget's connection forms.
export const HOST_HELPER_RELEASES = 'https://github.com/dgruhin-hrizn/dashledge-helper/releases';
export function helperMachines(kinds, sources, formsOf) {
  const takes = (kind, type) => (formsOf(kind) || []).some(f => f.pairingCode && (!type || !f.type || f.type === type));
  const widgets = [...new Set(kinds)].filter(kind => takes(kind));
  const hosts = new Map();
  for (const source of sources || []) {
    if (!widgets.includes(source.kind) || !takes(source.kind, source.type)) continue;
    const host = hostOf(source.address) || source.address;
    if (!hosts.has(host)) hosts.set(host, {host, sources: []});
    hosts.get(host).sources.push(source);
  }
  const machines = [...hosts.values()].sort((a, b) => a.host.localeCompare(b.host))
    .map(m => ({...m, kinds: [...new Set(m.sources.map(s => s.kind))]}));
  return {widgets, machines};
}
