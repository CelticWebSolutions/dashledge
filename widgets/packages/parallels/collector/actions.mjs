// What the view may ask Parallels to do. Every request names an action from a fixed list
// and a VM by UUID; both are checked against the latest listing before anything runs,
// and each maps to a fixed argument list. VM names never reach prlctl (a name can start
// with "-"), and snapshot IDs must be that VM's own. One action runs per VM at a time.
import {isUuid} from './prlctl.mjs';

// action → argv after the UUID, the states it may start from, the states that end it,
// how long prlctl may take, and how long the VM may take to get there.
export const POWER = {
  start: {args: ['start'], from: ['stopped'], to: ['running'], verb: 'start'},
  resume: {args: ['resume'], from: ['suspended', 'paused'], to: ['running'], verb: 'resume'},
  suspend: {args: ['suspend'], from: ['running'], to: ['suspended'], verb: 'suspend'},
  pause: {args: ['pause'], from: ['running'], to: ['paused'], verb: 'pause'},
  shutdown: {args: ['stop', '--acpi'], from: ['running'], to: ['stopped'], verb: 'shut down'},
  restart: {args: ['restart'], from: ['running'], to: ['running'], verb: 'restart'},
  'force-stop': {args: ['stop', '--kill'], from: ['running', 'paused'], to: ['stopped'], verb: 'force stop'},
};
// The view shows these while an action runs.
export const PENDING_LABEL = {start: 'Starting…', resume: 'Resuming…', suspend: 'Suspending…', pause: 'Pausing…',
  shutdown: 'Shutting down…', restart: 'Restarting…', 'force-stop': 'Stopping…', take: 'Taking snapshot…',
  switch: 'Going back…', delete: 'Deleting snapshot…'};
export const SETTLE_MS = 90000;
const COMMAND_MS = 120000, SNAPSHOT_MS = 600000;

// A snapshot name: 1–64 characters, no control characters, not starting with "-".
export function snapshotName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (!name || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name) || name.startsWith('-')) return null;
  return name;
}

export class Refusal extends Error {}

// `exec(args, options)` runs prlctl; `listing()` returns the latest VMs; `snapshots(uuid)`
// that VM's snapshots; `changed()` asks the collector to read again soon.
export function createActions({exec, listing, snapshots, changed = () => {}, now = Date.now}) {
  const pending = new Map(), errors = new Map();

  function vmFor(uuid) {
    if (!isUuid(uuid)) throw new Refusal('Choose a virtual machine');
    const vm = listing().find(v => v.uuid === uuid.toLowerCase());
    if (!vm) throw new Refusal('That virtual machine is gone');
    if (pending.has(vm.uuid)) throw new Refusal('Wait for the current action to finish');
    return vm;
  }

  async function perform(vm, action, args, {timeout, settle}) {
    errors.delete(vm.uuid);
    pending.set(vm.uuid, {action, label: PENDING_LABEL[action], since: now(), settle});
    changed();
    try {
      await exec(args, {timeout});
      if (!settle) pending.delete(vm.uuid);
    } catch (error) {
      pending.delete(vm.uuid);
      const message = error?.code === 'timeout' ? 'Parallels didn’t answer in time' : 'Parallels refused the request';
      errors.set(vm.uuid, {action, message, at: now()});
    }
    changed();
  }

  // {vm, action}
  async function power({vm: uuid, action} = {}) {
    const step = Object.hasOwn(POWER, action) ? POWER[action] : null;
    if (!step) throw new Refusal('Unknown action');
    const vm = vmFor(uuid);
    if (!step.from.includes(vm.status)) throw new Refusal(`${vm.name} can’t ${step.verb} while it’s ${vm.status}`);
    // A restart ends in the state it started from, so the command finishing settles it.
    const settle = action === 'restart' ? null : {to: step.to, deadline: now() + SETTLE_MS, verb: step.verb};
    await perform(vm, action, [step.args[0], vm.uuid, ...step.args.slice(1)], {timeout: COMMAND_MS, settle});
  }

  // {vm, action: 'take', name} | {vm, action: 'switch' | 'delete', id}. `allow` limits the
  // actions one command may ask for: `snapshot` (touch-gated) can't take, `take-snapshot` only can.
  async function snapshot({vm: uuid, action, name, id} = {}, allow = ['take', 'switch', 'delete']) {
    if (!['take', 'switch', 'delete'].includes(action) || !allow.includes(action)) throw new Refusal('Unknown action');
    const vm = vmFor(uuid);
    if (action === 'take') {
      const clean = snapshotName(name);
      if (!clean) throw new Refusal('Name the snapshot in up to 64 characters');
      return perform(vm, action, ['snapshot', vm.uuid, '--name', clean], {timeout: SNAPSHOT_MS});
    }
    if (!isUuid(id)) throw new Refusal('Choose a snapshot');
    const own = (await snapshots(vm.uuid)).find(s => s.id === id.replace(/^\{|\}$/g, '').toLowerCase());
    if (!own) throw new Refusal('That snapshot is gone');
    return perform(vm, action, [action === 'switch' ? 'snapshot-switch' : 'snapshot-delete', vm.uuid, '--id', own.id], {timeout: SNAPSHOT_MS});
  }

  // Called with every fresh listing: an action ends when the VM reaches its target
  // state, or fails when it hasn't by the deadline.
  function settle(vms) {
    for (const [uuid, job] of pending) {
      const vm = vms.find(v => v.uuid === uuid);
      if (!job.settle) continue;
      if (!vm) { pending.delete(uuid); continue; }
      if (job.settle.to.includes(vm.status)) pending.delete(uuid);
      else if (now() > job.settle.deadline) {
        pending.delete(uuid);
        errors.set(uuid, {action: job.action, message: `${vm.name} didn’t ${job.settle.verb} in ${Math.round(SETTLE_MS / 1000)} seconds`, at: now()});
      }
    }
    for (const uuid of errors.keys()) if (!vms.some(v => v.uuid === uuid)) errors.delete(uuid);
  }

  // What the view shows per VM: {pending: {action, label, since}, error: {action, message, at}}
  function stateFor(uuid) {
    const job = pending.get(uuid), error = errors.get(uuid);
    return {pending: job ? {action: job.action, label: job.label, since: job.since} : null, error: error || null};
  }
  const dismiss = uuid => errors.delete(uuid);

  return {power, snapshot, settle, stateFor, dismiss, busy: () => pending.size > 0};
}
