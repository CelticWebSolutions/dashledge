import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Dashledge speaks only on the Mac for now (kokoro.rs AVAILABLE). Settings reads the system
// from the webview at load, so this checks the source rather than one system's run.
test('off the Mac, Settings has no Voice tab and its route opens Display', async () => {
  const editor = await readFile(new URL('../ui/editor.js', import.meta.url), 'utf8');
  assert.match(editor, /const tabAlias=\{General:'Display',About:'Updates',\.\.\.\(onMac\?\{\}:\{Voice:'Display'\}\)\};/);
  assert.match(editor, /const macTabs=\[\['Display','Display & touch'\],\['Appearance','Appearance'\],\.\.\.\(onMac\?\[\['Voice','Voice'\]\]:\[\]\)\];/);
  assert.match(editor, /function go\(next\)\{tab=tabAlias\[next\]\|\|next;/, 'every route goes through the alias');
});
