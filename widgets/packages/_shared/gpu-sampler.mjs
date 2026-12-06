// GPU load from wherever a GPU actually is: this computer, or another machine over SSH.
// Shared by the ComfyUI and Proxmox collectors. Nothing here imports the collector
// context, so the parsers and probe order can be tested directly.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hostname } from "node:os";
import { join, win32 } from "node:path";

const run = promisify(execFile);

export const validTarget = value => typeof value === "string" && /^(?:[a-z_][a-z0-9_.-]*@)?[a-z0-9][a-z0-9.-]*$/i.test(value);
// A 0–100 reading from a number or the first number in a string ("17", "17 %").
const percent = value => {
  const n = typeof value === "number" ? value : Number(String(value ?? "").match(/\d+(?:\.\d+)?/)?.[0] ?? NaN);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
};

// ---- Output parsers: each returns [{name, load}] and throws when it finds nothing ----

export const nvidiaQuery = "nvidia-smi --query-gpu=uuid,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits";
export function parseNvidia(output) {
  const numeric = v => { const n = v.trim() === "" ? NaN : Number(v); return Number.isFinite(n) && n >= 0 ? n : null; };
  const devices = [];
  for (const line of output.trim().split(/\r?\n/)) {
    const fields = line.split(",").map(s => s.trim());
    if (fields.length !== 7 || !fields[0].startsWith("GPU-")) continue;
    const [uuid, name] = fields;
    const [load, used, total, temp, watts] = fields.slice(2).map(numeric);
    devices.push({uuid, name, load, used, total, temp, watts});
  }
  if (!devices.length) throw Error("No NVIDIA readings");
  return devices;
}

// amd-smi metric --usage --json: [{gpu, usage: {gfx_activity: {value}}}]
export function parseAmdSmi(output) {
  const rows = JSON.parse(output);
  const devices = (Array.isArray(rows) ? rows : [rows]).map((row, i) => ({
    name: "AMD GPU " + (row.gpu ?? i),
    load: percent(row.usage?.gfx_activity?.value ?? row.usage?.gfx_activity ?? row.usage?.gfx_usage?.value),
  })).filter(d => d.load != null);
  if (!devices.length) throw Error("No AMD readings");
  return devices;
}

// rocm-smi --showuse --json: {card0: {"GPU use (%)": "12"}}
export function parseRocm(output) {
  const devices = Object.entries(JSON.parse(output))
    .filter(([key]) => /^card\d+$/.test(key))
    .map(([key, row]) => ({name: "AMD GPU " + key.slice(4), load: percent(row["GPU use (%)"])}))
    .filter(d => d.load != null);
  if (!devices.length) throw Error("No ROCm readings");
  return devices;
}

// xpu-smi stats -d 0 -j: {device_level: [{metrics_type: "XPUM_STATS_GPU_UTILIZATION", value}]}
export function parseXpu(output) {
  const stats = JSON.parse(output);
  const row = stats.device_level?.find(m => m.metrics_type === "XPUM_STATS_GPU_UTILIZATION");
  const load = percent(row?.value);
  if (load == null) throw Error("No Intel readings");
  return [{name: "Intel GPU " + (stats.device_id ?? 0), load}];
}

// ioreg -r -c IOAccelerator -d 1: "Device Utilization %"=37 inside PerformanceStatistics, with the
// chip ("model" = "Apple M3 Ultra") and "gpu-core-count" in the same accelerator's block.
export function parseIoreg(output) {
  const devices = String(output).split(/^\+-o /m).filter(block => /"Device Utilization %"/.test(block))
    .map((block, i) => {
      const chip = block.match(/"model"\s*=\s*"([^"]{1,80})"/)?.[1];
      const cores = Number(block.match(/"gpu-core-count"\s*=\s*(\d{1,5})\b/)?.[1]);
      return {name: "Apple GPU" + (i ? " " + (i + 1) : ""), load: percent(block.match(/"Device Utilization %"\s*=\s*(\d+)/)[1]),
        ...(chip ? {chip} : {}), ...(cores > 0 ? {cores} : {})};
    })
    .filter(d => d.load != null);
  if (!devices.length) throw Error("No Apple GPU readings");
  return devices;
}

// Windows GPU Engine counters summed per adapter, printed as one number per line.
export const windowsCounters = "(Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage').CounterSamples | Measure-Object CookedValue -Sum | ForEach-Object { [math]::Round([math]::Min(100, $_.Sum), 1) }";
export const windowsQuery = "powershell -NoProfile -Command \"" + windowsCounters + "\"";
export function parseWindows(output) {
  const load = percent(output.trim().split(/\r?\n/).at(-1));
  if (load == null) throw Error("No Windows GPU readings");
  return [{name: "GPU", load}];
}

// Tried in order on a remote host until one answers; the winner is remembered.
export const probes = [
  {tool: "nvidia-smi", command: nvidiaQuery, parse: parseNvidia},
  {tool: "amd-smi", command: "amd-smi metric --usage --json", parse: parseAmdSmi},
  {tool: "rocm-smi", command: "rocm-smi --showuse --json", parse: parseRocm},
  {tool: "xpu-smi", command: "xpu-smi stats -d 0 -j", parse: parseXpu},
  {tool: "ioreg", command: "ioreg -r -c IOAccelerator -d 1", parse: parseIoreg},
  {tool: "Windows counters", command: windowsQuery, parse: parseWindows},
];

// Windows' own OpenSSH client can't share connections, so it opens one per reading.
export function sshArgs(socketDir, target, identityFile, command, platform = process.platform) {
  const shared = platform === "win32" ? [] : ["-o", "ControlMaster=auto", "-o", "ControlPersist=30", "-o", "ControlPath=" + join(socketDir, "%C")];
  return ["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ClearAllForwardings=yes",
    "-o", "ForwardAgent=no", "-o", "ConnectTimeout=3", ...shared,
    ...(identityFile ? ["-o", "IdentitiesOnly=yes", "-i", identityFile] : []), target, command];
}

// The system's own ssh, never one found on PATH.
export function sshProgram(platform = process.platform, env = process.env) {
  return platform === "win32" ? win32.join(env.SystemRoot || "C:\\Windows", "System32", "OpenSSH", "ssh.exe") : "/usr/bin/ssh";
}

// Run a command on `target` over SSH. `exec` and `platform` are injectable for tests.
export function remote(socketDir, exec = run, platform = process.platform) {
  return (target, identityFile, command) => {
    if (!validTarget(target)) return Promise.reject(Error("Invalid SSH destination"));
    return exec(sshProgram(platform), sshArgs(socketDir, target, identityFile, command, platform), {timeout: 4500, maxBuffer: 262144})
      .then(r => r.stdout);
  };
}

// Sample a remote GPU, detecting which tool the host has. Returns {tool, devices}.
export function remoteSampler(execRemote) {
  const known = new Map(); // target → probe index that answered
  return async function sample(target, identityFile) {
    const start = known.get(target);
    const order = start == null ? probes.map((_, i) => i) : [start, ...probes.map((_, i) => i).filter(i => i !== start)];
    let lastError = Error("No GPU tool answered");
    for (const index of order) {
      try {
        const devices = probes[index].parse(await execRemote(target, identityFile, probes[index].command));
        known.set(target, index);
        return {tool: probes[index].tool, devices};
      } catch (error) {
        lastError = error;
        if (/Invalid SSH|Permission denied|Host key|Connection refused|timed out|Could not resolve/i.test(String(error.stderr || error.message))) break;
      }
    }
    known.delete(target);
    throw lastError;
  };
}

// GPU tools on this computer, each started from an argument list, in the order they're tried.
// Windows starts each from its full path: a bare name is looked for in the current folder first.
export function localProbes(platform = process.platform, env = process.env) {
  const nvidia = file => ({tool: "nvidia-smi", file, args: nvidiaQuery.split(" ").slice(1), parse: parseNvidia});
  if (platform === "darwin") // Read the way the Mac's own instruments read it.
    return [{tool: "ioreg", file: "/usr/sbin/ioreg", args: ["-r", "-c", "IOAccelerator", "-d", "1"], parse: parseIoreg}];
  if (platform === "linux") return [nvidia("nvidia-smi"),
    {tool: "amd-smi", file: "amd-smi", args: ["metric", "--usage", "--json"], parse: parseAmdSmi},
    {tool: "rocm-smi", file: "rocm-smi", args: ["--showuse", "--json"], parse: parseRocm},
    {tool: "xpu-smi", file: "xpu-smi", args: ["stats", "-d", "0", "-j"], parse: parseXpu}];
  if (platform === "win32") {
    const system32 = win32.join(env.SystemRoot || "C:\\Windows", "System32");
    return [nvidia(win32.join(system32, "nvidia-smi.exe")),
      nvidia(win32.join(env.ProgramFiles || "C:\\Program Files", "NVIDIA Corporation", "NVSMI", "nvidia-smi.exe")),
      {tool: "Windows counters", file: win32.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"),
        args: ["-NoProfile", "-NonInteractive", "-Command", windowsCounters], parse: parseWindows}];
  }
  return [];
}

// Sample this computer's GPU, detecting which tool it has. Returns {tool, devices}.
export function localSampler(platform = process.platform, exec = run, env = process.env) {
  const tools = localProbes(platform, env);
  let known = null; // index of the tool that answered
  return async function sample() {
    const order = known == null ? tools.map((_, i) => i) : [known, ...tools.map((_, i) => i).filter(i => i !== known)];
    let lastError = Error("No GPU tool on this computer");
    for (const index of order) {
      const probe = tools[index];
      try {
        const {stdout} = await exec(probe.file, probe.args, {timeout: 4500, maxBuffer: 1 << 20, windowsHide: true});
        const devices = probe.parse(stdout);
        known = index;
        return {tool: probe.tool, devices};
      } catch (error) {
        lastError = error;
      }
    }
    known = null;
    throw lastError;
  };
}

// Is this address served by this computer?
export function isThisComputer(host, machine = hostname()) {
  const name = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  const local = machine.toLowerCase().replace(/\.local$/, "");
  return ["localhost", "::1", "0.0.0.0"].includes(name) || /^127\./.test(name) || name === local || name === local + ".local";
}
