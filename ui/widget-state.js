// One widget's trust and state, worked out the same way for every list that shows it:
// Widget Studio, the Marketplace, the Pages & layouts library and the widget picker on
// the Edge. Pure, so it's tested without Settings.
import {connectionsFor, placements} from './widget-catalog.js';
import {isFirstParty} from './marketplace.js';

// Who a widget comes from. `marketIds` holds the IDs installed from the Marketplace.
export function widgetTrust(config, kind, {marketIds = new Set()} = {}) {
  const entry = config.plugins.find(p => p.id === kind);
  if (!entry) return {key: 'builtin', label: 'Built in', tone: 'muted'};
  if (entry.unpacked) return {key: 'unpacked', label: 'Unpacked', tone: 'muted'};
  if (marketIds.has(kind)) return isFirstParty(kind) ? {key: 'dashledge', label: 'Dashledge', tone: 'first-party'} : {key: 'marketplace', label: 'Marketplace', tone: 'muted'};
  return {key: 'unverified', label: 'Unverified', tone: 'muted'};
}

// Whether a widget shows nothing until it has a connection: a package whose manifest
// asks for at least one, a bundled widget with `sources` in its manifest, or a JSON
// widget. `bundled` is the bundled package's manifest, if any.
export function needsConnection(config, kind, bundled = null) {
  const entry = config.plugins.find(p => p.id === kind);
  if (entry) return entry.apiVersion === 2 ? (entry.sources?.min || 0) > 0 : entry.feed === 'json';
  return !!bundled?.sources;
}

// What a widget needs, most urgent first, and the one action that fixes it:
// pulled → update or remove it; an update → review it; no connection → connect;
// on no page → add it to one; otherwise it's ready. `market` is the widget's Marketplace
// catalog entry when that's loaded.
export function widgetState(config, kind, {bundled = null, market = null} = {}) {
  const entry = config.plugins.find(p => p.id === kind);
  if (entry?.disabled) return {key: 'pulled', label: 'Pulled', tone: 'danger', action: 'Update in Marketplace'};
  if (market?.update) return market.updateAdds?.length
    ? {key: 'approve', label: 'Update needs approval', tone: 'warning', action: 'Review update'}
    : {key: 'update', label: 'Update ' + market.update, tone: 'accent', action: 'Update…'};
  if (needsConnection(config, kind, bundled) && !connectionsFor(config, kind).length)
    return {key: 'connect', label: 'Needs connection', tone: 'warning', action: 'Connect'};
  const pages = new Set(placements(config, kind).map(use => use.page.id)).size;
  if (!pages) return {key: 'place', label: 'Not placed', tone: 'muted', action: 'Add to page'};
  return {key: 'ready', label: 'On ' + pages + ' ' + (pages === 1 ? 'page' : 'pages'), tone: 'ok', action: 'Settings'};
}

// States that need the user: they head Widget Studio and, later, the Overview.
export const NEEDS_YOU = new Set(['pulled', 'approve', 'update', 'connect']);
// States worth showing in a compact list (the Pages & layouts library, the Edge picker).
export const ATTENTION = new Set(['pulled', 'connect']);
