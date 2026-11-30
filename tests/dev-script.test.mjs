import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// `tauri dev` without a devUrl serves ui/ from its own HTTP dev server. Tauri calls
// `on_web_resource_request` (widget_host::serve) only for the tauri:// protocol, so
// every package frame then renders white. --no-dev-server keeps the dev app on
// tauri://localhost, the same origin and handler as the release build.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const conf = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));

test('npm run dev serves the UI over tauri://, so widget_host::serve runs', () => {
  assert.match(pkg.scripts.dev, /^tauri dev\b/);
  assert.match(pkg.scripts.dev, /\s--no-dev-server(\s|$)/);
  assert.equal(conf.build.devUrl, undefined, 'a devUrl would move the dev app off tauri://localhost');
});

// The CLI resolves watch folders from src-tauri/, so the repository's ui/ is ../ui.
test('npm run dev rebuilds when ui/ changes', () => {
  assert.match(pkg.scripts.dev, /--additional-watch-folders \.\.\/ui(\s|$)/);
});
