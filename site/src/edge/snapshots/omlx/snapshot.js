// Demo stand-in for the oMLX collector's snapshot.js: a busy local model server on a Mac Studio.
// The view loads this script twice a second into the same frame, so everything is a function
// of the clock: requests arrive on a fixed rhythm, decode speed wanders smoothly, and session
// totals grow with uptime. State the demo must remember (Load/Unload) lives on `window`, and the
// view's `model` command is answered here, inside the frame. Shape: collector/collect.mjs.
(() => {
  const GIB = 1024 ** 3;
  const ADDRESS = 'http://localhost:8000/';
  const first = !window.__omlxDemo;
  const demo = window.__omlxDemo ??= {models: {}, instance: ''};

  // ---- The model server's library ------------------------------------------------------
  // size: resident GiB once loaded (est: what oMLX estimates before loading).
  const library = [
    {id: 'Qwen3-30B-A3B-Instruct-2507-4bit', type: 'llm', size: 17.2, est: 17.6, context: 262144, loaded: true},
    {id: 'gemma-3-27b-it-qat-4bit', type: 'vlm', size: 16.1, est: 16.4, context: 131072, loaded: true, ttlPhase: 410},
    {id: 'bge-m3-mlx-fp16', type: 'embedding', size: 1.1, est: 1.1, context: 8192, loaded: true, pinned: true},
    {id: 'whisper-large-v3-turbo', type: 'audio_stt', size: 1.6, est: 1.6, context: null, loaded: true, ttlPhase: 1130},
    {id: 'Qwen2.5-VL-7B-Instruct-8bit', type: 'vlm', size: 8.4, est: 8.6, context: 128000, loaded: false},
    {id: 'Mistral-Small-3.2-24B-Instruct-6bit', type: 'llm', size: 19.3, est: 19.6, context: 131072, loaded: false},
    {id: 'Llama-3.3-70B-Instruct-4bit', type: 'llm', size: 39.7, est: 40.2, context: 131072, loaded: false},
    {id: 'bge-reranker-v2-m3', type: 'reranker', size: 0.6, est: 0.6, context: 8192, loaded: false},
    {id: 'Kokoro-82M-bf16', type: 'audio_tts', size: 0.4, est: 0.4, context: null, loaded: false},
  ];
  const LIMIT = 48 * GIB, TTL = 1800;
  const LOAD_SECONDS = 5;

  // Smooth wander, the same at any instant whoever asks.
  const wave = (t, speed, phase) => (Math.sin(t * speed + phase) + Math.sin(t * speed * 2.3 + phase * 1.7) * .5 +
    Math.sin(t * speed * 5.1 + phase * .4) * .25) / 1.75;
  const hash = n => { const x = Math.sin(n * 12.9898) * 43758.5453; return x - Math.floor(x); };

  // ---- Load and unload, answered inside the frame ------------------------------------------
  // Dashledge relays `model` to the collector; the demo has none, so this script handles it and
  // reports the result on the next snapshots as the collector's receipt would.
  if (first && window.Dashledge) {
    window.Dashledge.subscribe(state => { demo.instance = state.instanceID || demo.instance; });
    const relay = window.Dashledge.command.bind(window.Dashledge);
    window.Dashledge.command = (name, args) => {
      if (name !== 'model') return relay(name, args);
      const model = library.find(m => m.id === args?.model);
      if (model && (args.action === 'load' || args.action === 'unload'))
        demo.models[model.id] = {action: args.action, at: Date.now(), command: args.id};
      return Promise.resolve(null);
    };
  }
  // Where a model is at time t: {loaded, loading, since}.
  function residency(m, t) {
    const change = demo.models[m.id];
    if (!change || t < change.at) return {loaded: m.loaded, loading: false, since: null};
    const elapsed = (t - change.at) / 1000;
    if (change.action === 'unload') return elapsed < 1 ? {loaded: true, loading: false} : {loaded: false, loading: false};
    if (elapsed < LOAD_SECONDS) return {loaded: false, loading: true, elapsed};
    return {loaded: true, loading: false, since: change.at + LOAD_SECONDS * 1000};
  }
  // The collector's receipt for this view's latest action: pending until it finishes.
  function receipts(t) {
    const change = Object.values(demo.models).sort((a, b) => b.at - a.at)[0];
    if (!change || !demo.instance) return {};
    const done = (t - change.at) / 1000 >= (change.action === 'load' ? LOAD_SECONDS : 1);
    return {[demo.instance]: done ? {id: change.command, status: 'success', message: change.action === 'load' ? 'Model loaded.' : 'Model unloaded.'}
      : {id: change.command, status: 'pending', message: ''}};
  }

  // ---- Traffic -----------------------------------------------------------------------------
  // Every 22 s a chat request reaches the Qwen model: a short prefill, ~17 s of decoding, then
  // a breather. Every other cycle Gemma answers a vision request alongside it.
  const CYCLE = 22, PREFILL = 1.6, DONE = 19;
  function build(at) {
    const s = at / 1000, cycle = Math.floor(s / CYCLE), phase = s - cycle * CYCLE;
    const state = library.map(m => ({m, r: residency(m, at)}));
    const live = id => state.find(x => x.m.id === id).r;
    const models = [];
    let active = 0, queued = 0, liveDecode = 0;
    for (const {m, r} of state) {
      const loaded = r.loaded && !r.loading;
      const row = {
        id: m.id, name: m.id, type: m.type, loading: !!r.loading, loaded, controllable: true, pinned: !!m.pinned && loaded,
        distributed: false, actualBytes: loaded ? m.size * GIB : null, estimatedBytes: m.est * GIB, context: m.context,
        active: 0, queued: 0, idleTtl: null, idleSeconds: null, decode: loaded ? 0 : null,
        loadingElapsed: r.loading ? r.elapsed : null, loadingRemaining: r.loading ? Math.max(0, LOAD_SECONDS - r.elapsed) + 1 : null,
        generating: 0, generations: [], prefilling: [],
      };
      if (loaded) {
        let busy = false;
        if (m.id === library[0].id) {
          const total = 4200 + Math.round(hash(cycle) * 5200);
          if (phase < PREFILL) {
            const done = Math.round(total * phase / PREFILL);
            row.prefilling = [{done, total, rate: total / PREFILL * (.94 + .06 * wave(s, .9, 1)), eta: PREFILL - phase}];
            busy = true;
          } else if (phase < DONE) {
            const both = cycle % 2 === 0 && live(library[1].id).loaded && phase > 6 && phase < 15;
            const rate = (both ? 63 : 76) + 7 * wave(s, .35, cycle);
            const elapsed = phase - PREFILL;
            row.generations = [{id: 'chatcmpl-' + (cycle * 7919 % 1e6).toString(16).padStart(5, '0'), tokens: Math.round(elapsed * (both ? 66 : 75)), elapsed, rate}];
            row.generating = 1;
            row.decode = rate;
            busy = true;
            // Now and then a second request waits its turn.
            if (cycle % 4 === 1 && phase > 8) { row.queued = 1; queued += 1; }
          } else {
            row.idleSeconds = phase - DONE;
            row.idleTtl = TTL - row.idleSeconds;
          }
        } else if (m.id === library[1].id && cycle % 2 === 0 && phase > 6 && phase < 15) {
          const rate = 23.5 + 3 * wave(s, .5, 3), elapsed = phase - 6;
          row.generations = [{id: 'chatcmpl-v' + (cycle * 104729 % 1e6).toString(16).padStart(5, '0'), tokens: Math.round(elapsed * 24), elapsed, rate}];
          row.generating = 1;
          row.decode = rate;
          busy = true;
        }
        if (busy) {
          row.active = row.generating + row.prefilling.length;
          active += row.active;
          liveDecode += row.decode || 0;
        } else if (!m.pinned && row.idleSeconds === null) {
          // Idle models count toward their unload timer; it starts over whenever one is used.
          const sinceLoad = r.since ? (at - r.since) / 1000 : Infinity;
          row.idleSeconds = Math.min(sinceLoad, (s + (m.ttlPhase || 0)) % (TTL - 240) + 30);
          row.idleTtl = TTL - row.idleSeconds;
        }
      }
      models.push(row);
    }
    // Resident memory: the models plus oMLX's own working set.
    const resident = models.reduce((sum, row) => sum + (row.actualBytes || 0), 0);
    const loadingBytes = models.filter(row => row.loading).reduce((sum, row) => sum + row.estimatedBytes * Math.min(1, row.loadingElapsed / LOAD_SECONDS), 0);
    const pool = resident + loadingBytes + (1.3 + .15 * wave(s, .2, 2)) * GIB;
    const headroom = Math.max(0, LIMIT - pool);
    for (const row of models) row.loadFit = !row.loaded && !row.loading ? row.estimatedBytes <= headroom : null;
    models.sort((a, b) => Number(b.loaded || b.loading) - Number(a.loaded || a.loading) || a.name.localeCompare(b.name));

    // Session totals since the server started (it restarts every few days in this story).
    const uptime = 2 * 86400 + 7 * 3600 + (s % (3 * 86400));
    const requests = 1260 + Math.floor(uptime / CYCLE * .2);
    const input = requests * 2410 + Math.round(phase * 2600), output = requests * 494 + Math.round(phase * 76);
    const cached = Math.round(input * .624);
    return {
      address: ADDRESS, name: 'Studio', at,
      version: '0.9.4', uptime, discovered: library.length, loaded: models.filter(row => row.loaded).length, models,
      canControl: true, poolBytes: pool, processBytes: null, limit: LIMIT, headroomBytes: headroom, pressure: null,
      active, queued, liveDecode,
      avgDecode: Math.round((71.8 + 1.6 * wave(requests / 40, 1, 5)) * 10) / 10,
      avgPrefill: Math.round((1460 + 60 * wave(requests / 40, 1, 2)) * 10) / 10,
      requests, input, output, cached, hitRate: 62.4, notice: null,
      week: week(at),
    };
  }

  // ---- Seven days of tokens by hour, in this browser's time zone -------------------------
  function week(at) {
    const offsetMinutes = -new Date(at).getTimezoneOffset();
    const local = new Date(at + offsetMinutes * 60000);
    const pad = n => String(n).padStart(2, '0');
    const days = [];
    for (let back = 6; back >= 0; back--) {
      const d = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - back));
      const date = d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
      const weekend = [0, 6].includes(d.getUTCDay());
      const seed = d.getUTCDate() * 31 + d.getUTCMonth() * 7;
      days.push({date, tokens: Array.from({length: 24}, (_, h) => {
        const work = Math.exp(-((h - 14) ** 2) / 18) * (weekend ? .35 : 1);
        const night = Math.exp(-((h - 22) ** 2) / 6) * .45;
        const batch = h === 3 && seed % 3 === 0 ? .7 : 0;
        const level = work + night + batch + .03;
        return Math.round(level * 182000 * (.55 + .9 * hash(seed + h)));
      })});
    }
    return {offsetMinutes, days, speeds: [
      {name: 'bge-reranker-v2-m3', rate: 0}, // never timed; dropped below
      {name: library[0].id, rate: 74.6}, {name: 'Qwen2.5-VL-7B-Instruct-8bit', rate: 58.2},
      {name: library[1].id, rate: 24.9}, {name: 'Mistral-Small-3.2-24B-Instruct-6bit', rate: 21.7},
      {name: 'Llama-3.3-70B-Instruct-4bit', rate: 9.8},
    ].filter(row => row.rate > 0)};
  }

  const snapshot = at => ({schema: 1, at, mac: {model: 'Mac Studio', chip: 'Apple M4 Max', cpu: 14, gpu: 32, memory: '64 GB'},
    servers: [build(at)], actions: receipts(at)});
  const now = Math.floor(Date.now() / 1000) * 1000;
  // The real collector has been sampling all along: give a fresh view the last two minutes.
  if (first) for (let at = now - 120000; at < now; at += 1000) window.omlxWidgetSnapshot?.(snapshot(at));
  window.omlxWidgetSnapshot?.(snapshot(now));
})();
