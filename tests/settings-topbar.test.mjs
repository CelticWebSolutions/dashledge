import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Off the Mac the last tab is "This computer", wider than "This Mac". At 1024 px the
// top bar's sides shrank below their content and the "need you" pill ran over that tab.
const css = await readFile(new URL('../ui/settings.css', import.meta.url), 'utf8');
const editor = await readFile(new URL('../ui/editor.js', import.meta.url), 'utf8');

test('the top bar keeps each side at least as wide as its content', () => {
  assert.match(css, /\.topbar \{display:grid;grid-template-columns:minmax\(min-content,1fr\) auto minmax\(min-content,1fr\);/);
  // The Edge's state cuts off instead of holding its side open.
  assert.match(css, /\.hardware-status \{[^}]*flex:1 1 0;contain:inline-size;/);
});

test('narrow windows drop the Edge\'s state, then the pill\'s label, keeping its count', () => {
  assert.match(css, /@media\(max-width:1240px\)\{\.hardware-status\{display:none\}\}/);
  assert.match(css, /@media\(max-width:1180px\)\{[^\n]*\.settings \.needs-pill \.needs-label\{display:none\}/);
  assert.match(css, /@media\(max-width:1180px\)\{\.settings \.needs-pill\{[^}]*min-width:44px/);
  assert.match(editor, /el\('span','needs-label',needs===1\?'needs you':'need you'\)/);
  // The count alone still reads in full to a screen reader.
  assert.match(editor, /pill\.setAttribute\('aria-label',needs\?'Overview, '\+needs/);
});
