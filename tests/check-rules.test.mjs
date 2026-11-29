import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDiff, check, caseCollisions } from '../scripts/check-rules.mjs';

// A `git diff -U0` of one file with the given removed and added lines.
function diff(file, removed = [], added = [], { deleted = false } = {}) {
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    deleted ? '+++ /dev/null' : `+++ b/${file}`,
    `@@ -1,${removed.length} +1,${added.length} @@`,
    ...removed.map(l => '-' + l),
    ...added.map(l => '+' + l),
  ].join('\n');
}
const rules = (text, messages) => check(parseDiff(text), messages).map(f => f.rule);

test('the diff parser counts hunk lines, so a removed "-- x" line is not a header', () => {
  const parsed = parseDiff(diff('ui/a.js', ['-- old', 'x'], ['++ new']));
  assert.deepEqual(parsed.removed.map(r => r.line), ['-- old', 'x']);
  assert.deepEqual(parsed.added.map(a => [a.file, a.line]), [['ui/a.js', '++ new']]);
  assert.deepEqual(parsed.files, ['ui/a.js']);
  const gone = parseDiff(diff('src-tauri/src/vault.rs', ['fn verify() {}'], [], { deleted: true }));
  assert.deepEqual(gone.removed, [{ file: 'src-tauri/src/vault.rs', line: 'fn verify() {}' }]);
});

test('the review\'s bug classes are caught on the lines that add them', () => {
  assert.deepEqual(rules(diff('ui/slack.js', [], ['row.innerHTML = message.text;'])), ['html-sink']);
  assert.deepEqual(rules(diff('ui/dashboard.js', [], ['frame.sandbox = "allow-scripts allow-same-origin";'])), ['same-origin-frame']);
  assert.deepEqual(rules(diff('widgets/packages/docker/collector/collect.mjs', [], ["execSync(`docker logs ${name}`);"])), ['shell']);
  assert.deepEqual(rules(diff('widgets/packages/docker/collector/collect.mjs', [], ["import { exec } from 'node:child_process';"])), ['shell']);
  assert.deepEqual(rules(diff('src-tauri/src/general.rs', [], ['Command::new("sh").arg("-c").arg(cmd)'])), ['shell']);
  assert.deepEqual(rules(diff('src-tauri/src/general.rs', [], ['Command::new("osascript").args(["-e", &format!("tell app {name}")])'])), ['osascript-data']);
  assert.deepEqual(rules(diff('widgets/packages/emby/collector/capture.mjs', [], ['const agent = new Agent({rejectUnauthorized: false});'])), ['tls-off']);
  assert.deepEqual(rules(diff('README.md', [], ['token: ghp_abcdefghijklmnopqrstuvwxyz0123456789'])), ['secret']);
  assert.deepEqual(rules(diff('src-tauri/src/slack.rs', [], ['crate::log(&format!("slack token {token}"));'])), ['secret-log']);
  assert.deepEqual(rules(diff('widgets/example/view.js', [], ["const r = await fetch('https://api.example.com');"])), ['view-network']);
  assert.deepEqual(rules(diff('widgets/packages/emby/view/widget.js', [], ['new WebSocket(url);'])), ['view-network']);
  assert.deepEqual(rules(diff('widgets/example/connector.js', [], ["await fetch(url);"])), [], 'a connector may fetch');
  assert.deepEqual(rules(diff('ui/editor.js', [], ["if(kind==='markets')main.append(x);"])), ['per-kind-case']);
  assert.deepEqual(rules(diff('ui/editor.js', [], ["if(s.kind==='empty')continue;"])), [], 'empty is a slot state, not a widget kind');
});

test('warnings are reported but do not fail', () => {
  const found = check(parseDiff(diff('src-tauri/src/voice.rs', [], ['let (tx, rx) = channel::<Job>();'])));
  assert.deepEqual(found.map(f => [f.rule, f.level]), [['unbounded-queue', 'warn']]);
});

test('a line opts out with a reason, on its own line or the one above', () => {
  assert.deepEqual(rules(diff('ui/spotify.js', [], ["b.innerHTML = icon('play'); // rules-allow: html-sink static icon"])), []);
  assert.deepEqual(rules(diff('ui/spotify.js', [], ['// rules-allow: html-sink static icon markup', "b.innerHTML = icon('play');"])), []);
  assert.deepEqual(rules(diff('ui/spotify.js', [], ["b.innerHTML = x; // rules-allow: html-sink"])), ['html-sink'], 'a reason is required');
  assert.deepEqual(rules(diff('ui/spotify.js', [], ["b.innerHTML = x; // rules-allow: shell nope"])), ['html-sink'], 'the rule must match');
});

test('removing a trust-boundary guard needs a reason', () => {
  const removedHeader = diff('src-tauri/src/package_connector.rs',
    ['    matches!(lower.as_str(), "authorization" | "accept-encoding") || forbidden_header_extra(name)'], ['    true']);
  assert.ok(rules(removedHeader).includes('guard-removed'));
  assert.ok(!rules(removedHeader, ['fix: x\n\nRules-Allow: guard-removed moved to forbidden_header below']).includes('guard-removed'));
  // A guard reformatted in place is still there.
  const moved = diff('ui/package-bridge.js', ['if (!onScreen(entry)) return;'], ['if (!onScreen(entry))', '  return;', '// test change']);
  assert.ok(!rules(moved).includes('guard-removed'));
  assert.ok(!rules(diff('ui/spotify.js', ['if (!onScreen(x)) return;'], [])).includes('guard-removed'), 'only boundary files');
});

test('boundary changes need tests, package rule changes need docs, plugins stay out', () => {
  const rust = diff('src-tauri/src/package_connector.rs', [], ['    let x = 1;']);
  assert.deepEqual(rules(rust), ['boundary-tests']);
  assert.deepEqual(rules(rust + '\n' + diff('src-tauri/src/package_stream.rs', [], ['    #[test]', '    fn refuses() {}'])), []);
  assert.deepEqual(rules(rust, ['fix: x\n\nRules-Allow: boundary-tests comment-only change']), []);

  const bridge = diff('ui/package-bridge.js', [], ['  // a comment']);
  assert.deepEqual(rules(bridge), ['bridge-tests']);
  assert.deepEqual(rules(bridge + '\n' + diff('tests/package-bridge.test.mjs', [], ['test()'])), []);

  const manifest = diff('src-tauri/package-core/src/manifest.rs', [], ['    #[test]', '    fn new_field() {}']);
  assert.deepEqual(rules(manifest), ['docs-with-rules']);
  assert.deepEqual(rules(manifest + '\n' + diff('widgets/README.md', [], ['- **`newField`** does a thing.'])), []);

  assert.deepEqual(rules(diff('widgets/packages/frigate/widget.json', [], ['  "id": "plugin.dashledge.frigate",'])), ['no-plugin-here']);
});

test('whole-change rules and removed guards only warn; the reviewer judges them', () => {
  const levels = text => check(parseDiff(text)).map(f => [f.rule, f.level]);
  assert.deepEqual(levels(diff('src-tauri/src/package_connector.rs', [], ['    let x = 1;'])), [['boundary-tests', 'warn']]);
  assert.deepEqual(levels(diff('ui/package-bridge.js', [], ['  // a comment'])), [['bridge-tests', 'warn']]);
  assert.deepEqual(levels(diff('src-tauri/package-core/src/manifest.rs', [], ['    #[test]'])), [['docs-with-rules', 'warn']]);
  assert.deepEqual(levels(diff('ui/package-bridge.js', ['if (!onScreen(entry)) return;'], ['return;']).concat('\n', diff('tests/a.test.mjs', [], ['x']))),
    [['guard-removed', 'warn']]);
  // Building a plugin here, and the line rules, still fail.
  assert.deepEqual(levels(diff('widgets/packages/x/widget.json', [], ['  "id": "plugin.dashledge.x",'])), [['no-plugin-here', 'error']]);
  assert.deepEqual(levels(diff('ui/slack.js', [], ['row.innerHTML = text;'])), [['html-sink', 'error']]);
});

test('bundled files that differ only in case are found', () => {
  assert.deepEqual(caseCollisions(['widgets/a/App.js', 'widgets/a/app.js', 'widgets/a/b.js']), [['widgets/a/App.js', 'widgets/a/app.js']]);
  assert.deepEqual(caseCollisions(['widgets/a/x.js', 'widgets/b/x.js']), []);
});
