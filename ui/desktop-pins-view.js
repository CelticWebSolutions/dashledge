// Settings › Desktop: what the pins
// (src-tauri/src/desktop_pins.rs) look like as columns of Desktops, rows and
// thumbnails. Pure, so it can be tested without Settings.
import {desktopTarget} from './desktop-host.js';
import {onMac} from './platform.js';

export const EVERY = 'every';
// Off the Mac there are no Spaces to choose: every pin is on the desktop, so the
// functions below take `mac` (this system, by default) and say less there.

// Starting sizes, as a share of the size a page or section has on the Edge's canvas.
export const SIZES = [['small', 1 / 3, 'Small'], ['medium', 1 / 2, 'Medium'], ['large', 2 / 3, 'Large']];
const MIN = 120;

// The Desktops a pin can go on: every Space macOS lists, except the Edge's own.
// `spaces` is desktop_pins().spaces (null when macOS doesn't let Dashledge read them).
export function desktops(spaces, monitors = [], edge = null) {
  const list = (spaces?.spaces || []).filter(s => s.display !== edge);
  const several = new Set(list.map(s => s.display)).size > 1;
  return list.map(s => {
    const monitor = monitors.find(m => m.id === s.display);
    const displayName = monitor?.name || (s.display === 'Main' ? 'All displays' : 'Disconnected display');
    return {key: s.key, display: s.display, displayName, index: s.index, current: s.key === spaces.active,
      label: 'Desktop ' + s.index, long: 'Desktop ' + s.index + (several ? ' on ' + displayName : '')};
  });
}

// The pinned page's name and, for a section, its widget's title.
export function pinName(pin, config, titleOf = k => k) {
  const page = config.pages.find(p => p.id === pin.page);
  const slot = pin.slot ? page?.slots.find(s => s.id === pin.slot) : null;
  if (!page || (pin.slot && (!slot || slot.kind === 'empty')) || pin.orphaned)
    return {title: pin.slot ? 'Removed widget' : 'Removed page', page: page?.name || '', widget: !!pin.slot, missing: true};
  return {title: slot ? titleOf(slot.kind) : page.name, page: page.name, widget: !!slot, missing: false};
}

export function whereText(pin, list, mac = onMac) {
  if (pin.spaces === EVERY) return mac ? 'Every Space' : '';
  const chosen = list.filter(d => pin.spaces.only.includes(d.key));
  if (!chosen.length) return 'No Space yet';
  const oneDisplay = new Set(chosen.map(d => d.display)).size === 1;
  if (oneDisplay && chosen.length > 1) return 'Desktops ' + chosen.map(d => d.index).join(', ') + (chosen[0].long !== chosen[0].label ? ' on ' + chosen[0].displayName : '');
  return chosen.map(d => d.long).join(', ');
}

export function subtitle(pin, config, titleOf, list, mac = onMac) {
  const name = pinName(pin, config, titleOf);
  if (name.missing) return 'Removed from your layout';
  const where = whereText(pin, list, mac);
  return (name.widget ? name.page + ' page' : 'Whole page') + (where ? ' · ' + where : '');
}

// One column per Desktop, then Every Space, then any pin left with no Space. Off the
// Mac, the one column is the desktop.
export function columns(pins, list, mac = onMac) {
  const out = list.map(d => ({key: d.key, label: d.label, sub: d.current ? 'This Space' : d.displayName, current: d.current, display: d.display,
    pins: pins.filter(p => p.spaces !== EVERY && p.spaces.only.includes(d.key))}));
  out.push({key: EVERY, label: mac ? 'Every Space' : 'Your desktop', sub: mac ? 'Follows you' : '', current: false, display: null, pins: pins.filter(p => p.spaces === EVERY)});
  const homeless = pins.filter(p => p.spaces !== EVERY && !p.spaces.only.some(k => list.some(d => d.key === k)));
  if (homeless.length) out.push({key: '', label: 'No Space', sub: 'Choose Spaces again', current: false, display: null, pins: homeless});
  return out;
}

// Where each pin sits on one Space, as fractions of its display, for a thumbnail.
export function thumbBoxes(pins, key, monitor) {
  if (!monitor) return [];
  const out = [];
  for (const pin of pins) {
    const f = pin.frames?.[pin.spaces === EVERY ? EVERY : key];
    if (!f || (f.display && f.display !== monitor.id)) continue;
    const box = {x: (f.x - monitor.x) / monitor.width, y: (f.y - monitor.y) / monitor.height, w: f.w / monitor.width, h: f.h / monitor.height};
    const clamp = v => Math.max(0, Math.min(1, v));
    out.push({id: pin.id, page: !pin.slot, x: clamp(box.x), y: clamp(box.y), w: Math.min(box.w, 1 - clamp(box.x)), h: Math.min(box.h, 1 - clamp(box.y))});
  }
  return out;
}

export function badgeText(pins, list, mac = onMac) {
  if (!pins.length) return 'Nothing pinned';
  if (!mac) return pins.length + ' pinned';
  const used = new Set();
  for (const p of pins) {
    if (p.spaces === EVERY) used.add(EVERY);
    else for (const k of p.spaces.only) if (list.some(d => d.key === k)) used.add(k);
  }
  const spaces = used.has(EVERY) ? 'Every Space' : used.size === 1 ? '1 Space' : used.size + ' Spaces';
  return pins.length + ' pinned · ' + spaces;
}

// The window size a new pin starts at: its Edge canvas, scaled, at least 120 points.
export function startSize(config, choice, share, vertical = false) {
  const target = desktopTarget({page: choice.page, slot: choice.slot || ''}, config, vertical);
  const [w, h] = target.canvas || [1920, 540];
  const scale = Math.max(share, MIN / w, MIN / h);
  return [Math.round(w * scale), Math.round(h * scale)];
}

// Everything that can be pinned: each widget in a section, and each page.
export function pinChoices(config, titleOf = k => k) {
  const widgets = [], pages = [];
  for (const page of config.pages) {
    pages.push({page: page.id, slot: '', label: page.name});
    for (const s of page.slots) if (s.kind !== 'empty') widgets.push({page: page.id, slot: s.id, label: titleOf(s.kind) + ' · ' + page.name + ' page'});
  }
  return {widgets, pages};
}

// For Pages & layouts: where this page, or a section on it, is pinned.
export function pagePinned(page, pins, list, mac = onMac) {
  const mine = pins.filter(p => p.page === page.id && !p.orphaned);
  if (!mine.length) return '';
  const whole = mine.find(p => !p.slot);
  const where = whole && whereText(whole, list, mac);
  if (whole) return 'On the desktop' + (where ? ' · ' + where : '');
  return mine.length === 1 ? '1 widget on the desktop' : mine.length + ' widgets on the desktop';
}

// The edit Settings sends to desktop_pin_save.
export function pinEdit({id = null, page, slot = '', every, keys, above, size}) {
  return {id, page, slot: slot || null, spaces: every ? EVERY : {only: keys}, layer: above ? 'above' : 'behind', size};
}

// The "+ Add" picker of one Desktop column (`key`, or EVERY): every widget, grouped by
// its page, then every whole page. Each says whether it's already on this Desktop.
export function addChoices(config, pins, key, titleOf = k => k) {
  const state = (page, slot) => {
    const pin = pins.find(p => p.page === page && (p.slot || '') === slot && !p.orphaned);
    if (!pin) return {state: 'new', pin: null};
    if (pin.spaces === EVERY) return {state: key === EVERY ? 'added' : 'everywhere', pin};
    return {state: key !== EVERY && pin.spaces.only.includes(key) ? 'added' : 'elsewhere', pin};
  };
  const groups = [];
  for (const page of config.pages) {
    const items = page.slots.filter(s => s.kind !== 'empty')
      .map(s => ({page: page.id, slot: s.id, label: titleOf(s.kind), kind: s.kind, ...state(page.id, s.id)}));
    if (items.length) groups.push({title: page.name + ' page', items});
  }
  groups.push({title: 'Whole pages', items: config.pages.map(p => ({page: p.id, slot: '', label: p.name, kind: '', ...state(p.id, '')}))});
  return groups;
}

// The edit that puts a choice on one Desktop (or every Space): a new pin, or the
// existing pin of that widget with this Desktop added, never a second copy.
export function addToSpace(choice, key, size) {
  const pin = choice.pin;
  if (!pin) return pinEdit({page: choice.page, slot: choice.slot, every: key === EVERY, keys: key === EVERY ? [] : [key], above: false, size});
  const every = key === EVERY || pin.spaces === EVERY;
  const keys = every ? [] : [...new Set([...pin.spaces.only, key])];
  return pinEdit({id: pin.id, page: pin.page, slot: pin.slot, every, keys, above: pin.layer === 'above', size: pin.size});
}

// The edit (or removal) that takes a pin off one Desktop column.
export function removeFromSpace(pin, key) {
  if (key === EVERY || pin.spaces === EVERY || pin.spaces.only.length < 2 || !pin.spaces.only.includes(key)) return {remove: pin.id};
  return {remove: pin.id, space: key};
}
