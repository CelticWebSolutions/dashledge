// Demo stand-in for the AI Plan Monitor collector's snapshot.js: one Claude Max and one Codex Pro
// account. Every window runs on a fixed clock, so resets count down and usage climbs between
// polls, then rolls over at the reset. Shape: collector/collect.mjs + collector/sources.mjs.
(() => {
  const now = Date.now(), MIN = 60000;
  // A window `minutes` long whose resets fall `offset` minutes into the cycle. `used` climbs with
  // the share of the window that has passed: from `start`, by `rate` over the whole window.
  function window_(label, minutes, offset, start, rate) {
    const span = minutes * MIN, shift = offset * MIN;
    const reset = Math.floor((now - shift) / span) * span + span + shift;
    const elapsed = 1 - (reset - now) / span;
    const wobble = Math.sin(now / 410000 + offset) * 0.6;
    const used = Math.round(Math.min(99, Math.max(0, start + rate * elapsed + wobble)) * 10) / 10;
    return {label, used, reset, minutes};
  }
  const read = now - 25000;
  window.plansSample({at: now, accounts: [
    {id: 'claude:main', provider: 'Claude', name: 'Studio', plan: 'Max', state: 'ok', at: read, windows: [
      window_('5-hour', 300, 47, 6, 58),
      window_('Weekly', 10080, 2210, 9, 64),
      window_('Sonnet weekly', 10080, 2210, 4, 38),
    ]},
    {id: 'codex:work', provider: 'Codex', name: 'Work', plan: 'Pro', state: 'ok', at: read, resets: 1, windows: [
      window_('5-hour', 300, 163, 12, 78),
      window_('Weekly', 10080, 5530, 14, 70),
    ]},
  ]});
})();
