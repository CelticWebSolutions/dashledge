// Readings from the Mac's side: what each running VM's process uses. prlctl 27.1 has no
// statistics action, so CPU and memory come from `ps`, and they are labelled "on this Mac"
// (a VM's memory on the Mac includes video memory and overhead, so it can exceed its own).
//
//  - A Parallels-hypervisor VM runs in `prl_vm_app … --uuid {<uuid>}`.
//  - An Apple Virtualization VM (.macvm) runs in `com.apple.Virtualization.VirtualMachine`,
//    whose arguments don't name it; the .macvm bundle it holds open does (`lsof`).
import os from 'node:os';
import {run} from './prlctl.mjs';

const PS = ['/bin/ps', ['-axww', '-o', 'pid=,ppid=,etime=,time=,rss=,args=']];
const LSOF = '/usr/sbin/lsof', DU = '/usr/bin/du';

// `[[dd-]hh:]mm:ss` (etime) or `[[dd-]hh:]mm:ss.cc` (time) → seconds.
export function seconds(value) {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(String(value).trim());
  if (!match) return null;
  const [, days = 0, hours = 0, minutes, secs] = match;
  return Number(days) * 86400 + Number(hours) * 3600 + Number(minutes) * 60 + Number(secs);
}

// Each line: pid ppid etime time rss args…
export function parsePs(raw) {
  const rows = [];
  for (const line of String(raw).split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const [, pid, ppid, etime, time, rss, args] = match;
    rows.push({pid: Number(pid), ppid: Number(ppid), elapsed: seconds(etime), cpuTime: seconds(time), rssKB: Number(rss), args});
  }
  return rows;
}

const VM_APP = /\/prl_vm_app\s.*--uuid \{([0-9a-f-]{36})\}/i;
const APPLE_VM = /\/com\.apple\.Virtualization\.VirtualMachine(\s|$)/;

// Which process runs which VM. `homes` maps a .macvm bundle path to its VM's UUID;
// `owner(pid)` resolves an Apple VM process to that path, cached per PID.
export async function vmProcesses(rows, {homes, owner}) {
  const found = new Map();
  for (const row of rows) {
    const uuid = VM_APP.exec(row.args)?.[1]?.toLowerCase();
    if (uuid) found.set(uuid, row);
  }
  for (const row of rows.filter(r => APPLE_VM.test(r.args))) {
    const home = await owner(row.pid);
    const uuid = home && homes.get(home);
    if (uuid) found.set(uuid, row);
  }
  return found;
}

// `lsof -p <pid> -Fn` lines start with `n` for names; return the first .macvm bundle.
export function macvmBundle(raw) {
  for (const line of String(raw).split('\n')) {
    const match = /^n(\/.*?\.macvm\/)/.exec(line);
    if (match) return match[1];
  }
  return null;
}

export const HISTORY_MS = 10 * 60 * 1000;

// Keeps the previous CPU-time sample per process, the 10-minute load history and the
// occasional disk-usage reading.
export function createHost({exec = (bin, args, options) => run(bin, args, options), now = Date.now,
  cores = os.cpus().length || 1, totalMem = os.totalmem()} = {}) {
  const previous = new Map(), owners = new Map(), disk = new Map(), history = [];

  async function owner(pid) {
    if (owners.has(pid)) return owners.get(pid);
    const home = await exec(LSOF, ['-p', String(pid), '-Fn'], {timeout: 5000}).then(macvmBundle, () => null);
    owners.set(pid, home);
    return home;
  }

  // vms: [{uuid, status, cpus, kind, home}] → Map(uuid → {cpu, memoryBytes, upSeconds})
  async function sample(vms) {
    const at = now();
    const running = vms.filter(vm => vm.status === 'running' || vm.status === 'paused');
    const readings = new Map();
    if (running.length) {
      const rows = parsePs(await exec(...PS, {timeout: 5000}));
      const homes = new Map(running.filter(vm => vm.kind === 'macvm' && vm.home).map(vm => [vm.home, vm.uuid]));
      const procs = await vmProcesses(rows, {homes, owner});
      for (const pid of owners.keys()) if (!rows.some(r => r.pid === pid)) owners.delete(pid);
      for (const vm of running) {
        const proc = procs.get(vm.uuid);
        if (!proc) continue;
        const last = previous.get(vm.uuid);
        // Cores busy since the last sample of the same process; null until there are two.
        const share = last && last.pid === proc.pid && at > last.at && proc.cpuTime >= last.cpuTime
          ? (proc.cpuTime - last.cpuTime) / ((at - last.at) / 1000) : null;
        const cpu = share === null ? null : Math.min(100, Math.max(0, share / (vm.cpus || 1) * 100));
        previous.set(vm.uuid, {pid: proc.pid, cpuTime: proc.cpuTime, at, share: share ?? 0});
        readings.set(vm.uuid, {cpu, memoryBytes: proc.rssKB * 1024, upSeconds: proc.elapsed});
      }
    }
    for (const uuid of previous.keys()) if (!readings.has(uuid)) previous.delete(uuid);
    // The Mac's share: every VM's CPU over all cores, and their memory over the Mac's.
    const cpuShare = [...readings.keys()].reduce((sum, uuid) => sum + (previous.get(uuid)?.share || 0), 0);
    const memory = [...readings.values()].reduce((sum, r) => sum + r.memoryBytes, 0);
    history.push({at, cpu: Math.min(100, cpuShare / cores * 100), memory: totalMem ? Math.min(100, memory / totalMem * 100) : null});
    while (history.length && history[0].at < at - HISTORY_MS) history.shift();
    return readings;
  }

  // Disk space a VM's bundle uses, re-read at most every 10 minutes.
  async function diskUsed(vm) {
    if (!vm.home) return null;
    const cached = disk.get(vm.uuid);
    if (cached && now() - cached.at < HISTORY_MS) return cached.bytes;
    const bytes = await exec(DU, ['-sk', vm.home], {timeout: 20000})
      .then(raw => { const kb = Number(/^(\d+)/.exec(raw)?.[1]); return Number.isFinite(kb) ? kb * 1024 : null; }, () => cached?.bytes ?? null);
    disk.set(vm.uuid, {bytes, at: now()});
    return bytes;
  }

  return {sample, diskUsed, history, macMemory: totalMem};
}
