import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {chmodSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const helper = new URL('../scripts/remote-ref.sh', import.meta.url).pathname;

// Run `remote_ref` against a fake git that fails `failures` times, then prints `reply`.
function lookup(failures, reply, ...refs) {
  const dir = mkdtempSync(join(tmpdir(), 'remote-ref-'));
  const git = join(dir, 'git');
  writeFileSync(join(dir, 'count'), '0');
  writeFileSync(git, `#!/bin/bash
n=$(( $(cat "${dir}/count") + 1 )); echo "$n" > "${dir}/count"
echo "$*" >> "${dir}/args"
if (( n <= ${failures} )); then echo "fatal: unable to access" >&2; exit 128; fi
printf '%b' ${JSON.stringify(reply)}
`);
  chmodSync(git, 0o755);
  const script = `set -euo pipefail; source "${helper}"; value="$(remote_ref "$@")"; printf '[%s]' "$value"`;
  const run = spawnSync('bash', ['-c', script, 'test', ...refs], {
    env: {...process.env, PATH: dir + ':' + process.env.PATH, REMOTE_REF_WAIT: '0'}, encoding: 'utf8'});
  return {status: run.status, out: run.stdout, err: run.stderr, calls: Number(readFileSync(join(dir, 'count'), 'utf8')),
    args: readFileSync(join(dir, 'args'), 'utf8').trim().split('\n')};
}

test('a remote lookup prints the commit the ref names', () => {
  const run = lookup(0, 'abc123\\trefs/heads/main\\n', 'refs/heads/main');
  assert.deepEqual([run.status, run.out, run.calls], [0, '[abc123]', 1]);
  assert.equal(run.args[0], 'ls-remote origin refs/heads/main');
});

test('a missing ref prints nothing', () => {
  assert.deepEqual([lookup(0, '', 'refs/tags/v9.9.9').out, lookup(0, '', 'refs/tags/v9.9.9').status], ['[]', 0]);
});

test('an annotated tag reads as the commit it points at', () => {
  const run = lookup(0, 'tagobj\\trefs/tags/v1.0.0\\ncommit1\\trefs/tags/v1.0.0^{}\\n', 'refs/tags/v1.0.0', 'refs/tags/v1.0.0^{}');
  assert.equal(run.out, '[commit1]');
});

test('a dropped network is tried again instead of reading as a change', () => {
  const run = lookup(2, 'abc123\\trefs/heads/main\\n', 'refs/heads/main');
  assert.deepEqual([run.status, run.out, run.calls], [0, '[abc123]', 3]);
});

test('a lookup that keeps failing stops the release with a reason', () => {
  const run = lookup(99, '', 'refs/heads/main');
  assert.notEqual(run.status, 0);
  assert.equal(run.out, '', 'the caller never compares an empty answer');
  assert.equal(run.calls, 4);
  assert.match(run.err, /Couldn't reach GitHub to read refs\/heads\/main\. Nothing was published/);
});

test('the release script reads origin only through remote_ref', () => {
  const script = readFileSync(new URL('../scripts/release-mac.sh', import.meta.url), 'utf8');
  assert.ok(script.includes('source "$root/scripts/remote-ref.sh"'));
  assert.ok(!/git ls-remote/.test(script), 'a bare ls-remote reads a network failure as an answer');
  execFileSync('bash', ['-n', new URL('../scripts/release-mac.sh', import.meta.url).pathname]);
});
