// The demo's base layout, in the shape ui/common.js saves (edge-workbench.layout.v1).
// Fixture modules in fixtures/ add their own pages; `order` sorts them (lower first).
export const slot = (id, kind, extra = {}) => ({id, kind, source: '', volume: '', ...extra});
export const page = (id, name, preset, slots, order = 50) => ({id, name, preset, slots, order});

export const base = {
  version: 1,
  originalDashboards: true,
  bundledDmdPage: true,
  sources: [],
  plugins: [],
  pages: [
    page('system', 'System', 'Five', [slot('s-cpu', 'cpu'), slot('s-gpu', 'gpu'), slot('s-mem', 'memory'), slot('s-disk', 'disk'), slot('s-net', 'network')], 20),
    page('everyday', 'Everyday', 'Four', [slot('s-clock', 'clock'), slot('s-focus', 'focus'), slot('s-world', 'world'), slot('s-mac', 'machine')], 80),
  ],
};
