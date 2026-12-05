import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// The ComfyUI custom node that shares job previews with observers is Python; run its tests.
test('ComfyUI observer node shares job messages only with observing sockets', t => {
  const dir = fileURLToPath(new URL('../integrations/comfyui-observer/', import.meta.url));
  const run = spawnSync('python3', ['-I', '-B', '-m', 'unittest', 'discover', '-s', dir], {encoding: 'utf8'});
  if (run.error?.code === 'ENOENT') return t.skip('python3 is not installed');
  assert.equal(run.status, 0, run.stderr);
});

// Each release attaches the node as dashledge-comfyui-observer.zip (.github/workflows/comfyui-observer.yml).
// Unzipped into custom_nodes it must leave exactly one folder, with the README and licence inside.
test('the observer ZIP holds one dashledge_observer folder with its README and LICENSE', t => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const out = join(mkdtempSync(join(tmpdir(), 'observer-zip-')), 'dashledge-comfyui-observer.zip');
  const pack = spawnSync(join(root, 'scripts/pack-comfyui-observer.sh'), [root, out], {encoding: 'utf8'});
  if (pack.error?.code === 'ENOENT') return t.skip('bash is not installed');
  assert.equal(pack.status, 0, pack.stderr);
  const list = spawnSync('unzip', ['-Z1', out], {encoding: 'utf8'});
  if (list.error?.code === 'ENOENT') return t.skip('unzip is not installed');
  const files = list.stdout.split('\n').filter(name => name && !name.endsWith('/')).sort();
  assert.deepEqual(files, [
    'dashledge_observer/LICENSE',
    'dashledge_observer/README.md',
    'dashledge_observer/__init__.py',
    'dashledge_observer/pyproject.toml',
  ]);
});

test('the ComfyUI widget links the observer download', () => {
  const manifest = JSON.parse(readFileSync(new URL('../widgets/packages/comfy/widget.json', import.meta.url), 'utf8'));
  const url = 'https://github.com/dgruhin-hrizn/dashledge/releases/latest/download/dashledge-comfyui-observer.zip';
  assert.deepEqual(manifest.sources.setup.link, {label: 'Download the Dashledge observer', url});
  const readme = readFileSync(new URL('../integrations/comfyui-observer/README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes(`[Download the Dashledge observer](${url})`));
  const workflow = readFileSync(new URL('../.github/workflows/comfyui-observer.yml', import.meta.url), 'utf8');
  assert.match(workflow, /ASSET: dashledge-comfyui-observer\.zip/);
});
