import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

// A clean Windows has no Visual C++ Redistributable: without a static C runtime the app
// stops at launch asking for VCRUNTIME140.dll (seen on a fresh Windows 11 VM).
test('Windows builds link the C runtime in, and packaging checks it', () => {
  const config = read('src-tauri/.cargo/config.toml');
  assert.match(config, /\[target\.'cfg\(all\(windows, target_env = "msvc"\)\)'\]/);
  assert.match(config, /target-feature=\+crt-static/);
  const packages = read('.github/workflows/packages.yml');
  assert.match(packages, /dumpbin[\s\S]*\/dependents[\s\S]*vcruntime\|msvcp/);
});
