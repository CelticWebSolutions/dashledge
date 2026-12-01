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
  // Each placement chooses, for the image being generated and for the latest output, whether
  // it shows on its own, waits for a tap (and hides again after 15 s), or never shows.
  const POLICIES = ['show', 'reveal', 'hide'];
  function imageSettings(s) {
    return {
      live: POLICIES.includes(s?.live) ? s.live : 'show',
      output: POLICIES.includes(s?.output) ? s.output : 'reveal',
    };
  }
  // Only file names the collector writes, for this worker's card.
  const liveFile = (f, i) => typeof f === 'string' && new RegExp('^live-' + i + '-[a-f0-9]{16}\\.jpg$').test(f);
  const outputFile = (f, i) => typeof f === 'string' && new RegExp('^' + i + '-[a-f0-9]{20}\\.jpg$').test(f);
  // What worker i's image pane offers: the sampler's live frame while its job renders, else the
  // latest output, each unless this placement hides it.
  function pickImage(w, i, settings, stale) {
    if (stale || !w || w.status === 'Offline') return {kind: null, file: null, policy: null};
    if (settings.live !== 'hide' && w.active?.id && w.live?.id === w.active.id && liveFile(w.live.file, i))
      return {kind: 'live', file: w.live.file, policy: settings.live};
    if (settings.output !== 'hide' && outputFile(w.preview, i))
      return {kind: 'output', file: w.preview, policy: settings.output};
    return {kind: null, file: null, policy: null};
  }
  globalThis.comfyModel = {layoutFor, roomy, previews, imageSettings, pickImage};
})();
