import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// The ComfyUI custom node that shares job previews with observers is Python; run its tests.
test('ComfyUI observer node shares job messages only with observing sockets', t => {
  const dir = fileURLToPath(new URL('../integrations/comfyui-observer/', import.meta.url));
  const run = spawnSync('python3', ['-I', '-B', '-m', 'unittest', 'discover', '-s', dir], {encoding: 'utf8'});
  if (run.error?.code === 'ENOENT') return t.skip('python3 is not installed');
  assert.equal(run.status, 0, run.stderr);
});
