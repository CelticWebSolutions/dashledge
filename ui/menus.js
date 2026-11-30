// Drop-down menus built from <details data-menu>. Their summary opens and closes them,
// and so does everything a user expects of a menu: a click or tap anywhere outside,
// Escape (focus returns to the summary), and choosing one of its buttons. Opening one
// menu closes any other, since that press lands outside it.
export const MENU = 'details[data-menu]';

export function closeMenus(doc, keep = null) {
  let closed = null;
  for (const menu of doc.querySelectorAll(MENU)) {
    if (!menu.open || menu === keep || menu.contains(keep)) continue;
    menu.open = false;
    closed = menu;
  }
  return closed;
}

export function dismissMenus(doc) {
  // Capture, so a control that stops the press can't keep a menu open behind it.
  doc.addEventListener('pointerdown', e => {
    const inside = e.target?.closest?.(MENU) || null;
    closeMenus(doc, inside);
  }, true);
  // Bubble, so the item's own handler runs (and may open a dialog) before the menu closes.
  doc.addEventListener('click', e => {
    const item = e.target?.closest?.('button,a[href]');
    const menu = item?.closest(MENU);
    if (menu?.open) menu.open = false;
  });
  doc.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    const closed = closeMenus(doc);
    if (!closed) return;
    e.preventDefault();
    closed.querySelector('summary')?.focus();
  });
}
