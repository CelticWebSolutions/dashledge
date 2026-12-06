import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseNotes, downloadSize, releaseDate} from '../ui/update-notes.js';
import {installCopy} from '../ui/update.js';

// Dashledge 0.26.0's notes, as GitHub generated them.
const generated = `## What's Changed
* docs(widgets): keep the author guides and dashledge.com/docs in lock step by @dgruhin-hrizn in https://github.com/dgruhin-hrizn/dashledge/pull/196
* feat(desktop): pin widgets and pages to the Mac desktop, per Space by @dgruhin-hrizn in https://github.com/dgruhin-hrizn/dashledge/pull/195
* fix(settings): show a move cursor on a Desktop preview's pins by @dgruhin-hrizn in https://github.com/dgruhin-hrizn/dashledge/pull/194
* chore(release): bump Dashledge to 0.26.0 by @dgruhin-hrizn in https://github.com/dgruhin-hrizn/dashledge/pull/197

## New Contributors
* @someone made their first contribution in https://github.com/dgruhin-hrizn/dashledge/pull/190

**Full Changelog**: https://github.com/dgruhin-hrizn/dashledge/compare/v0.25.1...v0.26.0`;

test('generated notes become plain changes grouped by kind, without authors, links or the version bump', () => {
  assert.deepEqual(parseNotes(generated), {
    paragraphs: [],
    groups: [
      {title: 'New', items: ['Pin widgets and pages to the Mac desktop, per Space']},
      {title: 'Fixed', items: ["Show a move cursor on a Desktop preview's pins"]},
      {title: 'Other changes', items: ['Keep the author guides and dashledge.com/docs in lock step']},
    ],
  });
});

test('handwritten notes keep their paragraphs and untyped bullets, as plain text', () => {
  const notes = parseNotes('Dashledge now **asks** before it updates.\n\n- Works with [Spotify](https://spotify.com) `again`\n* perf!: faster pages');
  assert.deepEqual(notes.paragraphs, ['Dashledge now asks before it updates.']);
  assert.deepEqual(notes.groups, [
    {title: 'Faster', items: ['Faster pages']},
    {title: 'Other changes', items: ['Works with Spotify again']},
  ]);
});

test('markup in notes stays text: the dialog never parses it as HTML', () => {
  const notes = parseNotes('* feat: <img src=x onerror=alert(1)> tile');
  assert.deepEqual(notes.groups[0].items, ['<img src=x onerror=alert(1)> tile']);
  const page = readFileSync(new URL('../ui/update.js', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /innerHTML|outerHTML|insertAdjacentHTML/);
});

test('empty or missing notes give nothing to list', () => {
  for (const empty of ['', null, undefined, '## What’s Changed\n\n**Full Changelog**: https://x']) {
    assert.deepEqual(parseNotes(empty), {groups: [], paragraphs: []});
  }
});

test('size and date read the way the dialog shows them', () => {
  assert.equal(downloadSize(48_123_456), '48 MB');
  assert.equal(downloadSize(200_000), '1 MB');
  assert.equal(downloadSize(0), '');
  assert.equal(releaseDate('2026-12-01'), 'December 1, 2026');
  assert.equal(releaseDate(''), '');
  assert.equal(releaseDate('yesterday'), '');
});

test('the automatic check offers the update in the dialog instead of installing it', () => {
  const rust = readFileSync(new URL('../src-tauri/src/updater.rs', import.meta.url), 'utf8');
  const check = rust.slice(rust.indexOf('fn check(automatic: bool)'), rust.indexOf('fn update_offer'));
  assert.match(check, /if !automatic \{\s*return install\(/, 'only Settings’ own button installs straight away');
  assert.match(check, /open_dialog\(\)/);
  const caps = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
  assert.ok(caps.windows.includes('update'), 'the dialog can call its commands');
});

test('only the Mac’s dialog says it installs and relaunches; elsewhere it opens the download page', () => {
  const mac = installCopy('macos');
  assert.equal(mac.button, 'Install and Relaunch');
  assert.match(mac.note, /quits Dashledge and opens the new version/);
  for (const os of ['windows', 'linux']) {
    const copy = installCopy(os);
    assert.equal(copy.button, 'Open Download Page', os);
    assert.match(copy.note, /download page opens/, os);
    assert.doesNotMatch(copy.note + copy.starting + copy.button, /quit|relaunch|reopen/i, os);
    assert.match(copy.starting, /download page/, os);
  }
  // updater.rs opens the release page off the Mac, which is what the dialog promises.
  const rust = readFileSync(new URL('../src-tauri/src/updater.rs', import.meta.url), 'utf8');
  assert.match(rust, /#\[cfg\(not\(target_os = "macos"\)\)\]\s*fn install\([^)]*\)[^{]*\{[^}]*open_link::open\(/);
});

test('the dialog words its button and note for this system before the offer arrives', () => {
  const page = readFileSync(new URL('../ui/update.js', import.meta.url), 'utf8');
  const start = page.slice(page.indexOf('if (globalThis.document)'));
  assert.ok(start.indexOf("$('update-install').textContent = copy.button") < start.indexOf("invoke('update_offer')"));
  assert.ok(start.indexOf("$('update-warning').textContent = copy.note") < start.indexOf("invoke('update_offer')"));
  assert.match(page, /import \{system\} from '\.\/platform\.js'/);
});
