import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';

// Dashledge keeps its data in the local data folder: on Windows `%LOCALAPPDATA%`, not the
// roaming `%APPDATA%`, because the vault's key stays on this computer (keystore.rs). On the
// Mac and Linux the local and roaming folders are the same one.
function rust(dir) {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? rust(path) : path.endsWith('.rs') ? [path] : [];
  });
}

test('the app reads and writes its data in the local data folder', () => {
  const roaming = [];
  for (const file of rust(new URL('../src-tauri/src', import.meta.url).pathname)) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/\bapp_data_dir\(\)|\bapp_config_dir\(\)|\bdirs::(data|config)_dir\(\)/.test(line)) roaming.push(file + ':' + (i + 1));
    });
  }
  assert.deepEqual(roaming, [], 'use app_local_data_dir() or dirs::data_local_dir()');
});
