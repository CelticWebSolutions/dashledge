// Proxmox view model: pure functions the view and tests share. A classic script, since
// views load their files with <script>; it sets globalThis.proxmoxModel.
(() => {
  // Which composition a placement gets. width and height are the frame's CSS px; scale is
  // --px-scale, so the tiers are in reference-canvas px (1920 × 540 is the whole Edge).
  //   full   the whole Edge: metrics, trend, node cards and the VM panel
  //   wide   a wide section: the same, with fewer node cards per page
  //   tall   a column: dials over node cards; the VM list opens from the Running VMs card
  //   strip  a short band: VM count, CPU and memory dials, nodes online and quorum
  //   tiny   just the CPU and memory dials
  function layoutFor(width, height, scale = 1) {
    const factor = Number.isFinite(scale) && scale > 0 ? scale : 1;
    const w = width / factor, h = height / factor;
    if (!(w > 0 && h > 0)) return 'full';
    if (w < 300 || h < 170) return 'tiny';
    if (h < 330) return 'strip';
    if (w < 900) return 'tall';
    return w < 1700 ? 'wide' : 'full';
  }

  globalThis.proxmoxModel = {layoutFor};
})();
