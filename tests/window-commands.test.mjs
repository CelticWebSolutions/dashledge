import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// A sync Tauri command runs on the main thread inside WebView2's message handler, and
// building a window there deadlocks on Windows: the call never returns and the new window
// stays blank. Every command that can build a window, directly or through
// `run_on_main_thread` (which runs inline on the main thread), must be async.
const commands = {
  'src-tauri/src/lib.rs': ['open_settings', 'set_edge_output', 'move_to_display'],
  'src-tauri/src/general.rs': ['open_preview'],
  'src-tauri/src/desktop_pins.rs': ['desktop_pin_save', 'desktop_pin_remove'],
  'src-tauri/src/package_audio.rs': ['package_audio_open', 'package_audio_control'],
};

test('commands that can build a window are async, so they don’t deadlock on Windows', async () => {
  for (const [file, names] of Object.entries(commands)) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const name of names) {
      const at = source.search(new RegExp(`\\bfn ${name}\\(`));
      assert.ok(at > 0, `${name} is in ${file}`);
      const head = source.slice(source.lastIndexOf('#[tauri::command]', at), at);
      assert.ok(head.startsWith('#[tauri::command]'), `${name} is a command`);
      assert.match(source.slice(at - 40, at), /async $/, `${name} in ${file} must be async`);
    }
  }
});

test('the window builders run only from async commands or the main loop', async () => {
  // The sync helpers that build windows aren't commands themselves.
  const lib = await readFile(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  for (const helper of ['show_settings', 'edge_output', 'ensure_main']) {
    const at = lib.search(new RegExp(`\\bfn ${helper}\\(`));
    assert.ok(at > 0, helper);
    assert.doesNotMatch(lib.slice(Math.max(0, at - 80), at), /#\[tauri::command\]\s*(pub(\(crate\))? )?$/, `${helper} is not a command`);
  }
});
