// ComfyUI view model: pure functions the view and tests share. A classic script, since
// views load their files with <script>; it sets globalThis.comfyModel.
(() => {
  // The layout for a section of w × h reference px (the view's size divided by --px-scale).
  // The tiers and thresholds match the Weather package's, so a page of both changes together.
  //   full, wide: both workers side by side with output preview and hardware bay
  //   tall:       workers side by side as columns: state, node, progress, GPU load and the
  //               queue button above the latest output
  //   strip:      workers side by side, the same readings, page title dropped
  //   tiny:       one line per worker: name, state and progress
  function layoutFor(w, h) {
    if (!(w > 0 && h > 0)) return 'wide';
    if (w < 300 || h < 170) return 'tiny';
    if (h < 330) return 'strip';
    if (w < 900) return 'tall';
    if (w < 1700) return 'wide';
    return 'full';
  }
  // Layouts with room for the output preview and the hardware bay.
  const roomy = layout => layout === 'wide' || layout === 'full';
  // Layouts that show the latest-output preview.
  const previews = layout => layout !== 'strip' && layout !== 'tiny';
  globalThis.comfyModel = {layoutFor, roomy, previews};
})();
