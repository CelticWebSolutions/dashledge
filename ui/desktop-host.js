// A page or one section pinned to the Mac desktop (src-tauri/src/desktop_pins.rs). Its
// window loads desktop.html?host=desktop&page=<id>[&slot=<id>], which frames the
// dashboard with the same query. The dashboard then shows only that page or section,
// never reads or changes the Edge's current page, and sizes its canvas here: a whole
// page at the Edge's canvas, a section at the size it has on the Edge's page, so it
// looks the same on the desktop.
import {regions} from './model.js';

export function desktopParams(search) {
  const q = new URLSearchParams(search);
  if (q.get('host') !== 'desktop') return null;
  return {page: q.get('page') || '', slot: q.get('slot') || ''};
}

// {view, canvas: [w, h], single} for what to show, or {missing: 'page' | 'section'}.
export function desktopTarget(params, config, vertical = false) {
  const page = config.pages.find(p => p.id === params.page);
  if (!page) return {missing: 'page'};
  const full = vertical ? [540, 1920] : [1920, 540];
  if (!params.slot) return {view: page, canvas: full, single: false};
  const i = page.slots.findIndex(s => s.id === params.slot);
  if (i < 0 || page.slots[i].kind === 'empty') return {missing: 'section'};
  const r = regions(page)[i];
  // A vertical Edge lays the page out turned: a region's width runs along the short side.
  const canvas = vertical ? [r.h * full[0], r.w * full[1]] : [r.w * full[0], r.h * full[1]];
  return {view: {...page, preset: 'One', regions: null, slots: [page.slots[i]]}, canvas: canvas.map(Math.round), single: true};
}

export const MISSING = {
  page: 'This page was removed from your layout. Unpin it in Settings › This Mac › Display & touch.',
  section: 'This widget was removed from its page. Unpin it in Settings › This Mac › Display & touch.',
};
