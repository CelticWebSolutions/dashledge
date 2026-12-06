import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Direct touch and Dock lock go through macOS (touch.rs, dock_lock.rs answer `unsupported` and
// `false` elsewhere). Settings reads the system from the webview at load, so this checks the
// Display tab's source for both branches.
const editor = await readFile(new URL('../ui/editor.js', import.meta.url), 'utf8');
const displayTab = editor.slice(editor.indexOf('function displayTab('), editor.indexOf('function appearanceTab('));

test('off the Mac, the Display tab leaves out the Dock and the macOS touch controls', () => {
  assert.ok(displayTab.length > 1000, 'found the Display tab');
  assert.match(displayTab, /cards\.append\(touch,\.\.\.\(onMac\?\[dock\]:\[\]\),preview\)/);
  assert.match(displayTab, /if\(onMac\)touch\.append\(cardHead\('Touch',touchBadge\),\s*line\('Direct touch'/);
  assert.match(displayTab, /if\(onMac\)\{\s*drawDock\(d\);\s*permission\.replaceChildren\(permissionRow\('Input Monitoring'/);
  assert.match(displayTab, /Tablet PC Settings/, 'Windows is told how to point its touchscreen at the Edge');
});

test('touch the system handles reads as such, not as a failure', () => {
  assert.match(editor, /if\(d\.touch\?\.state==='unsupported'\)return \['System touch','muted'\];/);
});

test('the Display tab names macOS only on the Mac', () => {
  const unguarded = displayTab.split('\n').filter(line => /'[^']*\bmacOS\b[^']*'/.test(line) && !/onMac/.test(line)
    && !/Input Monitoring|How macOS lets/.test(line));
  assert.deepEqual(unguarded, []);
});
