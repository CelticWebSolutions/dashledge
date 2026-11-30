import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const fixture = name => readFile(new URL('./fixtures/parallels/' + name, import.meta.url), 'utf8');
const prlctl = await import('../widgets/packages/parallels/collector/prlctl.mjs');

const WIN = '11111111-1111-4111-8111-111111111111', MAC = '22222222-2222-4222-8222-222222222222';

test('prlctl is found in the app bundle first, and missing when neither copy exists', async () => {
  const [app, linked] = prlctl.CANDIDATES;
  assert.match(app, /^\/Applications\/Parallels Desktop\.app\/Contents\/MacOS\/prlctl$/);
  assert.equal(await prlctl.findPrlctl(prlctl.CANDIDATES, async path => path === linked), linked);
  assert.equal(await prlctl.findPrlctl(prlctl.CANDIDATES, async () => true), app);
  assert.equal(await prlctl.findPrlctl(prlctl.CANDIDATES, async () => false), null);
});

test('the VM list keeps the UUID, name, state and guest IP', async () => {
  const vms = prlctl.parseList(await fixture('list.json'));
  assert.deepEqual(vms, [
    {uuid: WIN, name: 'Windows 11', status: 'suspended', ip: null},
    {uuid: MAC, name: 'Ember CI Mac', status: 'suspended', ip: null},
  ]);
  const running = prlctl.parseList(JSON.stringify([{uuid: '{' + WIN.toUpperCase() + '}', status: 'running', ip_configured: '192.0.2.42', name: '-rf\u0007 Lab'},
    {uuid: 'not-a-uuid', status: 'running', name: 'x'}, {uuid: MAC, status: 'weird', ip_configured: '-', name: ''}]));
  assert.deepEqual(running, [
    {uuid: WIN, name: '-rf Lab', status: 'running', ip: '192.0.2.42'},
    {uuid: MAC, name: 'Virtual machine', status: 'unknown', ip: null},
  ]);
  assert.deepEqual(prlctl.parseList(''), []);
  assert.throws(() => prlctl.parseList('<html>'), {code: 'parse'});
});

test('VM config keeps what the view shows and nothing that identifies the Mac', async () => {
  const win = prlctl.parseInfo(await fixture('info-11111111.json'));
  assert.deepEqual(prlctl.forView(win), {
    uuid: WIN, name: 'Windows 11', status: 'suspended', os: 'Windows 11', kind: 'pvm', cpus: 4, memoryMB: 8192, diskMB: 262144,
    network: 'bridged', tools: {state: 'outdated', version: '27.0.3'},
    startup: {autostart: false, onWindowClose: 'suspend', pauseIdle: true}, security: {encrypted: false, tpm: true},
  });
  assert.match(win.home, /Windows 11\.pvm\/$/, 'host.mjs needs the bundle path');
  const mac = prlctl.parseInfo(await fixture('info-22222222.json'));
  assert.equal(mac.kind, 'macvm');
  assert.equal(mac.os, 'macOS');
  assert.equal(mac.memoryMB, 32768);
  assert.equal(mac.network, 'shared');
  assert.deepEqual(mac.tools, {state: 'installed', version: '27.1.0'});
  const shown = JSON.stringify([prlctl.forView(win), prlctl.forView(mac)]);
  for (const secret of ['/Users/', '001C42', 'Shared', 'SMBIOS', 'config.pvs']) assert.ok(!shown.includes(secret), secret);
});

test('snapshots: empty output is none, and odd entries are dropped', () => {
  assert.deepEqual(prlctl.parseSnapshots(''), []);
  assert.deepEqual(prlctl.parseSnapshots('\n'), []);
  const id = '33333333-3333-4333-8333-333333333333', child = '44444444-4444-4444-8444-444444444444';
  assert.deepEqual(prlctl.parseSnapshots(JSON.stringify({
    ['{' + id + '}']: {name: 'Clean install', date: '2026-10-02 14:10:00', current: false, parent: ''},
    ['{' + child + '}']: {name: 'Before update', date: '2026-11-18 09:42:00', current: true, parent: '{' + id + '}'},
    '--kill': {name: 'nope'},
  })), [
    {id, name: 'Clean install', date: '2026-10-02 14:10:00', current: false, parent: null},
    {id: child, name: 'Before update', date: '2026-11-18 09:42:00', current: true, parent: id},
  ]);
});

test('the version comes from prlctl --version', () => {
  assert.equal(prlctl.parseVersion('prlctl version 27.1.0 (58756)\n'), '27.1.0');
  assert.equal(prlctl.parseVersion('garbage'), '');
});

test('reading Parallels: missing CLI, a full read, cached config and fixed-text errors', async () => {
  assert.deepEqual(await prlctl.readParallels({bin: null}), {state: 'missing', version: '', vms: []});
  const list = await fixture('list.json'), infos = {[WIN]: await fixture('info-11111111.json'), [MAC]: await fixture('info-22222222.json')};
  const seen = [];
  const exec = async args => {
    seen.push(args.join(' '));
    if (args[0] === '--version') return 'prlctl version 27.1.0 (58756)';
    if (args[0] === 'list' && args[1] === '-a') return list;
    if (args[0] === 'list' && args[1] === '-i') return infos[args[2]];
    throw new Error('unexpected ' + args);
  };
  const infoCache = new Map();
  const first = await prlctl.readParallels({exec, infoCache, bin: 'prlctl'});
  assert.equal(first.state, 'ready');
  assert.equal(first.version, '27.1.0');
  assert.deepEqual(first.vms.map(vm => [vm.name, vm.status, vm.kind, vm.cpus]), [['Windows 11', 'suspended', 'pvm', 4], ['Ember CI Mac', 'suspended', 'macvm', 4]]);
  const reads = seen.filter(s => s.startsWith('list -i')).length;
  await prlctl.readParallels({exec, infoCache, bin: 'prlctl'});
  assert.equal(seen.filter(s => s.startsWith('list -i')).length, reads, 'config is cached while the state holds');

  // A failed child reports fixed text, with prlctl's own words kept only in `detail`.
  const failing = (error, stdout = '', stderr = '') => (bin, args, options, done) => { setImmediate(() => done(error, stdout, stderr)); return {kill() {}}; };
  await assert.rejects(prlctl.run('prlctl', ['list'], {spawn: failing(Object.assign(new Error('x'), {code: 1}), '', 'Failed to get VM config: /Users/me/secret')}),
    error => error.message === 'Parallels refused the request' && error.detail.includes('Failed'));
  await assert.rejects(prlctl.run('prlctl', ['list'], {spawn: failing(Object.assign(new Error('x'), {killed: true, signal: 'SIGKILL'}))}),
    {message: 'Parallels didn’t answer in time', code: 'timeout'});
  assert.equal(await prlctl.run('prlctl', ['list'], {spawn: failing(null, 'ok')}), 'ok');
});

test('prlctl runs from an argument list with a timeout and a clean environment', async () => {
  let call;
  const spawn = (bin, args, options, done) => { call = {bin, args, options}; setImmediate(() => done(null, '')); return {kill() {}}; };
  await prlctl.run('/Applications/Parallels Desktop.app/Contents/MacOS/prlctl', ['list', '-i', WIN, '--json'], {spawn, timeout: 3000});
  assert.deepEqual(call.args, ['list', '-i', WIN, '--json']);
  assert.equal(call.options.timeout, 3000);
  assert.equal(call.options.killSignal, 'SIGKILL');
  assert.equal(call.options.shell, undefined);
  assert.deepEqual(Object.keys(call.options.env), ['PATH', 'LANG']);
});
