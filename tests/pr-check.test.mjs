import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  checkPullRequest, checkTitle, checkBody, checkedTypes, TYPES, BREAKING_LABEL,
} from '../.github/scripts/check-pr.mjs';

const template = readFileSync(new URL('../.github/pull_request_template.md', import.meta.url), 'utf8');

function body({ tick = 'fix', summary, tested } = {}) {
  let text = template;
  if (tick) text = text.replace(`- [ ] \`${tick}\``, `- [x] \`${tick}\``);
  text = text.replace('## Summary\n', `## Summary\n\n${summary ?? 'Spotify kept an old queue after a refresh. It now reloads the queue with the playback state.'}\n`);
  text = text.replace('## How it was tested\n', `## How it was tested\n\n${tested ?? 'npm test; refreshed a live Spotify tile on the Edge and in a compact placement.'}\n`);
  return text;
}

test('a well-formed PR passes and gets its type label', () => {
  const r = checkPullRequest({ title: 'fix(spotify): keep the queue after a refresh', body: body() });
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
  assert.deepEqual(r.labels, ['type: fix']);
});

test('every template type maps to a label', () => {
  for (const key of Object.keys(TYPES)) {
    const r = checkPullRequest({ title: `${key}(settings): a clear description of it`, body: body({ tick: key }) });
    assert.equal(r.ok, true, `${key}: ${r.errors.join(' | ')}`);
    assert.deepEqual(r.labels, [TYPES[key].label]);
  }
});

test('a breaking change adds the breaking label', () => {
  const r = checkPullRequest({ title: 'feat(packages)!: require minAppVersion in manifests', body: body({ tick: 'feat' }) });
  assert.equal(r.ok, true, r.errors.join(' | '));
  assert.deepEqual(r.labels, ['type: feature', BREAKING_LABEL]);
});

test('the scope is optional', () => {
  assert.deepEqual(checkTitle('chore: bump tauri to the latest patch').errors, []);
});

test('titles without a type, or with an unknown one, fail', () => {
  assert.equal(checkTitle('Spotify: keep the queue after a refresh').errors.length, 1);
  assert.match(checkTitle('feature(spotify): keep the queue after a refresh').errors[0], /isn't a PR type/);
  assert.equal(checkTitle('').errors.length, 1);
});

test('vague, long, punctuated and WIP titles fail', () => {
  assert.match(checkTitle('fix: update').errors.join(), /Say what the change does/);
  assert.match(checkTitle('chore(site): changes').errors.join(), /Say what the change does/);
  assert.match(checkTitle(`feat: ${'a very long description '.repeat(5)}`).errors.join(), /Shorten the title/);
  assert.match(checkTitle('fix(settings): keep colors after cancel.').errors.join(), /period/);
  assert.match(checkTitle('feat(spotify): WIP queue from search').errors.join(), /WIP/);
  assert.match(checkTitle('feat(Spotify UI): queue from search page').errors.join(), /scope/);
});

test('an empty template or empty body fails', () => {
  const empty = checkBody(template);
  assert.ok(empty.errors.some((e) => /summary/i.test(e)));
  assert.ok(empty.errors.some((e) => /How it was tested/.test(e)));
  assert.ok(empty.errors.some((e) => /Tick one box/.test(e)));
  const none = checkBody('');
  assert.equal(none.errors.length, 3);
  assert.equal(checkBody(null).errors.length, 3);
});

test('template comments do not count as content', () => {
  const r = checkBody(body({ summary: '<!-- I will write this later, promise, it is long enough to count -->' }));
  assert.ok(r.errors.some((e) => /summary/.test(e)));
});

test('short summaries and testing notes fail', () => {
  assert.ok(checkBody(body({ summary: 'Fixes it.' })).errors.some((e) => /summary/.test(e)));
  assert.ok(checkBody(body({ tested: 'yes' })).errors.some((e) => /How it was tested/.test(e)));
});

test('exactly one type box must be ticked', () => {
  const two = body({ tick: 'fix' }).replace('- [ ] `docs`', '- [X] `docs`');
  assert.ok(checkBody(two).errors.some((e) => /only one box/.test(e)));
  assert.ok(checkBody(body({ tick: null })).errors.some((e) => /Tick one box/.test(e)));
  assert.deepEqual(checkedTypes('- [x] `perf`: Performance\n* [X] `chore`\n- [ ] `fix`'), ['perf', 'chore']);
  assert.ok(checkBody(body({ tick: null }).replace('## Type\n', '## Type\n- [x] `style`: Style\n')).errors.some((e) => /isn't one of the template's types/.test(e)));
});

test('the title type must match the ticked box', () => {
  const r = checkPullRequest({ title: 'feat(spotify): queue a track from search', body: body({ tick: 'fix' }) });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /Make them match/.test(e)));
  assert.deepEqual(r.labels, []);
});

test('CRLF bodies from the web editor parse', () => {
  const r = checkPullRequest({ title: 'docs(packages): explain the stream capability', body: body({ tick: 'docs' }).replace(/\n/g, '\r\n') });
  assert.equal(r.ok, true, r.errors.join(' | '));
});
