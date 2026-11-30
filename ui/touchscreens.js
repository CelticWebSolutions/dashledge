// Options for the Touchscreen picker in Settings → General.
// Automatic ('') is the Edge's own touch panel. Another panel is taken over only
// when the user picks it, because taking a touchscreen over takes it from macOS.
export const EDGE_TOUCH = {vendor: 0x27c0, product: 0x0859};

const hex = n => n.toString(16).padStart(4, '0');
export const touchId = (vendor, product) => hex(vendor) + ':' + hex(product);

export function touchscreenOptions(found, vendor, product) {
  const options = [['', 'Automatic · XENEON EDGE']];
  for (const t of found) {
    if (t.vendor === EDGE_TOUCH.vendor && t.product === EDGE_TOUCH.product) continue;
    const name = [t.maker, t.name].filter(Boolean).join(' ') || 'Touchscreen';
    options.push([t.vendor + ':' + t.product, name + ' · ' + touchId(t.vendor, t.product)]);
  }
  const chosen = vendor && product ? vendor + ':' + product : '';
  if (chosen && !options.some(([v]) => v === chosen)) {
    options.push([chosen, 'Disconnected touchscreen · ' + touchId(vendor, product)]);
  }
  return options;
}
