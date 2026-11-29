// Demo stand-in for the Proxmox collector's snapshot.js: a three-node homelab cluster
// called Foundry, with two GPU guests (one of them the ComfyUI worker Atelier).
// Readings are smooth functions of the clock, so each poll continues the last one.
(() => {
  const now = Date.now();
  const wave = (speed, phase) => t => {
    const x = t / 1000 * speed + phase;
    return ((Math.sin(x) + Math.sin(x * 2.3 + 1.7) * 0.5 + Math.sin(x * 5.1 + 0.4) * 0.25) / 1.75) * 0.5 + 0.5;
  };
  const between = (lo, hi, speed, phase) => { const w = wave(speed, phase); return t => lo + (hi - lo) * w(t); };
  const GiB = 2 ** 30;

  const nodes = [
    {name: 'anvil', cores: 32, capacity: 256 * GiB, cpu: between(0.22, 0.58, 0.05, 0.4), mem: between(0.61, 0.66, 0.01, 1.2), uptime: 2764800},
    {name: 'bellows', cores: 24, capacity: 128 * GiB, cpu: between(0.08, 0.27, 0.06, 2.1), mem: between(0.48, 0.53, 0.012, 0.3), uptime: 2764200},
    {name: 'crucible', cores: 16, capacity: 96 * GiB, cpu: between(0.05, 0.19, 0.07, 3.7), mem: between(0.39, 0.43, 0.014, 2.6), uptime: 1036800},
  ];
  // Running VMs: [id, name, node, vCPU, RAM GiB, CPU lo, hi, RAM fill lo, hi].
  const vms = [
    [101, 'atelier-comfy', 'anvil', 16, 64, 0.35, 0.78, 0.71, 0.79],
    [102, 'llm-bench', 'anvil', 12, 96, 0.12, 0.46, 0.83, 0.86],
    [110, 'gitea', 'bellows', 2, 4, 0.02, 0.08, 0.51, 0.56],
    [111, 'home-assistant', 'bellows', 2, 8, 0.03, 0.11, 0.44, 0.47],
    [112, 'k3s-control', 'bellows', 4, 16, 0.06, 0.18, 0.62, 0.66],
    [113, 'k3s-worker-1', 'bellows', 8, 32, 0.12, 0.38, 0.57, 0.68],
    [120, 'opnsense', 'crucible', 4, 8, 0.04, 0.12, 0.33, 0.35],
    [121, 'windows-11-studio', 'crucible', 8, 32, 0.05, 0.24, 0.52, 0.58],
  ].map(([id, name, node, cores, ram, lo, hi, mlo, mhi], i) => ({id, name, node, cores, capacity: ram * GiB,
    cpu: between(lo, hi, 0.05 + i * 0.007, i * 1.3), fill: between(mlo, mhi, 0.01 + i * 0.002, i * 0.9)}));

  // GPU guests: a 4090 rendering diffusion jobs in bursts, an A6000 serving a language model.
  const gpus = {
    101: [{uuid: 'GPU-6f1c2a4e-91d3-4b8e-a2f0-3c9d71e0b5aa', name: 'NVIDIA GeForce RTX 4090', total: 24564,
      load: t => Math.max(0, Math.min(100, 62 + 36 * Math.sin(t / 7000) + 8 * Math.sin(t / 1700))), used: between(17800, 21400, 0.03, 0.6),
      temp: between(61, 72, 0.04, 1.1), watts: between(280, 410, 0.09, 2.3)}],
    102: [{uuid: 'GPU-2b8e47d0-5a61-4c3f-9e17-d4a08f6c2e19', name: 'NVIDIA RTX A6000', total: 49140,
      load: between(18, 64, 0.13, 0.2), used: between(39100, 40200, 0.02, 1.4), temp: between(52, 60, 0.03, 0.8), watts: between(120, 210, 0.11, 3.1)}],
  };

  const runningVMs = vms.map(vm => {
    const out = {id: vm.id, name: vm.name, node: vm.node, cpu: vm.cpu(now), cores: vm.cores, used: Math.round(vm.capacity * vm.fill(now)), capacity: vm.capacity};
    if (gpus[vm.id]) {
      const at = now - now % 2000;
      out.gpu = {status: 'Online', at, devices: gpus[vm.id].map(g => {
        const points = [];
        for (let t = at - 58000; t <= at; t += 2000) points.push({at: t, load: Math.round(g.load(t))});
        return {uuid: g.uuid, name: g.name, load: Math.round(g.load(at)), used: Math.round(g.used(at)), total: g.total,
          temp: Math.round(g.temp(at)), watts: Math.round(g.watts(at)), points};
      })};
    }
    return out;
  }).sort((a, b) => a.name.localeCompare(b.name, undefined, {numeric: true}));

  const nodeRows = nodes.map(n => ({name: n.name, online: true, cpu: n.cpu(now), cores: n.cores,
    used: Math.round(n.capacity * n.mem(now)), capacity: n.capacity, uptime: n.uptime + Math.floor(now / 1000) % 86400,
    vms: runningVMs.filter(v => v.node === n.name).length}));
  const cores = nodes.reduce((s, n) => s + n.cores, 0);
  const capacity = nodes.reduce((s, n) => s + n.capacity, 0);
  const load = t => nodes.reduce((s, n) => s + n.cores * n.cpu(t), 0) / cores;
  const ram = t => nodes.reduce((s, n) => s + n.capacity * n.mem(t), 0) / capacity;
  const data = {name: 'Foundry', quorum: true, nodes: nodeRows, cpu: load(now), used: Math.round(ram(now) * capacity), capacity,
    online: nodes.length, runningVMs, running: runningVMs.length, containers: 6, total: 11};

  const history = [];
  for (let at = now - now % 5000 - 595000; at <= now; at += 5000) history.push({at, cpu: load(at), ram: ram(at)});
  window.proxmoxSample?.({at: now, sampleAt: now, issue: null, data, history});
})();
