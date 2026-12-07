// Web pages on the Edge: the dashboard side of the `webview` capability.
//
// A package that declares `webview` asks for its page with `Dashledge.webview.show()`.
// Dashledge lays a native web view (`src-tauri/src/web_view.rs`) over the view's frame and
// loads the address the user typed in the placement's setting that the manifest's
// `webview.address` names. The view never picks or sees the page.
//
// A native view covers the dashboard, so this module shows one only while its frame is on
// the displayed page of the Edge window and nothing should be on top of it: no sheet, the
// page selector or another dialog. Off the Edge (the preview, desktop pins) the view gets
// {shown: false, reason: 'edge'} and shows the address instead.
//
// Touches over a page come here from `ui/touch.js` (`window.__webviewAt`): a tap clicks
// and may open the touch keyboard for the field it focused, a vertical swipe scrolls the
// page, a horizontal one still turns Dashledge's page. A double tap hands swipes to what was
// tapped (a map pans, a chart selects) until a single tap, another double tap or 4 idle seconds.
import {invoke} from './common.js';

const DOUBLE_TAP_MS = 350, DOUBLE_TAP_SLOP = 30, DIRECT_IDLE_MS = 4000;
const views = new Map(); // bridge entry → {insets, zoom, state, ...}
let lastSent = '', sending = false, again = false, unsupported = false, timer = 0;
// What to do with the text field a tap focused in a page: the bridge opens the keyboard.
let fieldHandler = null;
export const onField = handler => { fieldHandler = handler; };

// The Edge window's own page holds the dashboard in a frame; the preview and desktop pins don't.
function onEdge() {
  try { return !!window.parent?.document?.body?.classList.contains('edge-output'); } catch { return false; }
}
// Dashboard coordinates to the Edge window's, through the frame that holds the dashboard.
function toWindow(x, y) {
  const holder = window.frameElement;
  if (!holder || !holder.offsetWidth || !holder.offsetHeight) return [x, y];
  const r = holder.getBoundingClientRect();
  return [r.left + (x + holder.clientLeft) * r.width / holder.offsetWidth, r.top + (y + holder.clientTop) * r.height / holder.offsetHeight];
}
const covered = () => !!(document.querySelector('dialog[open]') ||
  (() => { try { return window.parent !== window && window.parent.document.querySelector('dialog[open]'); } catch { return false; } })());

// Clean insets a view asks for, in its own CSS pixels: how much of its frame to leave uncovered.
export function cleanInsets(value) {
  const v = value && typeof value === 'object' ? value : {};
  const side = key => Math.max(0, Math.min(4096, Number.isFinite(Number(v[key])) ? Math.round(Number(v[key])) : 0));
  return {top: side('top'), right: side('right'), bottom: side('bottom'), left: side('left')};
}
export const cleanZoom = value => {
  const zoom = Number(value);
  return Number.isFinite(zoom) && zoom > 0 ? Math.min(3, Math.max(0.25, zoom)) : 1;
};

// The page's rectangle in the Edge window, or null when it has no room.
export function placement(frameRect, frameSize, insets, map = (x, y) => [x, y]) {
  const sx = frameSize.width ? frameRect.width / frameSize.width : 1, sy = frameSize.height ? frameRect.height / frameSize.height : 1;
  const left = frameRect.left + insets.left * sx, top = frameRect.top + insets.top * sy;
  const right = frameRect.right - insets.right * sx, bottom = frameRect.bottom - insets.bottom * sy;
  if (right - left < 8 || bottom - top < 8) return null;
  const [x0, y0] = map(left, top), [x1, y1] = map(right, bottom);
  return {x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0), dashboard: {left, top, right, bottom}};
}

function setState(view, next) {
  const state = {shown: false, reason: '', direct: false, host: view.host || '', ...next};
  if (JSON.stringify(state) === JSON.stringify(view.state)) return;
  view.state = state;
  view.notify(state);
}

// The host a view may show for its page, as an address bar would read the setting.
export function pageHost(address) {
  const text = String(address ?? '').trim();
  if (!text) return '';
  try {
    const url = new URL(text.includes('://') ? text : 'https://' + text);
    return /^https?:$/.test(url.protocol) ? url.host : '';
  } catch { return ''; }
}

function wanted() {
  const list = [], edge = onEdge(), hide = covered();
  for (const [entry, view] of views) {
    const address = String(entry.settings?.[entry.webviewAddress] ?? '').trim();
    view.host = pageHost(address);
    view.rect = null;
    if (!address || !view.host) { setState(view, {reason: 'address'}); continue; }
    if (!edge) { setState(view, {reason: 'edge'}); continue; }
    if (unsupported) { setState(view, {reason: 'unsupported'}); continue; }
    const frame = entry.frame;
    if (hide || document.hidden || !frame.isConnected || frame.closest('[hidden]')) { setState(view, {reason: 'hidden', direct: view.state.direct}); continue; }
    const rect = frame.getBoundingClientRect();
    const fits = rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight;
    const placed = fits && placement(rect, {width: frame.offsetWidth, height: frame.offsetHeight}, view.insets, toWindow);
    if (!placed) { setState(view, {reason: 'hidden'}); continue; }
    view.rect = placed;
    list.push({entry, view, spec: {feed: entry.feed, viewer: entry.viewer, address, x: placed.x, y: placed.y, w: placed.w, h: placed.h, zoom: view.zoom}});
  }
  return list;
}

// Tell Rust which pages show where. Only one call runs at a time; the latest wins.
export async function sync() {
  if (sending) { again = true; return; }
  const list = wanted();
  const specs = list.map(item => item.spec);
  const key = JSON.stringify(specs);
  if (key === lastSent) { for (const {view} of list) setState(view, {shown: true, direct: view.state.direct}); return; }
  // Off the Edge, nothing was ever shown there to hide.
  if (!onEdge()) return;
  sending = true; again = false;
  try {
    const shown = await invoke('web_views_sync', {views: specs});
    lastSent = key;
    for (const {entry, view} of list) {
      const ok = Array.isArray(shown) && shown.includes(entry.feed + ':' + entry.viewer);
      setState(view, ok ? {shown: true, direct: view.state.direct} : {reason: 'hidden'});
    }
  } catch (error) {
    lastSent = '';
    if (/macOS and Windows/.test(String(error))) unsupported = true;
    for (const {view} of list) setState(view, {reason: unsupported ? 'unsupported' : 'hidden'});
  } finally {
    sending = false;
    if (again) queueMicrotask(sync);
  }
}
const soon = () => { cancelAnimationFrame(timer); timer = requestAnimationFrame(() => sync()); };

let watching = false;
function watch() {
  if (watching || typeof document === 'undefined') return;
  watching = true;
  // Pages hide with `hidden`, sheets open as dialogs: hide the native views at once.
  new MutationObserver(soon).observe(document.body, {subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'open', 'style', 'class']});
  try { if (window.parent !== window) new MutationObserver(soon).observe(window.parent.document.body, {subtree: true, childList: true, attributes: true, attributeFilter: ['open']}); } catch {}
  addEventListener('resize', soon);
  document.addEventListener('visibilitychange', soon);
  // Anything the observers miss, such as a frame that moved without a mutation.
  setInterval(() => { if (views.size) sync(); }, 750);
}

// Show the entry's page over its frame, leaving `insets` uncovered. Resolves with its state.
export async function show(entry, {insets, zoom} = {}, notify) {
  watch();
  let view = views.get(entry);
  if (!view) {
    view = {state: {shown: false, reason: '', direct: false, host: ''}, notify, host: '', insets: cleanInsets(insets), zoom: cleanZoom(zoom), lastTap: null, directTimer: 0};
    views.set(entry, view);
  }
  view.insets = cleanInsets(insets);
  view.zoom = cleanZoom(zoom);
  await sync();
  return {...view.state};
}
export async function hide(entry) {
  if (!views.delete(entry)) return false;
  await sync();
  return true;
}
// The widget closed: forget it. Rust closes its view as the feed closes.
export function forget(entry) {
  if (views.delete(entry)) soon();
}
export const isShown = entry => !!views.get(entry)?.state.shown;

// Controls a view runs: reload, back, forward, home and Escape.
export function control(entry, kind) {
  const input = kind === 'escape' ? {kind: 'key', key: 'Escape'} : {kind};
  return invoke('web_view_input', {feed: entry.feed, viewer: entry.viewer, input});
}

// ---- Touch ----

function direct(view, on) {
  clearTimeout(view.directTimer);
  if (on) view.directTimer = setTimeout(() => direct(view, false), DIRECT_IDLE_MS);
  if (view.state.direct !== on) setState(view, {...view.state, direct: on});
}

// The page under a dashboard point, as a touch target for `ui/touch.js`, or null.
export function at(x, y) {
  for (const [entry, view] of views) {
    const r = view.rect?.dashboard;
    if (!view.state.shown || !r || x < r.left || x >= r.right || y < r.top || y >= r.bottom) continue;
    return target(entry, view);
  }
  return null;
}

function target(entry, view) {
  const local = (x, y) => {
    const [wx, wy] = toWindow(x, y);
    return [Math.round((wx - view.rect.x) * 10) / 10, Math.round((wy - view.rect.y) * 10) / 10];
  };
  const send = input => invoke('web_view_input', {feed: entry.feed, viewer: entry.viewer, input});
  let dragging = false;
  return {
    entry,
    // Swipes belong to the page while a double tap handed them over.
    get direct() { return view.state.direct; },
    scroll(x, y, dx, dy) {
      const [px, py] = local(x, y);
      send({kind: 'scroll', x: px, y: py, dx: Math.round(dx * 10) / 10, dy: Math.round(dy * 10) / 10}).catch(() => {});
    },
    drag(phase, x, y) {
      if (phase === 'start') dragging = true;
      else if (!dragging) return;
      if (phase === 'end') dragging = false;
      direct(view, true);
      const [px, py] = local(x, y);
      send({kind: 'drag', phase, x: px, y: py}).catch(() => {});
    },
    // A tap clicks; a second tap close by hands swipes over instead of clicking again.
    async tap(x, y) {
      const now = Date.now(), last = view.lastTap;
      view.lastTap = {at: now, x, y};
      if (last && now - last.at < DOUBLE_TAP_MS && Math.hypot(x - last.x, y - last.y) < DOUBLE_TAP_SLOP) {
        view.lastTap = null;
        direct(view, !view.state.direct);
        return null;
      }
      if (view.state.direct) direct(view, false);
      const [px, py] = local(x, y);
      entry.frame.__lastTouch = Date.now();
      const field = await send({kind: 'tap', x: px, y: py}).catch(() => null);
      if (field) fieldHandler?.(entry, field);
      return field;
    },
  };
}

// Windows delivers a tap to the page natively; look for the field it focused afterwards.
// One touch can report more than once, and a quick tap has focused the field before a
// question asked at finger-down is answered, so the page is asked once the touches settle
// and its answer is compared with the field it reported last. The keyboard opens only when
// the focused field changed: one still focused from an earlier touch, or after a scroll,
// stays without a keyboard, and the bar's keyboard button opens it.
export function tappedNatively(x, y) {
  for (const [entry, view] of views) {
    const r = view.rect?.dashboard;
    if (!view.state.shown || !r || x < r.left || x >= r.right || y < r.top || y >= r.bottom) continue;
    entry.frame.__lastTouch = Date.now();
    clearTimeout(view.fieldTimer);
    view.fieldTimer = setTimeout(async () => {
      const field = await invoke('web_view_input', {feed: entry.feed, viewer: entry.viewer, input: {kind: 'field'}}).catch(() => null);
      const key = field ? JSON.stringify([field.origin, field.kind, field.label]) : '';
      const changed = key !== (view.fieldKey || '');
      view.fieldKey = key;
      if (field && changed && views.get(entry) === view) fieldHandler?.(entry, field);
    }, 300);
    return true;
  }
  return false;
}

if (typeof window !== 'undefined') {
  window.__webviewAt = at;
  window.__webviewTapped = tappedNatively;
}
