// Run in a web page Dashledge shows on the Edge (`web_view.rs`), as `(this)(op)`. The Edge's
// touches never reach the page's own window, so Dashledge replays each one here: a tap
// clicks, a swipe scrolls the page past what's under the finger, a drag (after a double tap) moves it,
// and the shared touch keyboard types into the focused field. It answers with plain data,
// which Rust checks again; it reads nothing else from the page.
(function (op) {
  'use strict';
  const zoom = op.zoom > 0 ? op.zoom : 1;
  // The element under a point, through open shadow roots and same-origin frames.
  const deep = (doc, x, y) => {
    let el = doc.elementFromPoint(x, y);
    for (let i = 0; el && el.shadowRoot && i < 16; i++) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    if (el && el.tagName === 'IFRAME') {
      try {
        const inner = el.contentDocument;
        if (inner) {
          const r = el.getBoundingClientRect();
          return deep(inner, x - r.left - el.clientLeft, y - r.top - el.clientTop);
        }
      } catch (e) { /* another origin's frame: its frame element is the target */ }
    }
    return {el, x, y};
  };
  const focusedElement = () => {
    let a = document.activeElement;
    for (let i = 0; a && i < 16; i++) {
      if (a.shadowRoot && a.shadowRoot.activeElement) { a = a.shadowRoot.activeElement; continue; }
      if (a.tagName === 'IFRAME') {
        try {
          const inner = a.contentDocument;
          if (inner && inner.activeElement && inner.activeElement !== inner.body) { a = inner.activeElement; continue; }
        } catch (e) { /* another origin's frame */ }
      }
      break;
    }
    return a;
  };
  const TYPES = ['text', 'search', 'email', 'url', 'tel', 'password', 'number'];
  // The focused text field, for the touch keyboard. A password's value never leaves the page.
  const field = () => {
    const a = focusedElement();
    if (!a || a.disabled || a.readOnly) return null;
    let kind = null;
    if (a.tagName === 'INPUT') {
      const type = (a.getAttribute('type') || 'text').toLowerCase();
      kind = TYPES.includes(type) ? type : null;
    } else if (a.tagName === 'TEXTAREA') kind = 'textarea';
    else if (a.isContentEditable) kind = 'editable';
    if (!kind) return null;
    const label = a.getAttribute('aria-label') || (a.labels && a.labels[0] && a.labels[0].textContent) ||
      a.getAttribute('placeholder') || a.getAttribute('name') || a.title || '';
    const value = kind === 'password' ? '' : kind === 'editable' ? a.textContent : a.value;
    return {kind, label: String(label).trim().slice(0, 120), value: String(value || '').slice(0, 1024)};
  };
  const fire = (el, type, x, y, extra) => {
    const w = el.ownerDocument.defaultView;
    const pressed = type.endsWith('down') || type.endsWith('move');
    const init = Object.assign({bubbles: true, cancelable: true, composed: true, view: w, clientX: x, clientY: y,
      screenX: x, screenY: y, button: 0, buttons: pressed ? 1 : 0, pointerId: 1, pointerType: 'mouse', isPrimary: true,
      width: 1, height: 1, pressure: pressed ? 0.5 : 0}, extra || {});
    const Kind = type.startsWith('pointer') ? w.PointerEvent : w.MouseEvent;
    return el.dispatchEvent(new Kind(type, init));
  };
  const at = () => deep(document, op.x / zoom, op.y / zoom);

  if (op.kind === 'tap') {
    const p = at(), el = p.el;
    if (!el) return null;
    fire(el, 'pointerover', p.x, p.y); fire(el, 'mouseover', p.x, p.y);
    const pointerDown = fire(el, 'pointerdown', p.x, p.y), mouseDown = fire(el, 'mousedown', p.x, p.y);
    const focusable = el.closest('input,textarea,select,button,a[href],[tabindex],[contenteditable]:not([contenteditable=false])');
    if (pointerDown && mouseDown) {
      if (focusable && focusable.focus) focusable.focus({preventScroll: true});
      else {
        const active = focusedElement();
        if (active && active.blur && active !== active.ownerDocument.body) active.blur();
      }
    }
    fire(el, 'pointerup', p.x, p.y); fire(el, 'mouseup', p.x, p.y);
    // A link to a new window opens in this view: the replayed tap can't open a window.
    const link = el.closest('a[href]'), target = link && link.getAttribute('target');
    if (target && target !== '_self') link.setAttribute('target', '_self');
    fire(el, 'click', p.x, p.y, {detail: 1});
    if (target && target !== '_self' && link.isConnected) link.setAttribute('target', target);
    return field();
  }
  if (op.kind === 'scroll') {
    const p = at(), dx = op.dx / zoom, dy = op.dy / zoom, axis = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
    const scrolls = n => {
      const s = n.ownerDocument.defaultView.getComputedStyle(n), overflow = axis === 'y' ? s.overflowY : s.overflowX;
      return /(auto|scroll|overlay)/.test(overflow) &&
        (axis === 'y' ? n.scrollHeight > n.clientHeight + 1 : n.scrollWidth > n.clientWidth + 1);
    };
    const position = n => axis === 'y' ? n.scrollTop : n.scrollLeft;
    // The page scrolls past a table, a list or a map under the finger: the outermost area that
    // scrolls this way moves, as the page's own scroll does. A double tap hands swipes to what's
    // under the finger instead.
    let outer = null;
    for (let n = p.el, i = 0; n && n.nodeType === 1 && i < 256; i++) {
      if (scrolls(n)) outer = n;
      n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
    }
    if (outer) {
      const before = position(outer);
      outer.scrollBy({left: dx, top: dy, behavior: 'instant'});
      if (position(outer) !== before) return true;
    }
    const doc = p.el ? p.el.ownerDocument : document;
    (doc.scrollingElement || doc.documentElement).scrollBy({left: dx, top: dy, behavior: 'instant'});
    if (doc !== document) (document.scrollingElement || document.documentElement).scrollBy({left: dx, top: dy, behavior: 'instant'});
    return true;
  }
  // On the Mac, how a drag a double tap handed to the page plays: 'scroll' over an area that
  // scrolls inside the page's own scroll (a table, a list), so it moves as under two fingers
  // on a trackpad; 'drag' over anything else (a map, a chart, a slider), so it moves as under
  // a held mouse button.
  if (op.kind === 'grab') {
    const p = at();
    if (!p.el) return 'drag';
    const doc = p.el.ownerDocument, root = doc.scrollingElement || doc.documentElement;
    const overflows = n => n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1;
    const scrolls = n => {
      const s = n.ownerDocument.defaultView.getComputedStyle(n);
      return (/(auto|scroll|overlay)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 1) ||
        (/(auto|scroll|overlay)/.test(s.overflowX) && n.scrollWidth > n.clientWidth + 1);
    };
    let count = root && overflows(root) ? 1 : 0;
    for (let n = p.el, i = 0; n && n.nodeType === 1 && i < 256; i++) {
      if (n !== root && scrolls(n)) count++;
      n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
    }
    return count >= 2 ? 'scroll' : 'drag';
  }
  if (op.kind === 'drag') {
    const p = at();
    // Which element the drag started on, kept between replays of the same drag.
    const held = window.__dashledgeDrag || (window.__dashledgeDrag = {el: null});
    if (op.phase === 'start') {
      if (!p.el) return null;
      held.el = p.el;
      fire(p.el, 'pointerdown', p.x, p.y); fire(p.el, 'mousedown', p.x, p.y);
      return true;
    }
    const el = held.el && held.el.isConnected ? held.el : p.el;
    if (!el) return null;
    if (op.phase === 'move') { fire(el, 'pointermove', p.x, p.y); fire(el, 'mousemove', p.x, p.y); return true; }
    fire(el, 'pointerup', p.x, p.y); fire(el, 'mouseup', p.x, p.y);
    held.el = null;
    return true;
  }
  if (op.kind === 'key') {
    const t = focusedElement() || document.body || document.documentElement;
    const w = t.ownerDocument.defaultView, code = {Escape: 27, Enter: 13, Tab: 9}[op.key];
    const init = {key: op.key, code: op.key, keyCode: code, which: code, bubbles: true, cancelable: true, composed: true};
    const kept = t.dispatchEvent(new w.KeyboardEvent('keydown', init));
    t.dispatchEvent(new w.KeyboardEvent('keyup', init));
    if (op.key === 'Escape' && kept && document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    return true;
  }
  if (op.kind === 'field') return field();
  if (op.kind === 'type') {
    const a = focusedElement();
    if (!a || !field()) return false;
    const doc = a.ownerDocument, w = doc.defaultView;
    if (a.isContentEditable) {
      a.focus();
      doc.execCommand('selectAll', false);
      doc.execCommand('insertText', false, op.text);
    } else {
      // The prototype's setter, so frameworks that track the value see the change.
      const proto = a.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(a, op.text);
      a.dispatchEvent(new w.InputEvent('input', {bubbles: true, composed: true, inputType: 'insertText', data: op.text}));
      a.dispatchEvent(new w.Event('change', {bubbles: true}));
    }
    if (op.submit) {
      const init = {key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true};
      const kept = a.dispatchEvent(new w.KeyboardEvent('keydown', init));
      a.dispatchEvent(new w.KeyboardEvent('keypress', init));
      a.dispatchEvent(new w.KeyboardEvent('keyup', init));
      if (kept && a.form && a.tagName !== 'TEXTAREA') {
        if (a.form.requestSubmit) a.form.requestSubmit(); else a.form.submit();
      }
    }
    return true;
  }
  if (op.kind === 'back') { history.back(); return true; }
  if (op.kind === 'forward') { history.forward(); return true; }
  return null;
})
