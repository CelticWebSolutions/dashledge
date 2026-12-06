import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const packages = readFileSync(new URL('../.github/workflows/packages.yml', import.meta.url), 'utf8');

// The cache restores src-tauri/target with the last run's installers in it. After a version
// bump, `ls bundle/nsis/*.exe` found 0.38.0's and 0.39.0's, and the contents checks failed.
test('each package job clears the cached bundle folder before it builds', () => {
  const builds = packages.match(/^ {6}- run: .*npx tauri build$/gm) ?? [];
  assert.equal(builds.length, 2);
  for (const line of builds) assert.match(line, /rm -rf src-tauri\/target\/release\/bundle && npx tauri build/);
});
