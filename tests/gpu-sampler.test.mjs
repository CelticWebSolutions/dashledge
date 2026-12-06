import test from 'node:test';
import assert from 'node:assert/strict';
import {parseNvidia, parseAmdSmi, parseRocm, parseXpu, parseIoreg, parseWindows, remoteSampler, localSampler, localProbes, isThisComputer, sshArgs, sshProgram, remote, probes, windowsCounters}
  from '../widgets/packages/_shared/gpu-sampler.mjs';

test('each GPU tool’s output becomes load readings', () => {
  assert.equal(parseNvidia('GPU-abc, NVIDIA RTX 4090, 87, 1000, 24564, 61, 310.5\n')[0].load, 87);
  assert.deepEqual(parseAmdSmi('[{"gpu":0,"usage":{"gfx_activity":{"value":42,"unit":"%"}}}]'), [{name: 'AMD GPU 0', load: 42}]);
  assert.deepEqual(parseRocm('{"card0":{"GPU use (%)":"17"},"system":{}}'), [{name: 'AMD GPU 0', load: 17}]);
  assert.deepEqual(parseXpu('{"device_id":0,"device_level":[{"metrics_type":"XPUM_STATS_GPU_UTILIZATION","value":33}]}'), [{name: 'Intel GPU 0', load: 33}]);
  assert.deepEqual(parseIoreg('"PerformanceStatistics" = {"Device Utilization %"=37,"Renderer Utilization %"=35}'), [{name: 'Apple GPU', load: 37}]);
  assert.deepEqual(parseIoreg('+-o AGXAcceleratorG15X\n {\n "PerformanceStatistics" = {"Device Utilization %"=12}\n "model" = "Apple M3 Ultra"\n "gpu-core-count" = 80\n }'),
    [{name: 'Apple GPU', load: 12, chip: 'Apple M3 Ultra', cores: 80}], 'the chip and its GPU cores ride along');
  assert.deepEqual(parseWindows('\r\n12.5\r\n'), [{name: 'GPU', load: 12.5}]);
  for (const [parse, junk] of [[parseNvidia, 'command not found'], [parseRocm, '{}'], [parseIoreg, 'nothing'], [parseWindows, 'error'],
    [parseAmdSmi, '[{"gpu":0,"usage":{"gfx_activity":{"value":150}}}]']])
    assert.throws(() => parse(junk));
});

test('the sampler finds the host’s tool once, then asks it first', async () => {
  const asked = [];
  const exec = async (target, key, command) => {
    asked.push(command.split(' ')[0]);
    if (command.startsWith('rocm-smi')) return '{"card0":{"GPU use (%)":"9"}}';
    throw Object.assign(Error('not found'), {stderr: 'command not found'});
  };
  const sample = remoteSampler(exec);
  assert.deepEqual(await sample('root@gpu.local'), {tool: 'rocm-smi', devices: [{name: 'AMD GPU 0', load: 9}]});
  assert.deepEqual(asked, ['nvidia-smi', 'amd-smi', 'rocm-smi']);
  asked.length = 0;
  await sample('root@gpu.local');
  assert.deepEqual(asked, ['rocm-smi']);
});

test('an unreachable host stops probing instead of trying every tool', async () => {
  let calls = 0;
  const sample = remoteSampler(async () => { calls++; throw Object.assign(Error('ssh'), {stderr: 'Permission denied (publickey)'}); });
  await assert.rejects(sample('root@gpu.local'));
  assert.equal(calls, 1);
  assert.equal(probes.length, 6);
});

test('local addresses and SSH options', () => {
  for (const host of ['localhost', '127.0.0.1', '::1', '[::1]', 'studio', 'studio.local']) assert.ok(isThisComputer(host, 'Studio.local'), host);
  assert.ok(!isThisComputer('worker.local', 'studio.local'));
  assert.ok(isThisComputer('desktop-gpu', 'DESKTOP-GPU'), 'a Windows computer name');
  const args = sshArgs('/tmp/s', 'me@gpu', '/Users/me/.ssh/id', 'nvidia-smi');
  assert.ok(args.includes('BatchMode=yes') && args.includes('StrictHostKeyChecking=yes') && args.at(-2) === 'me@gpu');
});

test('Windows uses its own ssh and opens a connection per reading', async () => {
  assert.equal(sshProgram('win32', {SystemRoot: 'C:\\WINDOWS'}), 'C:\\WINDOWS\\System32\\OpenSSH\\ssh.exe');
  assert.equal(sshProgram('linux'), '/usr/bin/ssh');
  assert.equal(sshProgram('darwin'), '/usr/bin/ssh');
  const windows = sshArgs('C:\\s', 'me@gpu', null, 'nvidia-smi', 'win32');
  assert.ok(!windows.some(a => /^Control/.test(a)), 'Windows OpenSSH has no connection sharing');
  assert.ok(windows.includes('BatchMode=yes') && windows.includes('StrictHostKeyChecking=yes') && windows.at(-2) === 'me@gpu');
  assert.ok(sshArgs('/s', 'me@gpu', null, 'x', 'linux').includes('ControlMaster=auto'));
  const calls = [];
  const run = remote('C:\\s', async (file, args) => { calls.push([file, args]); return {stdout: 'ok'}; }, 'win32');
  assert.equal(await run('me@gpu', null, 'nvidia-smi'), 'ok');
  assert.match(calls[0][0], /OpenSSH\\ssh\.exe$/);
  await assert.rejects(run('me@gpu; rm -rf /', null, 'x'), /Invalid SSH/);
});

test('this computer’s GPU is read with its own tools, from argument lists', async () => {
  for (const platform of ['darwin', 'linux', 'win32'])
    for (const {file, args} of localProbes(platform)) assert.ok(typeof file === 'string' && Array.isArray(args), file);
  assert.deepEqual(localProbes('freebsd'), []);
  const env = {SystemRoot: 'C:\\WINDOWS', ProgramFiles: 'D:\\Programs'};
  const windows = localProbes('win32', env);
  assert.deepEqual(windows.map(p => p.file), ['C:\\WINDOWS\\System32\\nvidia-smi.exe', 'D:\\Programs\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe',
    'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'], 'Windows never looks a tool up by bare name');
  assert.deepEqual(windows.at(-1).args, ['-NoProfile', '-NonInteractive', '-Command', windowsCounters]);

  const tried = [];
  const exec = async file => {
    tried.push(file.split('\\').pop());
    if (file.endsWith('powershell.exe')) return {stdout: '\r\n23\r\n'};
    throw Object.assign(Error('spawn ENOENT'), {code: 'ENOENT'});
  };
  const sample = localSampler('win32', exec, env);
  assert.deepEqual(await sample(), {tool: 'Windows counters', devices: [{name: 'GPU', load: 23}]});
  assert.deepEqual(tried, ['nvidia-smi.exe', 'nvidia-smi.exe', 'powershell.exe']);
  tried.length = 0;
  await sample();
  assert.deepEqual(tried, ['powershell.exe'], 'the tool that answered is asked first');

  const linux = localSampler('linux', async file => {
    if (file === 'nvidia-smi') return {stdout: 'GPU-abc, NVIDIA RTX 4090, 64, 1000, 24564, 61, 310.5\n'};
    throw Error('no');
  });
  assert.equal((await linux()).devices[0].load, 64);
  await assert.rejects(localSampler('linux', async () => { throw Error('ENOENT'); })(), /ENOENT/);
  await assert.rejects(localSampler('freebsd', async () => ({stdout: ''}))(), /No GPU tool/);
});
