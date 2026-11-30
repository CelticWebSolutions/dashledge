// Pure helpers for the Unraid view, with no DOM. The view loads this file with <script>; it sets
// globalThis.unraidModel. The tests load it the same way.
(() => {
  // Which composition a placement gets. w and h are in reference-canvas px (CSS px ÷ --px-scale),
  // with the same tiers as the weather widget:
  //   full   the whole Edge: storage with the bay rack, every telemetry chart, health and Docker
  //   wide   a wide tile: the same three columns
  //   tall   a column: capacity, parity, health and the selected chart; the inspector holds the rest
  //   strip  a short band: capacity beside disk health
  //   tiny   just capacity and disk health
  function layoutFor(w, h) {
    if (!(w >= 300) || !(h >= 170)) return 'tiny';
    if (h < 330) return 'strip';
    if (w < 900) return 'tall';
    if (w < 1700) return 'wide';
    return 'full';
  }

  globalThis.unraidModel = {layoutFor};
})();
