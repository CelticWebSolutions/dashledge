import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const packages = readFileSync(new URL('../.github/workflows/packages.yml', import.meta.url), 'utf8');

// The cache restores src-tauri/target with the last run's installers in it. After a version
// bump, `ls bundle/nsis/*.exe` found 0.38.0's and 0.39.0's, and the contents checks failed.
test('each package job clears the cached bundle folder before it builds', () => {
  const steps = packages.match(/rm -rf src-tauri\/target\/release\/bundle\n[^]*?- run: npx tauri build\n/g) ?? [];
  assert.equal(steps.length, 2);
});

// Under Git's bash on Windows, GNU tar comes first on the PATH and reads "D:\…" as host "D",
// so prepare-widget-runtime.mjs can't unpack Node. The build keeps the default shell.
test('the build step keeps the default shell', () => {
  for (const m of packages.matchAll(/- run: npx tauri build\n(.*)\n/g)) assert.doesNotMatch(m[1], /shell:/);
  assert.equal([...packages.matchAll(/- run: npx tauri build\n/g)].length, 2);
});
