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

// Fedora and openSUSE name their packages differently, so the .rpm needs its libraries by
// shared-object name, and it carries the same touch rule and scripts as the .deb.
test('the .rpm is built, checked and attached beside the .deb', () => {
  const linux = JSON.parse(readFileSync(new URL('../src-tauri/tauri.linux.conf.json', import.meta.url), 'utf8'));
  assert.deepEqual(linux.bundle.targets, ['appimage', 'deb', 'rpm']);
  const {deb, rpm} = linux.bundle.linux;
  assert.deepEqual(rpm.files, deb.files);
  assert.equal(rpm.postInstallScript, deb.postInstallScript);
  assert.equal(rpm.postRemoveScript, deb.postRemoveScript);
  for (const dep of rpm.depends) assert.match(dep, /^lib[\w.-]+\.so\.\d+\(\)\(64bit\)$/);
  assert.match(packages, /rpm -qlp "\$rpm"/);
  assert.match(packages, /bundle\/rpm\/\*\.rpm/);
  assert.match(packages, /take "Dashledge-\$\{version\}-1\.x86_64\.rpm" "Dashledge-\$\{TAG\}-linux-x64\.rpm"/);
});

// RPM runs the old package's %postun after the new one's %post on an upgrade, so the remove
// script must never take the touch rule away: it only reloads the rules.
test('the remove script only reloads udev rules', () => {
  const postrm = readFileSync(new URL('../src-tauri/linux/postrm.sh', import.meta.url), 'utf8');
  assert.doesNotMatch(postrm, /\brm\b|udevadm trigger/);
});
