import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Dashledge speaks on the Mac, Windows and Linux (kokoro.rs `available`), so Voice is in
// Settings everywhere. Settings reads the system from the webview at load, so this checks
// the source rather than one system's run.
test('Settings has Voice on every system, and says so where no speech engine is made for it', async () => {
  const editor = await readFile(new URL('../ui/editor.js', import.meta.url), 'utf8');
  assert.match(editor, /const tabAlias=\{General:'Display',About:'Updates'\};/, 'Voice is never sent elsewhere');
  assert.match(editor, /const macTabs=\[\['Display','Display & touch'\],\['Appearance','Appearance'\],\['Voice','Voice'\]\];/);
  assert.match(editor, /if\(!natural\.available&&!ready\)\{/, 'no Download where the engine isn’t made');
  const voiceTab = editor.slice(editor.indexOf('function voiceTab(){'), editor.indexOf('let cleanupTab;'));
  assert.doesNotMatch(voiceTab, /this Mac|your Mac’s volume'/, 'the Voice page names this computer off the Mac');
});
