// Settings › Display & touch › Test touch. Settings asks through localStorage; the Edge,
// and only the Edge, shows a circle; the first tap is judged and reported back the same
// way. Pure apart from the keys, so it's tested without either window.
export const TOUCH_TEST_KEY = 'edge.touchTest';
export const TOUCH_RESULT_KEY = 'edge.touchTest.result';
// A request left behind (Settings closed, the Edge asleep) is ignored.
const FRESH = 30000;

export const requestTest = (now = Date.now()) => ({id: String(now), at: now});

export function readRequest(raw, now = Date.now()) {
  try {
    const value = JSON.parse(raw);
    return value && typeof value.id === 'string' && now - value.at >= 0 && now - value.at < FRESH ? value : null;
  } catch { return null; }
}

// Where the circle goes, in CSS pixels: clear of the bezels and of the bottom fifth,
// where a swipe up opens the page selector. `random` returns [0, 1).
export function placeTarget(width, height, random = Math.random) {
  const r = Math.round(Math.max(28, Math.min(width, height) * 0.09));
  const margin = r * 1.6;
  return {
    x: Math.round(margin + random() * Math.max(0, width - 2 * margin)),
    y: Math.round(margin + random() * Math.max(0, height * 0.8 - 2 * margin)),
    r,
  };
}

// The tap against the circle. `scale` is the display's pixel ratio, so the report reads in
// the Edge's own pixels.
export function judge(target, tap, scale = 1) {
  const distance = Math.hypot(tap.x - target.x, tap.y - target.y);
  return {x: Math.round(tap.x * scale), y: Math.round(tap.y * scale),
    distance: Math.max(0, Math.round((distance - target.r) * scale)), onTarget: distance <= target.r};
}

const number = value => Number(value).toLocaleString('en-US');
export function describe(result) {
  if (!result) return '';
  if (result.cancelled) return 'No tap reached the Edge. Check that direct touch is on, then try again.';
  return 'Last tap ' + number(result.x) + ' × ' + number(result.y) +
    (result.onTarget ? ', on target.' : ', ' + number(result.distance) + ' px outside the circle.');
}
