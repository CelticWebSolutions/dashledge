// Emby view model: pure functions the view and tests share. A classic script, since
// views load their files with <script>; it sets globalThis.embyModel.
(() => {
  // The composition for a section of w × h reference px (the frame's size divided by
  // --px-scale) showing `sessions` now-playing cards. Tiers match the weather package:
  //   full   the whole Edge: poster wall, server rail and the Recently added ticker
  //   wide   a wide tile: the same, with fewer posters side by side
  //   tall   a column: one now-playing card at a time with paging, no rail or ticker
  //   strip  a short band: title and progress only, one card at a time below 900 wide
  //   tiny   a small tile: the same, without arrows (it advances and swipes)
  // `columns` is how many cards share the wall; more sessions than that page as a carousel.
  function layoutFor(w, h, sessions = 0) {
    const count = Math.max(0, Math.floor(Number(sessions) || 0));
    let mode;
    if (w < 300 || h < 170) mode = 'tiny';
    else if (h < 330) mode = 'strip';
    else if (w < 900) mode = 'tall';
    else mode = w < 1700 ? 'wide' : 'full';
    // Each card needs about 300 px across; tall and tiny always show one.
    const most = mode === 'full' ? 3 : mode === 'tall' || mode === 'tiny' ? 1 : w >= 1200 ? 3 : w >= 900 ? 2 : 1;
    const columns = Math.max(1, Math.min(count, most));
    return {mode, columns, carousel: count > columns};
  }

  globalThis.embyModel = {layoutFor};
})();
