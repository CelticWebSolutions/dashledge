// Runs Parallels Desktop's prlctl and turns its JSON into the VM model the view shows.
// Every call starts from an argument list (never a shell), has a timeout, and is killed
// with the collector. Nothing that identifies this Mac or its user leaves this module:
// home paths stay in `home` for host.mjs, and `forView` drops them.
import {execFile} from 'node:child_process';
import {access, constants} from 'node:fs/promises';

// /usr/local/bin/prlctl links to a wrapper, and an app-launched collector may not have
// /usr/local/bin on its PATH, so the app bundle's own copy comes first.
export const CANDIDATES = ['/Applications/Parallels Desktop.app/Contents/MacOS/prlctl', '/usr/local/bin/prlctl'];

const executable = path => access(path, constants.X_OK).then(() => true, () => false);
export async function findPrlctl(candidates = CANDIDATES, exists = executable) {
  for (const path of candidates) if (await exists(path)) return path;
  return null;
}

// Children started by this module, so the collector can stop them when it exits.
export const children = new Set();
export function stopChildren() {
  for (const child of children) child.kill('SIGKILL');
  children.clear();
}

export class PrlctlError extends Error {
  constructor(message, {code = 'failed', detail = ''} = {}) { super(message); this.code = code; this.detail = detail; }
}

// Run `bin args…` and resolve with stdout. Errors carry fixed text; prlctl's own output
// stays in `detail` for logs, never in what the view shows.
export function run(bin, args, {timeout = 15000, spawn = execFile} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {timeout, killSignal: 'SIGKILL', maxBuffer: 8 << 20, env: {PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8'}},
      (error, stdout = '', stderr = '') => {
        children.delete(child);
        if (!error) return resolve(String(stdout));
        const detail = String(stderr || stdout || error.message).trim().slice(0, 400);
        if (error.killed || error.signal === 'SIGKILL') return reject(new PrlctlError('Parallels didn’t answer in time', {code: 'timeout', detail}));
        reject(new PrlctlError('Parallels refused the request', {code: 'failed', detail}));
      });
    if (child) children.add(child);
  });
}

const STATES = new Set(['running', 'stopped', 'suspended', 'paused', 'starting', 'stopping', 'suspending', 'resuming',
  'pausing', 'restoring', 'snapshoting', 'reverting', 'deleting', 'resetting']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = value => typeof value === 'string' && UUID.test(value.replace(/^\{|\}$/g, ''));
const bare = id => String(id).replace(/^\{|\}$/g, '').toLowerCase();
const ip = value => typeof value === 'string' && /^[0-9a-f.:]+$/i.test(value.split(/[,\s]/)[0]) ? value.split(/[,\s]/)[0] : null;
const text = (value, max = 120) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';

function parseJson(raw) {
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch { throw new PrlctlError('Parallels sent something unexpected', {code: 'parse'}); }
}

// `prlctl list -a -f -o uuid,status,ip_configured,name --json`
export const LIST_ARGS = ['list', '-a', '-f', '-o', 'uuid,status,ip_configured,name', '--json'];
export function parseList(raw) {
  const rows = parseJson(raw) ?? [];
  if (!Array.isArray(rows)) throw new PrlctlError('Parallels sent something unexpected', {code: 'parse'});
  return rows.filter(row => isUuid(row?.uuid)).map(row => ({
    uuid: bare(row.uuid),
    name: text(row.name) || 'Virtual machine',
    status: STATES.has(row.status) ? row.status : 'unknown',
    ip: ip(row.ip_configured ?? row.ip),
  }));
}

const megabytes = value => {
  const match = /^(\d+(?:\.\d+)?)\s*(Mb|MB|Gb|GB)?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  return Math.round(Number(match[1]) * (/g/i.test(match[2] || '') ? 1024 : 1));
};
const onOff = value => value === 'on' || value === 'yes' || value === true;
const OS_NAMES = {'win-11': 'Windows 11', 'win-10': 'Windows 10', 'macosx': 'macOS', 'linux': 'Linux', 'ubuntu': 'Ubuntu', 'debian': 'Debian',
  'fedora-core': 'Fedora', 'centos': 'CentOS', 'kali': 'Kali Linux', 'win-2022': 'Windows Server 2022'};
const osName = id => OS_NAMES[id] || (id ? text(id, 32).replace(/^win-/, 'Windows ') : 'Unknown OS');

// `prlctl list -i <uuid> --json`: the fields the view shows, plus `home` for host.mjs.
export function parseInfo(raw) {
  const parsed = parseJson(raw);
  const vm = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!vm || !isUuid(vm.ID)) throw new PrlctlError('Parallels sent something unexpected', {code: 'parse'});
  const hardware = vm.Hardware || {}, startup = vm['Startup and Shutdown'] || {}, security = vm.Security || {};
  const disks = Object.entries(hardware).filter(([key, disk]) => /^hdd\d+$/.test(key) && disk?.enabled !== false);
  const net = Object.entries(hardware).find(([key, card]) => /^net\d+$/.test(key) && card?.enabled !== false)?.[1];
  const home = typeof vm.Home === 'string' ? vm.Home : '';
  return {
    uuid: bare(vm.ID),
    name: text(vm.Name) || 'Virtual machine',
    status: STATES.has(vm.State) ? vm.State : 'unknown',
    os: osName(vm.OS),
    kind: /\.macvm\/?$/.test(home) ? 'macvm' : 'pvm',
    cpus: Number.isFinite(hardware.cpu?.cpus) ? hardware.cpu.cpus : null,
    memoryMB: megabytes(hardware.memory?.size),
    diskMB: disks.reduce((sum, [, disk]) => sum + (megabytes(disk.size) || 0), 0) || null,
    network: ['shared', 'bridged', 'host-only', 'host'].includes(net?.type) ? (net.type === 'host' ? 'host-only' : net.type) : net ? 'other' : 'none',
    tools: {state: ['installed', 'outdated', 'not installed', 'possibly installed'].includes(vm.GuestTools?.state) ? vm.GuestTools.state : 'unknown',
      version: text(vm.GuestTools?.version, 32).replace(/-\d+$/, '')},
    startup: {autostart: startup.Autostart && startup.Autostart !== 'off', onWindowClose: text(startup['On window close'], 24),
      pauseIdle: onOff(startup['Pause idle'])},
    security: {encrypted: onOff(security.Encrypted), tpm: onOff(security['TPM enabled'])},
    home,
  };
}

// `prlctl snapshot-list <uuid> -j`: empty output means no snapshots. Parallels keys the
// object by `{snapshot id}`; tolerate a plain array too.
export function parseSnapshots(raw) {
  const parsed = parseJson(raw);
  if (!parsed) return [];
  const entries = Array.isArray(parsed) ? parsed.map(s => [s?.id, s]) : Object.entries(parsed);
  return entries.filter(([id]) => isUuid(id)).map(([id, s]) => ({
    id: bare(id),
    name: text(s?.name, 64) || 'Snapshot',
    date: text(s?.date, 32),
    current: s?.current === true || s?.current === 'yes',
    parent: isUuid(s?.parent) ? bare(s.parent) : null,
  }));
}

// `prlctl --version` → `prlctl version 27.1.0 (58756)`.
export const parseVersion = raw => /version\s+(\d+(?:\.\d+)+)/.exec(String(raw))?.[1] || '';

// The VM as the view sees it: no home path or other identifiers.
export function forView(vm) {
  const {home, ...shown} = vm;
  return shown;
}

// Read Parallels' state: version, VMs with their config, snapshots where supported.
// `state` is `ready`, `missing` (no prlctl: not installed, or an edition without it) or `error`.
export async function readParallels({bin, exec = (args, options) => run(bin, args, options), infoCache = new Map()} = {}) {
  if (!bin) return {state: 'missing', version: '', vms: []};
  const [version, list] = await Promise.all([exec(['--version']).then(parseVersion, () => ''), exec(LIST_ARGS).then(parseList)]);
  const vms = await Promise.all(list.map(async row => {
    // Config changes rarely; re-read it when the state changes or every minute.
    const cached = infoCache.get(row.uuid);
    let info = cached?.info;
    if (!cached || cached.status !== row.status || Date.now() - cached.at > 60000) {
      info = await exec(['list', '-i', row.uuid, '--json']).then(parseInfo).catch(() => cached?.info ?? null);
      infoCache.set(row.uuid, {info, status: row.status, at: Date.now()});
    }
    return {...(info || {os: 'Unknown OS', kind: 'pvm', tools: {state: 'unknown', version: ''}, startup: {}, security: {}, home: ''}), ...row};
  }));
  for (const uuid of infoCache.keys()) if (!list.some(row => row.uuid === uuid)) infoCache.delete(uuid);
  return {state: 'ready', version, vms};
}

export async function readSnapshots(exec, uuid) {
  if (!isUuid(uuid)) return [];
  return parseSnapshots(await exec(['snapshot-list', bare(uuid), '-j']));
}
