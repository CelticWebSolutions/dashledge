import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const ui = name => readFile(new URL(`../ui/${name}`, import.meta.url), 'utf8');

async function guard(selection = '') {
  let handler;
  const window = {addEventListener: (type, fn) => { if (type === 'contextmenu') handler = fn; }, getSelection: () => selection};
  vm.runInNewContext(await ui('context-menu.js'), {window});
  return target => { let prevented = false; handler({target, preventDefault: () => { prevented = true; }}); return prevented; };
}

// A stand-in element: `closest` matches the selectors it was given.
const element = (matches = {}) => ({closest: selector => {
  for (const [key, value] of Object.entries(matches)) if (selector.includes(key)) return value;
  return null;
}});

test('a right-click shows no browser menu on the app’s pages', async () => {
  const prevented = await guard();
  assert.equal(prevented(element()), true, 'blank space');
  assert.equal(prevented(null), true, 'no element');
  assert.equal(prevented(element({input: {type: 'checkbox'}})), true, 'a checkbox has no text to copy');
});

test('text fields and selected text keep their menu, for copy and paste', async () => {
  const prevented = await guard();
  assert.equal(prevented(element({input: {type: 'text'}})), false);
  assert.equal(prevented(element({input: {type: 'password'}})), false);
  assert.equal(prevented(element({textarea: {}})), false);
  assert.equal(prevented(element({input: {type: ''}})), false, 'an input with no type is text');
  assert.equal((await guard('  a hostname  '))(element()), false, 'selected text');
});

test('every window the user sees loads the guard before its own script', async () => {
  for (const [page, script] of [['edge', 'preview'], ['preview', 'preview'], ['desktop', 'desktop'], ['settings', 'editor'], ['update', 'update']]) {
    const html = await ui(`${page}.html`);
    const at = html.indexOf('<script src="context-menu.js"></script>');
    assert.ok(at > 0, `${page}.html loads context-menu.js`);
    assert.ok(at < html.indexOf(`src="${script}.js"`), `${page}.html loads it before ${script}.js`);
  }
});
