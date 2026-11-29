// Demo stand-in for the ComfyUI collector's snapshot.js: two render workers, Atelier and Kiln,
// working through their queues. Jobs, steps and finished outputs advance with the clock.
(() => {
  const now = Date.now();
  const GiB = 2 ** 30;
  const hex = (seed, length) => {
    let h = 2166136261 ^ seed, out = '';
    while (out.length < length) { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; out += (h >>> 0).toString(16).padStart(8, '0'); }
    return out.slice(0, length);
  };
  const promptId = seed => { const h = hex(seed, 32); return [h.slice(0, 8), h.slice(8, 12), '4' + h.slice(13, 16), '9' + h.slice(17, 20), h.slice(20)].join('-'); };
  const outputs = [
    ['0-c1f6110ad1f907c30776.jpg', '0-a8b81b29ad4e6871fc9a.jpg', '0-6a68dca1aa76c3bbff28.jpg', '0-024bacbe2d2e25c0662f.jpg'],
    ['1-73fae892ed69d10a07c6.jpg', '1-3a96f773469cf01c9cce.jpg', '1-3c333fcfd594cb3a6148.jpg', '1-46e8bf85bd821102be85.jpg'],
  ];
  const workers = [
    {name: 'Atelier', host: 'atelier.lab:8188', seconds: 46, steps: 30, graph: 11, queue: [3, 6], offset: 0, gpu: 'NVIDIA GeForce RTX 4090', vram: 24, ram: 64, torch: '2.5.1+cu124'},
    {name: 'Kiln', host: 'kiln.lab:8188', seconds: 63, steps: 24, graph: 14, queue: [1, 4], offset: 17000, gpu: 'NVIDIA GeForce RTX 3090', vram: 24, ram: 48, torch: '2.4.1+cu121'},
  ].map((w, index) => {
    const t = now + w.offset, span = w.seconds * 1000, job = Math.floor(t / span), into = (t % span) / span;
    // A run: load and encode briefly, sample for most of it, then decode and save.
    let node, progress = null;
    if (into < 0.06) node = 'CheckpointLoaderSimple';
    else if (into < 0.1) node = 'CLIPTextEncode';
    else if (into < 0.86) { node = 'KSampler'; progress = [Math.min(w.steps, 1 + Math.floor((into - 0.1) / 0.76 * w.steps)), w.steps]; }
    else if (into < 0.95) node = 'VAEDecode';
    else node = 'SaveImage';
    const seed = index * 100000 + job;
    const queued = w.queue[0] + Math.abs(Math.round((w.queue[1] - w.queue[0]) * Math.sin(job / 3)));
    const sampling = node === 'KSampler';
    const vramFree = (w.vram * (sampling ? 0.21 : 0.38) + 0.6 * Math.sin(now / 9000)) * GiB;
    return {
      name: w.name, host: w.host, status: 'Rendering',
      active: {id: promptId(seed), steps: w.graph, node, ...(progress ? {progress} : {})},
      pending: Array.from({length: queued}, (_, i) => ({id: promptId(seed + 1 + i), steps: w.graph + (i % 3 === 2 ? 4 : 0)})),
      queued, at: now,
      recent: Array.from({length: 5}, (_, i) => ({id: promptId(seed - 1 - i), status: 'success'})),
      gpuLoad: {percent: Math.round(sampling ? 94 + 5 * Math.sin(now / 1300 + index) : 38 + 20 * Math.sin(now / 900 + index)), at: now},
      gpuSource: 'Crystools',
      devices: [{name: 'cuda:0 ' + w.gpu + ' : cudaMallocAsync', type: 'cuda', index: 0, total: w.vram * GiB, free: Math.round(vramFree)}],
      hardware: {ram: w.ram * GiB, ramFree: Math.round((w.ram * 0.42 + Math.sin(now / 20000)) * GiB), torch: w.torch},
      preview: outputs[index][(job - 1 + 4 * 1000) % 4],
    };
  });
  window.comfySnapshot?.({at: now, workers});
})();
