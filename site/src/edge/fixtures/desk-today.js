// The Today page: Reminders (package widget, through the `reminders` capability), Mac
// Shortcuts (built-in kind 'shortcuts') and the clock. Reminders answers reminders_read,
// _complete, _create and _changes in the shapes src-tauri/reminders.m encodes; Shortcuts
// answers mac_shortcuts_list and mac_shortcut_run like src-tauri/src/mac_shortcuts.rs.
import {page, slot} from '../layout.js';

// ---- Reminders ----
const pad = n => String(n).padStart(2, '0');
const dayKey = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const plusDays = n => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return dayKey(d); };
// A time later today (h hours from now, on the quarter hour), or 21:45 at the latest.
function laterToday(hours) {
  const d = new Date(Date.now() + hours * 3600000);
  if (dayKey(d) !== dayKey(new Date())) return '23:30';
  const m = Math.min(23 * 60 + 30, Math.ceil((d.getHours() * 60 + d.getMinutes()) / 15) * 15);
  return pad(Math.floor(m / 60)) + ':' + pad(m % 60);
}

const lists = [
  {id: 'desk-rl-today', title: 'Personal', color: '#FF9F0A', account: 'iCloud', writable: true},
  {id: 'desk-rl-work', title: 'Work', color: '#0A84FF', account: 'iCloud', writable: true},
  {id: 'desk-rl-shop', title: 'Groceries', color: '#30D158', account: 'iCloud', writable: true},
];
let serial = 0;
const id = () => 'desk-rem-' + (++serial).toString(36).padStart(4, '0');
function reminder(listId, title, extra = {}) {
  const item = {id: id(), title, listId, priority: 0, completed: false, ...extra};
  if (item.due && item.dueTime) {
    const [y, m, d] = item.due.split('-').map(Number), [h, min] = item.dueTime.split(':').map(Number);
    item.dueAt = +new Date(y, m - 1, d, h, min);
  }
  return item;
}
const doneAgo = minutes => ({completed: true, completedAt: new Date(Date.now() - minutes * 60000).toISOString()});
const items = [
  reminder('desk-rl-today', 'Call the vet about Juniper’s checkup', {due: plusDays(0), dueTime: laterToday(1), priority: 1}),
  reminder('desk-rl-today', 'Return library books', {due: plusDays(-1)}),
  reminder('desk-rl-today', 'Book flights for the offsite', {due: plusDays(1), dueTime: '10:00', notes: 'Aisle seat, before 9 AM'}),
  reminder('desk-rl-today', 'Water the fiddle-leaf fig', {due: plusDays(2)}),
  reminder('desk-rl-today', 'Renew passport', {priority: 9}),
  reminder('desk-rl-today', 'Stretch after the long run', {...doneAgo(95)}),
  reminder('desk-rl-work', 'Send launch deck to Priya', {due: plusDays(0), dueTime: laterToday(0.5), priority: 5}),
  reminder('desk-rl-work', 'Review motion study v3', {due: plusDays(0), dueTime: laterToday(3)}),
  reminder('desk-rl-work', 'Draft Q1 roadmap notes', {due: plusDays(3), dueTime: '09:00'}),
  reminder('desk-rl-work', 'Expense the Halcyon dinner', {notes: 'Receipt is in the Studio folder'}),
  reminder('desk-rl-work', 'Answer Dana’s Market Watch question', {...doneAgo(40)}),
  reminder('desk-rl-shop', 'Oat milk', {}),
  reminder('desk-rl-shop', 'Sourdough loaf', {}),
  reminder('desk-rl-shop', 'Lemons ×4', {}),
  reminder('desk-rl-shop', 'Coffee beans · Ethiopia Guji', {priority: 9}),
  reminder('desk-rl-shop', 'Basil', {...doneAgo(180)}),
];
let revision = 1;
const find = rid => items.find(i => i.id === rid);

// Dashledge's voice for spoken reminders: on, natural voices installed.
let voice = {enabled: true, muted: false, lead: 5, quiet: true, quietStart: 22 * 60, quietEnd: 7 * 60, volume: 0.8, voice: ''};
const voices = [{id: 'kokoro:Bella', name: 'Bella', accent: 'US', best: true}, {id: 'kokoro:Emma', name: 'Emma', accent: 'UK'},
  {id: 'kokoro:Michael', name: 'Michael', accent: 'US'}];

// ---- Shortcuts ----
const library = [
  ['1d6c2f0e-7a41-4b8e-9c3a-2f5d8e1b7a10', 'Focus for an hour'],
  ['2b7d3e1f-8b52-4c9f-ad4b-3e6f9f2c8b21', 'Studio lights warm'],
  ['3c8e4f20-9c63-4daf-be5c-4f70a03d9c32', 'Start the coffee'],
  ['4d9f5031-ad74-4eb0-8f6d-5081b14ead43', 'Log a glass of water'],
  ['5ea06142-be85-4fc1-9a7e-6192c25fbe54', 'Leaving the studio'],
  ['6fb17253-cf96-40d2-ab8f-72a3d360cf65', 'Night mode'],
  ['70c28364-d0a7-41e3-bc90-83b4e471d076', 'Share my ETA'],
  ['81d39475-e1b8-42f4-8da1-94c5f582e187', 'Clean up Downloads'],
  ['92e4a586-f2c9-4305-9eb2-a5d60693f298', 'Play the focus playlist'],
].map(([sid, name]) => ({id: sid, name}));
const running = new Set();
const pins = [
  {id: library[0].id, name: library[0].name, color: 'Iris', symbol: 'clock'},
  {id: library[1].id, name: library[1].name, color: 'Amber', symbol: 'display'},
  {id: library[2].id, name: library[2].name, color: 'Rose', symbol: 'power'},
  {id: library[4].id, name: library[4].name, color: 'Lagoon', symbol: 'network'},
];

export const handlers = {
  reminders_read() {
    return {permission: 'allowed', lists, defaultList: lists[0].id, items};
  },
  reminders_changes() { return revision; },
  reminders_complete({id: rid, completed}) {
    const item = find(rid);
    if (!item) throw new Error('That reminder no longer exists.');
    item.completed = !!completed;
    if (completed) item.completedAt = new Date().toISOString(); else delete item.completedAt;
    revision++;
    return {ok: true, item};
  },
  reminders_create({title, list, due, time, priority}) {
    const clean = String(title || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300);
    if (!clean) throw new Error('Type a reminder first.');
    if (time && !due) throw new Error('Choose a day for that time.');
    const listId = list && lists.some(l => l.id === list) ? list : lists[0].id;
    const item = reminder(listId, clean, {...(due ? {due} : {}), ...(due && time ? {dueTime: time} : {}), priority: priority || 0});
    items.push(item);
    revision++;
    return {ok: true, item};
  },
  reminders_privacy() { return null; },
  voice_settings() {
    return {settings: voice, voices, natural: {status: {state: 'ready'}, sizeMb: 330}, sample: 'Time to stretch your legs.'};
  },
  voice_update({patch}) { voice = {...voice, ...(patch || {})}; return voice; },
  voice_test() { return new Promise(r => setTimeout(() => r(null), 1200)); },

  mac_shortcuts_list() { return library; },
  // A run takes a moment, then finishes.
  async mac_shortcut_run({id: sid}) {
    if (!library.some(s => s.id === sid)) throw new Error('The shortcut couldn’t be found.');
    if (running.has(sid)) throw new Error('This shortcut is already running.');
    running.add(sid);
    try { await new Promise(r => setTimeout(r, 1400 + Math.random() * 1200)); }
    finally { running.delete(sid); }
    return null;
  },
};

export const pages = [page('today', 'Today', 'Featured', [
  slot('desk-rem', 'reminders', {packageSettings: {lists: ['*'], finished: true, group: 'lists'}}),
  slot('desk-sc', 'shortcuts', {shortcutPins: pins}),
  slot('desk-clock', 'clock'),
], 52)];
