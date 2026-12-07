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
  // The voice's player (speech_player.rs) links ALSA, so the app needs it to start.
  assert.ok(rpm.depends.includes('libasound.so.2()(64bit)'));
  assert.deepEqual(deb.depends, ['libasound2'], 'libasound2t64 provides it on Ubuntu 24.04 and Debian 13');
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

// Windows on Arm gets its own installer, built natively so it carries the Arm Node: an
// emulated toolchain would package x64 Node.exe without failing. The update check takes the
// name the attach job gives it (general::release_asset), and winget gets both installers.
test('an Arm Windows installer is built natively, checked and attached beside the x64 one', () => {
  assert.match(packages, /\{name: Package \(Windows\), runner: windows-2025, arch: x64, machine: '8664', rust: x86_64-pc-windows-msvc, node: x64\}/);
  assert.match(packages, /\{name: Package \(Windows Arm\), runner: windows-11-arm, arch: arm64, machine: AA64, rust: aarch64-pc-windows-msvc, node: arm64\}/);
  assert.match(packages, /grep -qx 'host: \$\{\{ matrix\.rust \}\}' rustc\.txt/);
  assert.match(packages, /test "\$\(node -p process\.arch\)" = '\$\{\{ matrix\.node \}\}'/);
  assert.match(packages, /'src-tauri\\target\\release\\edge-starter\.exe', 'src-tauri\\runtime\\node\.exe'/);
  assert.match(packages, /Dashledge_\$\{version\}_\$\{\{ matrix\.arch \}\}-setup\.exe/);
  assert.match(packages, /name: dashledge-windows-\$\{\{ matrix\.arch \}\}-unsigned/);
  assert.match(packages, /take "Dashledge_\$\{version\}_arm64-setup\.exe" "Dashledge-\$\{TAG\}-windows-arm64-setup\.exe"/);
  assert.match(packages, /Dashledge-\$\{TAG\}-windows-arm64-setup\.exe" \\\n\s+--release-notes-url/);
  const general = readFileSync(new URL('../src-tauri/src/general.rs', import.meta.url), 'utf8');
  assert.match(general, /format!\("Dashledge-\{tag\}-windows-arm64-setup\.exe"\)/);
});

// Linux on Arm gets its own AppImage, .deb and .rpm, built natively so each carries the Arm
// Node: an x64 package can't run on Arm Linux, so an Arm copy is offered only these
// (general::release_asset), under the names the attach job gives them.
test('Arm Linux packages are built natively, checked and attached beside the x64 ones', () => {
  assert.match(packages, /\{name: Package \(Linux\), runner: ubuntu-24\.04, arch: x64, deb: amd64, rpm: x86_64, appimage: amd64, elf: x86-64, rust: x86_64-unknown-linux-gnu, node: x64\}/);
  assert.match(packages, /\{name: Package \(Linux Arm\), runner: ubuntu-24\.04-arm, arch: arm64, deb: arm64, rpm: aarch64, appimage: aarch64, elf: aarch64, rust: aarch64-unknown-linux-gnu, node: arm64\}/);
  assert.equal([...packages.matchAll(/grep -qx 'host: \$\{\{ matrix\.rust \}\}' rustc\.txt/g)].length, 2, 'both jobs check the toolchain is native');
  assert.match(packages, /file src-tauri\/target\/release\/edge-starter src-tauri\/runtime\/node/);
  assert.match(packages, /grep -c 'ELF 64-bit\.\*\$\{\{ matrix\.elf \}\}' elf\.txt\)" = 2/);
  assert.match(packages, /name: dashledge-linux-\$\{\{ matrix\.arch \}\}-unsigned/);
  for (const [built, asset] of [['Dashledge_${version}_aarch64.AppImage', 'linux-arm64.AppImage'], ['Dashledge_${version}_arm64.deb', 'linux-arm64.deb'], ['Dashledge-${version}-1.aarch64.rpm', 'linux-arm64.rpm']]) {
    assert.ok(packages.includes(`take "${built}" "Dashledge-\${TAG}-${asset}"`), asset);
  }
  const general = readFileSync(new URL('../src-tauri/src/general.rs', import.meta.url), 'utf8');
  for (const kind of ['AppImage', 'deb', 'rpm']) assert.ok(general.includes(`format!("Dashledge-{tag}-linux-{arch}.${kind}")`), kind);
});
