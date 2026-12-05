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
  // An Apple silicon worker as its hardware panel shows it. ComfyUI calls the GPU "mps" and counts the
  // one pool of unified memory twice, as VRAM and as RAM. The Dashledge observer's /dashledge/device
  // (or ioreg on this Mac) names the chip; without it the panel says only "Apple silicon".
  const count = n => (Number.isInteger(n) && n > 0 && n < 10000 ? n : null);
  const bytes = n => (Number.isFinite(n) && n >= 0 ? n : null);
  function appleSilicon(apple, hardware, device) {
    const a = apple || {}, hw = hardware || {}, d = device || {};
    const chip = typeof a.chip === 'string' ? a.chip.replace(/^Apple\s+/i, '').trim().slice(0, 40) : '';
    const parts = chip.match(/^(M\d+)(?:\s+(Pro|Max|Ultra))?$/i);
    const gpuCores = count(a.gpuCores), cpuCores = Array.isArray(a.cpu)
      ? a.cpu.reduce((n, c) => n + (count(c?.cores) || 0), 0) : 0;
    const os = typeof a.os === 'string' && /^\d+(\.\d+){0,2}$/.test(a.os) ? a.os : '';
    const torch = typeof hw.torch === 'string' ? hw.torch.slice(0, 40) : '';
    const details = chip ? [gpuCores && gpuCores + '-core GPU', cpuCores && cpuCores + '-core CPU',
      torch && 'Torch ' + torch] : ['MPS', torch && 'Torch ' + torch];
    // Memory in use: the observer's Activity Monitor figure, else ComfyUI's RAM, else its device.
    const total = bytes(a.memory) || bytes(hw.ram) || bytes(d.total);
    let used = bytes(a.memoryUsed);
    if (used == null && bytes(hw.ram) && bytes(hw.ramFree) != null) used = hw.ram - hw.ramFree;
    if (used == null && bytes(d.total) && bytes(d.free) != null) used = d.total - d.free;
    const gpuMemory = bytes(a.gpu?.memory);
    return {
      chip: chip || 'Apple silicon',
      os: os ? 'macOS ' + os : '',
      family: parts ? parts[1].toUpperCase() : '',
      tier: parts?.[2] ? parts[2][0].toUpperCase() + parts[2].slice(1).toLowerCase() : '',
      metal: typeof a.metal === 'string' && /^Metal \d{1,2}$/.test(a.metal) ? a.metal : 'Metal',
      details: details.filter(Boolean),
      memory: total && used != null ? {total, used: Math.max(0, Math.min(total, used))} : null,
      gpuMemory: total && gpuMemory != null ? {total, used: Math.min(total, gpuMemory)} : null,
    };
  }
  // Whether the settings hide the image worker i's card would show now: its latest output, unless a
  // job is rendering and live frames are allowed. An expanded card then leaves out the empty frame;
  // a card that simply has no image yet keeps its "No preview" frame.
  function imageHeld(w, settings, stale) {
    if (stale || !w || w.status === 'Offline') return false;
    const live = w.status === 'Rendering' && !!w.active?.id && settings.live !== 'hide';
    return !live && settings.output === 'hide';
  }
  globalThis.comfyModel = {layoutFor, roomy, previews, imageSettings, pickImage, appleSilicon, imageHeld};
})();
