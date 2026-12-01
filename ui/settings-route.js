// Opening Settings at the screen that fixes something: a widget's connection form, a
// placement in Pages & layouts, a package's Marketplace page or a tab. A tile on the
// Edge leaves a route in localStorage and opens Settings, which follows the route when
// it loads or, when it is already open, from the storage event.
import {invoke} from './common.js';
import {connectionsFor, installed} from './widget-catalog.js';

export const ROUTE_KEY = 'edge.settings.route';
const TABS = ['Overview', 'Display', 'Desktop', 'Appearance', 'Updates', 'General', 'About', 'Layouts', 'Widget Studio', 'Marketplace', 'Connections', 'Voice', 'Studio'];
// A route left by a tap is followed at once; an old one left behind is ignored.
const FRESH = 30000;
const text = value => typeof value === 'string' && value && value.length <= 200 ? value : undefined;

// Whether this window is Settings, where a route changes the tab under the caller.
export const inSettings = () => typeof location !== 'undefined' && /settings[^/]*\.html$/.test(location.pathname);

// `route`: {tab, widget, slot, page, connect}. See settingsTarget for where each one leads.
export function openSettingsAt(route) {
  const value = JSON.stringify({...route, at: Date.now()});
  try { localStorage.setItem(ROUTE_KEY, value); } catch {}
  // A storage event reaches only other windows: inside Settings, follow it here.
  if (inSettings()) window.dispatchEvent(new StorageEvent('storage', {key: ROUTE_KEY, newValue: value}));
  return invoke('open_settings');
}

// A stored route, checked: unknown tabs, odd values and stale routes are dropped.
export function readRoute(stored, now = Date.now()) {
  let route;
  try { route = JSON.parse(stored); } catch { return null; }
  if (!route || typeof route !== 'object' || !(now - route.at >= 0 && now - route.at < FRESH)) return null;
  const out = {tab: TABS.includes(route.tab) ? route.tab : undefined, widget: text(route.widget), slot: text(route.slot), page: text(route.page), connect: route.connect === true};
  return out.tab || out.widget || out.slot || out.page ? out : null;
}

export function takeSettingsRoute() {
  let stored = null;
  try { stored = localStorage.getItem(ROUTE_KEY); localStorage.removeItem(ROUTE_KEY); } catch {}
  return stored ? readRoute(stored) : null;
}

// Where Settings goes for a route, against the current layout:
// - Marketplace with a widget: that package's Marketplace page.
// - A widget to connect with no saved connection: its widget page, with the connection form open.
// - A placement (`slot`): that section in Pages & layouts, where its connection and settings are.
// - A page: that page in Pages & layouts, its first section selected.
// - A widget: its widget page. A tab alone: that tab.
export function settingsTarget(config, route) {
  if (!route) return null;
  if (route.tab === 'Marketplace') return {tab: 'Marketplace', widget: route.widget};
  const known = !!route.widget && installed(config, route.widget);
  const unconnected = known && route.connect === true && !connectionsFor(config, route.widget).length;
  const placement = route.slot ? findSlot(config, route.slot) : null;
  if (placement && !unconnected) return {tab: 'Layouts', page: placement.page, index: placement.index};
  if (known) return {tab: 'Widget Studio', widget: route.widget, connect: unconnected};
  if (route.page && config.pages.some(page => page.id === route.page)) return {tab: 'Layouts', page: route.page, index: 0};
  return route.tab ? {tab: route.tab} : null;
}

function findSlot(config, id) {
  for (const page of config.pages) {
    const index = page.slots.findIndex(slot => slot.id === id);
    if (index >= 0) return {page: page.id, index};
  }
  return null;
}
