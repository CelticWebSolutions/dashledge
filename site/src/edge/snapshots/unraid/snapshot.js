// Demo stand-in for the Unraid collector's snapshot.js: a home server called Vault.
// Every reading is a smooth function of the clock, so each poll continues the last one.
(() => {
  const now = Date.now();
  const wave = (speed, phase) => t => {
    const x = t / 1000 * speed + phase;
    return ((Math.sin(x) + Math.sin(x * 2.3 + 1.7) * 0.5 + Math.sin(x * 5.1 + 0.4) * 0.25) / 1.75) * 0.5 + 0.5;
  };
  const between = (lo, hi, speed, phase) => { const w = wave(speed, phase); return t => lo + (hi - lo) * w(t); };
  const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
  const TB = 1e12, MiB = 2 ** 20;

  const cpu = between(9, 38, 0.05, 1.3), ram = between(46, 52, 0.012, 4.1), temp = between(41, 49, 0.03, 2.2);
  const rx = between(2.2e6, 38e6, 0.09, 0.7), tx = between(0.4e6, 9e6, 0.11, 3.3);
  const system = {hostname: 'vault', version: '7.1.4', cpu_usage_percent: round(cpu(now)), ram_usage_percent: round(ram(now)),
    cpu_temp_celsius: Math.round(temp(now)), uptime_seconds: 3888000 + Math.floor(now / 1000) % 86400};

  // Eight bays: two parity, six data, one asleep. Plus a mirrored NVMe cache pool and the boot stick.
  const data = [
    ['disk1', 'WDC WUH722020BLE6L4', 'sdc', 20, 0.81, 34, 'active'],
    ['disk2', 'WDC WUH722020BLE6L4', 'sdd', 20, 0.78, 35, 'active'],
    ['disk3', 'ST18000NM000J-2TV103', 'sde', 18, 0.74, 33, 'active'],
    ['disk4', 'ST18000NM000J-2TV103', 'sdf', 18, 0.69, 36, 'active'],
    ['disk5', 'TOSHIBA MG10ACA20TE', 'sdg', 20, 0.52, 0, 'standby'],
    ['disk6', 'TOSHIBA MG10ACA20TE', 'sdh', 20, 0.31, 34, 'active'],
  ];
  const disks = [
    {name: 'parity', model: 'WDC WUH722222ALE6L4', device: 'sda', role: 'parity', status: 'DISK_OK', temperature_celsius: 36, smart_status: 'PASSED', smart_errors: 0, spin_state: 'active'},
    {name: 'parity2', model: 'WDC WUH722222ALE6L4', device: 'sdb', role: 'parity', status: 'DISK_OK', temperature_celsius: 37, smart_status: 'PASSED', smart_errors: 0, spin_state: 'active'},
    ...data.map(([name, model, device, size, used, temperature, spin]) => ({name, model, mount_point: '/mnt/' + name, device, role: 'data',
      status: 'DISK_OK', temperature_celsius: temperature, smart_status: 'PASSED', smart_errors: 0, spin_state: spin,
      used_bytes: Math.round(size * used * TB), free_bytes: Math.round(size * (1 - used) * TB)})),
    {name: 'cache', model: 'Samsung SSD 990 PRO 2TB', mount_point: '/mnt/cache', device: 'nvme0n1', role: 'cache', status: 'DISK_OK',
      temperature_celsius: 44, smart_status: 'PASSED', smart_errors: 0, spin_state: 'active', used_bytes: 0.74e12, free_bytes: 1.26e12},
    {name: 'cache2', model: 'Samsung SSD 990 PRO 2TB', mount_point: '/mnt/cache', device: 'nvme1n1', role: 'cache', status: 'DISK_OK',
      temperature_celsius: 43, smart_status: 'PASSED', smart_errors: 0, spin_state: 'active', used_bytes: 0.74e12, free_bytes: 1.26e12},
    {name: 'flash', model: 'SanDisk Ultra Fit', mount_point: '/boot', device: 'sdi', role: 'boot', status: 'DISK_OK', smart_status: '', spin_state: 'active'},
  ];
  const total = data.reduce((s, d) => s + d[3] * TB, 0), free = data.reduce((s, d) => s + d[3] * (1 - d[4]) * TB, 0);
  const array = {state: 'STARTED', used_percent: round(100 * (1 - free / total)), free_bytes: free, total_bytes: total,
    parity_valid: true, num_data_disks: 6, num_parity_disks: 2};

  // Running containers: names and images that match the icons the view ships.
  const apps = [
    ['emby', 'emby/embyserver:latest', 'Up 12 days', 4, 22, 1830],
    ['sonarr', 'lscr.io/linuxserver/sonarr:latest', 'Up 12 days (healthy)', 0.6, 3, 412],
    ['radarr', 'lscr.io/linuxserver/radarr:latest', 'Up 12 days (healthy)', 0.5, 3, 388],
    ['sabnzbd', 'binhex/arch-sabnzbd:latest', 'Up 3 days', 2, 18, 296],
    ['unmanic', 'josh5/unmanic:latest', 'Up 12 days', 6, 34, 1240],
    ['nextcloud', 'lscr.io/linuxserver/nextcloud:latest', 'Up 12 days', 0.8, 4, 640],
    ['postgresql', 'postgres:16-alpine', 'Up 12 days (healthy)', 0.4, 2.5, 214],
    ['redis', 'redis:7-alpine', 'Up 12 days', 0.2, 0.9, 38],
    ['audiobookshelf', 'ghcr.io/advplyr/audiobookshelf:latest', 'Up 9 days', 0.3, 1.6, 182],
    ['nginx-proxy-manager', 'jlesage/nginx-proxy-manager:latest', 'Up 12 days', 0.3, 1.2, 156],
    ['gluetun', 'qmcgaw/gluetun:latest', 'Up 3 days (healthy)', 0.2, 1.1, 46],
    ['speedtest-tracker', 'henrywhitaker3/speedtest-tracker:latest', 'Up 12 days', 0.1, 0.6, 92],
    ['mosquitto-mqtt', 'eclipse-mosquitto:2', 'Up 12 days', 0.1, 0.3, 9],
  ].map(([name, image, status, lo, hi, mem], i) => ({name, image, status, cpu: between(lo, hi, 0.04 + i * 0.006, i * 1.9),
    mem: between(mem * 0.94, mem * 1.06, 0.01 + i * 0.002, i * 0.7)}));
  const docker = apps.map(c => ({name: c.name, image: c.image, state: 'running', status: c.status,
    cpu_percent: round(c.cpu(now), 2), memory_usage_bytes: Math.round(c.mem(now) * MiB)}));

  // History: system every 10 s and network every 6 s for 5 minutes; container samples every 20 s.
  const series = (step, span, make) => { const out = []; for (let at = now - span; at <= now; at += step) out.push(make(at)); return out; };
  const trendSystem = series(10000, 300000, at => ({at, cpu: cpu(at), mem: ram(at)}));
  const history = series(6000, 300000, at => ({at, rx: rx(at), tx: tx(at)}));
  const dockerTrends = Object.fromEntries(apps.map(c => [c.name, series(20000, 300000, at => ({at, cpu: c.cpu(at), mem: c.mem(at) * MiB}))]));
  // Disk activity: a nightly-ish mover burst on the array, steady writes on the cache pool.
  const read = between(4e6, 92e6, 0.004, 0.2), write = between(1e6, 38e6, 0.005, 2.4);
  const poolRead = between(12e6, 140e6, 0.006, 1.1), poolWrite = between(6e6, 64e6, 0.007, 3.9);
  const diskTrend = [];
  for (let at = now - now % 60000 - 1740000; at <= now; at += 60000) {
    const r = read(at), w = write(at);
    const devices = Object.fromEntries(data.filter(d => d[6] === 'active').map(([name], i) =>
      [name, {read: r * (0.12 + 0.05 * Math.sin(i + at / 1e6)), write: w * (0.14 + 0.04 * Math.cos(i + at / 1e6))}]));
    devices.parity = {read: r * 0.08, write: w * 0.95};
    devices.cache = {read: poolRead(at) / 2, write: poolWrite(at) / 2};
    diskTrend.push({at, start: at - 60000, read: r, write: w, poolRead: poolRead(at), poolWrite: poolWrite(at), devices});
  }

  const sections = {
    system: {at: now, value: system},
    array: {at: now, value: array},
    network: {at: now, value: {name: 'br0', rx_bytes_per_sec: rx(now), tx_bytes_per_sec: tx(now), errors_received: 0, errors_sent: 0}},
    disks: {at: now, value: disks},
    docker: {at: now, value: docker},
  };
  window.serverSnapshot?.({kind: 'unraid', at: now, sections, history, trends: {system: trendSystem, disk: diskTrend, docker: dockerTrends}});
})();
