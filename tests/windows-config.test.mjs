import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const read = async name => JSON.parse(await readFile(new URL('../src-tauri/' + name, import.meta.url), 'utf8'));

// Tauri merges tauri.windows.conf.json over tauri.conf.json on Windows. WebView2 serves
// the audio scheme as http://dashledge-audio.localhost (package_audio::BASE), so only
// media-src may differ; everything else stays the Mac's policy.
test('the Windows CSP differs from the main one only in where audio comes from', async () => {
  const main = (await read('tauri.conf.json')).app.security.csp;
  const windows = await read('tauri.windows.conf.json');
  assert.deepEqual(Object.keys(windows.app), ['security']);
  assert.deepEqual(Object.keys(windows.app.security), ['csp']);
  const directives = csp => Object.fromEntries(csp.split(';').map(d => d.trim()).filter(Boolean).map(d => [d.split(' ')[0], d]));
  const a = directives(main), b = directives(windows.app.security.csp);
  assert.deepEqual(Object.keys(b), Object.keys(a));
  for (const name of Object.keys(a)) if (name !== 'media-src') assert.equal(b[name], a[name], name);
  assert.equal(a['media-src'], "media-src 'self' dashledge-audio:");
  assert.equal(b['media-src'], "media-src 'self' http://dashledge-audio.localhost");
});
