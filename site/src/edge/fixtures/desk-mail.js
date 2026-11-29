// Mail & Calendar (built-in kind 'googledesk'): desk_calendar, desk_mail and desk_open,
// shaped like src-tauri/src/google_desk.rs, its EventKit snapshot and apple_mail.jxa.
// Everything is invented and placed relative to now, so the week always looks current.
import {page, slot} from '../layout.js';

// The widget shows the Apple Mail inbox only once the user picks Apple Mail.
try { localStorage.setItem('edge.desk.appleMail', 'on'); localStorage.removeItem('edge.desk.mailClient'); } catch {}

const MIN = 60000, HOUR = 60 * MIN;
const calendars = [
  {id: 'desk-cal-work', title: 'Work', account: 'Northwind Studio', accountId: 'desk-acct-work'},
  {id: 'desk-cal-team', title: 'Design Team', account: 'Northwind Studio', accountId: 'desk-acct-work'},
  {id: 'desk-cal-home', title: 'Home', account: 'iCloud', accountId: 'desk-acct-icloud'},
  {id: 'desk-cal-fam', title: 'Family', account: 'iCloud', accountId: 'desk-acct-icloud'},
];
const calName = Object.fromEntries(calendars.map(c => [c.id, c.title]));

const dayStart = (offset, now = new Date()) => { const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + offset); return d; };
const at = (offset, h, m = 0) => { const d = dayStart(offset); d.setHours(h, m); return d; };
const ymd = d => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
const roundUp = (t, step) => new Date(Math.ceil(t / step) * step);

function event(calendarId, summary, start, minutes, extra = {}) {
  return {calendarId, calendar: calName[calendarId], summary,
    start: {dateTime: start.toISOString()}, end: {dateTime: new Date(+start + minutes * MIN).toISOString()}, ...extra};
}
function allDay(calendarId, summary, offset, days = 1) {
  return {calendarId, calendar: calName[calendarId], summary, start: {date: ymd(dayStart(offset))}, end: {date: ymd(dayStart(offset + days))}};
}

function agenda() {
  const now = Date.now();
  // Today: the next meeting starts soon, whatever the hour, then a couple more.
  const next = roundUp(now + 22 * MIN, 5 * MIN);
  return [
    event('desk-cal-work', 'Product review · Edge launch', next, 45, {location: 'Studio B', meeting: 'https://meet.google.com/kdx-prma-tqe'}),
    event('desk-cal-team', '1:1 with Priya Ramanathan', new Date(+next + HOUR), 30, {location: 'Huddle room'}),
    event('desk-cal-team', 'Design crit: onboarding flow', new Date(+next + 2 * HOUR), 60, {meeting: 'https://zoom.us/j/4815162342'}),
    event('desk-cal-home', 'Pick up dry cleaning', new Date(+next + 4 * HOUR + 15 * MIN), 30, {location: 'Lakeview Cleaners'}),
    allDay('desk-cal-fam', 'Maya’s science fair', 1),
    event('desk-cal-work', 'Weekly planning', at(1, 9, 30), 45, {meeting: 'https://meet.google.com/qwe-ruty-pzm'}),
    event('desk-cal-team', 'Prototype walkthrough', at(1, 13), 60, {location: 'Studio A'}),
    event('desk-cal-home', 'Climbing gym with Theo', at(1, 18, 30), 90, {location: 'Granite Works'}),
    event('desk-cal-work', 'Quarterly roadmap sync', at(2, 10), 90, {meeting: 'https://teams.microsoft.com/l/meetup-join/desk-roadmap'}),
    event('desk-cal-team', 'Lunch & learn: motion design', at(2, 12, 15), 45, {location: 'Kitchen'}),
    event('desk-cal-work', 'Customer call · Halcyon Labs', at(3, 11), 30, {meeting: 'https://zoom.us/j/2718281828'}),
    event('desk-cal-fam', 'Dinner at Nonna’s', at(3, 19), 120, {location: '412 Alder St'}),
    allDay('desk-cal-work', 'Offsite · Lake Geneva', 4, 2),
    event('desk-cal-team', 'Retro & demo hour', at(4, 15), 60),
    event('desk-cal-home', 'Farmers market', at(5, 9), 90, {location: 'Logan Square'}),
    event('desk-cal-fam', 'Movie night', at(5, 19, 30), 150),
    event('desk-cal-home', 'Long run · lakefront', at(6, 8), 75),
  ];
}

// The inbox: received times are minutes before now, so it reads as a live morning.
const inbox = [
  ['m1', 'Priya Ramanathan <priya@northwind.studio>', 'Edge launch deck — final pass before review', 7, true],
  ['m2', 'Linear <notifications@linear.example>', 'NW-482 “Touch keyboard swallows Enter” moved to Done', 26, true],
  ['m3', 'Theo Marchetti <theo.marchetti@fastmail.example>', 'Climbing tomorrow? I booked the 6:30 slot', 48, true],
  ['m4', 'Halcyon Labs <hello@halcyonlabs.example>', 'Re: Pilot rollout for 40 desks', 95, false],
  ['m5', 'Juniper Bank <alerts@juniperbank.example>', 'Your November statement is ready', 160, false],
  ['m6', 'Ines Okafor <ines@northwind.studio>', 'Motion study v3 (with the softer easing)', 210, false],
  ['m7', 'Ravenna Ceramics <orders@ravenna.example>', 'Your order has shipped — arriving Thursday', 380, false],
  ['m8', 'Sam Whitlock <sam.whitlock@northwind.studio>', 'Offsite agenda + carpool sign-up', 26 * 60, false],
  ['m9', 'The Weekly Grid <digest@weeklygrid.example>', 'Issue 112: dashboards that disappear into the desk', 29 * 60, false],
  ['m10', 'Lakeview Cleaners <noreply@lakeviewcleaners.example>', 'Your order is ready for pickup', 31 * 60, false],
  ['m11', 'Dana Kowalczyk <dana.k@halcyonlabs.example>', 'Quick question about the Market Watch widget', 50 * 60, false],
  ['m12', 'Maya Okafor-Reyes <maya.or@school.example>', 'Science fair volunteer schedule', 54 * 60, false],
];
const opened = new Set();

export const handlers = {
  desk_calendar() {
    return {permission: 'allowed', calendars, items: agenda()};
  },
  desk_mail() {
    const now = Date.now();
    const items = inbox.map(([id, sender, subject, ago, unread]) => ({
      id, sender, subject, received: now - ago * MIN,
      unread: unread && !opened.has(id), link: 'message://%3C' + id + '@desk.example%3E'}));
    return {unread: items.filter(m => m.unread).length + 14, items};
  },
  // Opening a message marks it read for the next refresh; links and apps open nothing.
  desk_open({target}) {
    const m = /^message:\/\/%3C(m\d+)@/.exec(target || '');
    if (m) opened.add(m[1]);
    return null;
  },
};

export const pages = [page('desk', 'Mail & Calendar', 'One', [slot('desk-gd', 'googledesk')], 50)];
