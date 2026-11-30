import test from 'node:test';
import assert from 'node:assert/strict';
import {dismissMenus} from '../ui/menus.js';

// A small stand-in for the Settings document: nodes with parents, tags and classes,
// enough for closest/contains/querySelectorAll on the menu selector.
function node(tag, parent = null, props = {}) {
  const n = {tag, parent, children: [], focused: false, ...props,
    contains(other) { for (let x = other; x; x = x.parent) if (x === n) return true; return false; },
    closest(selector) {
      const wanted = selector.split(',').map(s => s.trim());
      for (let x = n; x; x = x.parent) if (wanted.some(w => matches(x, w))) return x;
      return null;
    },
    querySelector(selector) { return all(n).find(x => x !== n && matches(x, selector)) || null; },
    focus() { n.focused = true; },
  };
  parent?.children.push(n);
  return n;
}
function all(root) { return [root, ...root.children.flatMap(all)]; }
function matches(n, selector) {
  if (selector === 'details[data-menu]') return n.tag === 'details' && n.menu;
  if (selector === 'a[href]') return n.tag === 'a' && n.href;
  return n.tag === selector;
}
function settings() {
  const listeners = {};
  const body = node('body');
  const doc = {
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    querySelectorAll: () => all(body).filter(n => matches(n, 'details[data-menu]')),
  };
  const menu = (label) => {
    const details = node('details', body, {menu: true, open: false});
    const summary = node('summary', details);
    const item = node('button', details);
    return {details, summary, item, label};
  };
  const fire = (type, target, extra = {}) => {
    const event = {type, target, defaultPrevented: false, preventDefault() { event.defaultPrevented = true; }, ...extra};
    for (const fn of listeners[type] || []) fn(event);
    return event;
  };
  dismissMenus(doc);
  return {body, menu, fire, inline: node('details', body, {menu: false, open: true}), elsewhere: node('button', body)};
}

test('a press outside an open menu closes it', () => {
  const s = settings(), options = s.menu('Page options');
  options.details.open = true;
  s.fire('pointerdown', s.elsewhere);
  assert.equal(options.details.open, false);
});

test('a press inside the menu or on its own summary leaves it to the summary', () => {
  const s = settings(), options = s.menu('Page options');
  options.details.open = true;
  s.fire('pointerdown', options.summary);
  assert.equal(options.details.open, true, 'the summary toggles it on click, as before');
  s.fire('pointerdown', options.item);
  assert.equal(options.details.open, true);
});

test('opening one menu closes the other', () => {
  const s = settings(), first = s.menu('Connection A'), second = s.menu('Connection B');
  first.details.open = true;
  s.fire('pointerdown', second.summary);
  assert.equal(first.details.open, false);
});

test('choosing an item closes its menu', () => {
  const s = settings(), options = s.menu('Page options');
  options.details.open = true;
  s.fire('click', options.item);
  assert.equal(options.details.open, false);
});

test('Escape closes the open menu and returns focus to its summary', () => {
  const s = settings(), options = s.menu('Page options');
  options.details.open = true;
  const event = s.fire('keydown', s.elsewhere, {key: 'Escape'});
  assert.equal(options.details.open, false);
  assert.equal(options.summary.focused, true);
  assert.equal(event.defaultPrevented, true);
});

test('Escape with no menu open is left alone, and inline disclosures are never closed', () => {
  const s = settings();
  const event = s.fire('keydown', s.elsewhere, {key: 'Escape'});
  assert.equal(event.defaultPrevented, false, 'a dialog still gets its Escape');
  s.fire('pointerdown', s.elsewhere);
  assert.equal(s.inline.open, true, 'only details marked data-menu are menus');
});
