// The demo host. Dashledge's dashboard calls window.parent.__TAURI__.core.invoke for
// everything it needs from the Mac; here those calls get made-up answers instead, so the
// real dashboard and widget views run in any browser. Fixture modules add handlers.
import packages from './packages.js';
import {base} from './layout.js';
import fixtures from './fixtures/index.js';

const handlers = {
  list_packages: () => packages,
  // Settings › Appearance. The page's colour control changes the same stored setting the
  // app's Settings window does (edge.general.v1), so widgets update exactly as they would.
  general_settings: () => appearance(),
  rundmd_has_default: () => false,
  touch_status: () => null,
  display_info: () => ({width: 2560, height: 720, scale: 1}),
  update_status: () => null,
  // Package widgets: the feed ID is the package ID, and /widget-view/<id>/ serves its view.
  widget_open: ({kind}) => kind,
  widget_ping: () => true,
  widget_close: () => null,
  widget_command: () => null,
  widget_model_action: () => null,
  open_settings: () => { window.dispatchEvent(new CustomEvent('edge-demo:settings')); return null; },
  focus_window: () => null,
};
// Each fixture module exports `handlers` (command → function) and optionally `pages` and
// `sources` (saved connections, {id, kind, name, address}, that slots point at).
for (const f of fixtures) Object.assign(handlers, f.handlers || {});
const layout = {...base, sources: [...base.sources, ...fixtures.flatMap(f => f.sources || [])], pages: [...base.pages, ...fixtures.flatMap(f => f.pages || [])]
  .sort((a, b) => (a.order ?? 50) - (b.order ?? 50))};

const APPEARANCE = 'edge.general.v1';
export const defaultColors = {primary: '#edf0e6', accent: '#f88d4f'};
function appearance() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(APPEARANCE)) || {}; } catch {}
  return {...defaultColors, vertical: false, showSeconds: false, focusMinutes: 25, directTouch: true,
    display: '', autoUpdates: false, ...saved};
}
// Change the text or highlight colour. Every dashboard frame hears the storage event.
export function setColors(patch) {
  localStorage.setItem(APPEARANCE, JSON.stringify({...appearance(), ...patch}));
}
export const colors = () => { const {primary, accent} = appearance(); return {primary, accent}; };

export function register(more) { Object.assign(handlers, more); }

const quiet = new Set();
async function invoke(method, args = {}) {
  const handler = handlers[method];
  if (!handler) {
    if (!quiet.has(method)) { quiet.add(method); console.debug('[demo] no handler for', method, args); }
    throw new Error('Not available in the web demo');
  }
  return structuredClone(await handler(args));
}

// Channels carry streamed replies (package streams); the demo has none to send.
class Channel { constructor() { this.id = Math.random(); this.onmessage = null; } }

window.__TAURI__ = {core: {invoke, Channel}, event: {listen: async () => () => {}, emit: async () => {}}};

// Seed the dashboard's saved layout before it loads. The demo always starts fresh.
export function seed(pageId) {
  localStorage.setItem('edge-workbench.layout.v1', JSON.stringify(layout));
  localStorage.setItem('edge.current', pageId || layout.pages[0].id);
  localStorage.setItem(APPEARANCE, JSON.stringify({...appearance(), ...defaultColors}));
}
export {layout};
