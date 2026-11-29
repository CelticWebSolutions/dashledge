// read_metrics, shaped like src-tauri/src/instruments.rs: an M-series Mac doing some work.
// Readings drift smoothly so the gauges move the way they do on the Edge.
const GiB = 1073741824, GB = 1e9;
const capacity = 64 * GiB;
const cores = 14;
const start = Date.now();

// Smooth pseudo-random wander between lo and hi.
function wander(lo, hi, speed, phase = Math.random() * 100) {
  return t => {
    const x = t * speed + phase;
    const v = (Math.sin(x) + Math.sin(x * 2.3 + 1.7) * 0.5 + Math.sin(x * 5.1 + 0.4) * 0.25) / 1.75;
    return lo + (hi - lo) * (v * 0.5 + 0.5);
  };
}
const cpu = wander(14, 58, 0.11), gpu = wander(22, 81, 0.07), mem = wander(0.58, 0.66, 0.02);
const rx = wander(0.4e6, 9.5e6, 0.18), tx = wander(0.1e6, 2.4e6, 0.21);
const perCore = Array.from({length: cores}, (_, i) => wander(i < 10 ? 4 : 0, i < 10 ? 70 : 30, 0.15 + i * 0.01));
const disks = [
  {name: 'Macintosh HD', mount: '/', free: 612 * GB, total: 1995 * GB},
  {name: 'Studio Archive', mount: '/Volumes/Studio Archive', free: 2.9e12, total: 8e12},
];
const volumes = Object.fromEntries(disks.map(d => [d.mount, 100 * (d.total - d.free) / d.total]));

const history = [];
let last = 0, value = null;
function sample(now) {
  const t = (now - start) / 1000;
  const memory = mem(t);
  const point = {at: now, memory: memory * 100, volumes, cpu: cpu(t), gpu: gpu(t), rx: rx(t), tx: tx(t)};
  history.push(point);
  while (history.length && history[0].at < now - 93000) history.shift();
  return {
    extra: {gpuName: 'Apple M4 Max', wired: 9.6 * GiB, compressed: 2.1 * GiB,
      power: {battery: null, charging: false, source: 'AC'}, thermal: 'Nominal'},
    interfaces: [{name: 'en0', rx: point.rx * 0.97, tx: point.tx * 0.95}, {name: 'en1', rx: point.rx * 0.03, tx: point.tx * 0.05}],
    gpu: point.gpu, cpu: point.cpu, cores, perCore: perCore.map(f => f(t)),
    freeGiB: Math.round((1 - memory) * 64 * 10) / 10,
    memory: Math.round(memory * capacity), capacity, swap: 0.4 * GiB,
    rx: point.rx, tx: point.tx, disks, uptime: 412000 + Math.round(t),
    os: '15.4', model: 'Apple M4 Max', host: 'Studio', history: history.slice(),
  };
}
// Backfill a minute and a half so the charts open full.
for (let at = start - 92000; at < start; at += 850) sample(at);

export const handlers = {
  read_metrics() {
    const now = Date.now();
    if (!value || now - last >= 850) { value = sample(now); last = now; }
    return value;
  },
};
