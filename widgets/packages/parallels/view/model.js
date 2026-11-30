// Parallels view model: pure functions the view and tests share. A classic script, since
// views load their files with <script>; it sets globalThis.parallelsModel.
(() => {
  // Which composition a placement gets, from the frame's size in reference-canvas px
  // (1920 × 540 is the whole Edge). See DESIGN.md → Layouts.
  function layoutFor(width, height, scale = 1) {
    const w = width / (scale || 1), h = height / (scale || 1);
    if (h < 400) return 'rows';
    if (w >= 1600) return 'full';
    if (w >= 1100) return 'featured';
    if (w >= 800) return 'half';
    if (w >= 560) return 'column';
    return 'narrow';
  }

  const STATUS = {
    running: ['Running', 'run'], suspended: ['Suspended', 'sus'], paused: ['Paused', 'sus'], stopped: ['Stopped', 'off'],
    starting: ['Starting…', 'busy'], stopping: ['Stopping…', 'busy'], suspending: ['Suspending…', 'busy'], resuming: ['Resuming…', 'busy'],
    pausing: ['Pausing…', 'busy'], restoring: ['Restoring…', 'busy'], snapshoting: ['Snapshotting…', 'busy'], reverting: ['Going back…', 'busy'],
    deleting: ['Deleting…', 'busy'], resetting: ['Resetting…', 'busy'],
  };
  // The chip a VM shows: an action this widget started wins over Parallels' own state.
  function status(vm) {
    if (vm?.pending) return {label: vm.pending.label, tone: 'busy'};
    const [label, tone] = STATUS[vm?.status] || ['Unknown', 'off'];
    return {label, tone};
  }

  // The one action a card offers first, by state.
  const PRIMARY = {running: 'suspend', suspended: 'resume', paused: 'resume', stopped: 'start'};
  const LABELS = {start: 'Start', resume: 'Resume', suspend: 'Suspend', pause: 'Pause', shutdown: 'Shut down', restart: 'Restart', 'force-stop': 'Force stop…'};
  function primaryAction(vm) {
    const action = vm && !vm.pending ? PRIMARY[vm.status] : null;
    return action ? {action, label: LABELS[action]} : null;
  }
  // Power actions for the detail view, in order; each says whether it's available now.
  function powerActions(vm) {
    const running = vm?.status === 'running' && !vm.pending, paused = vm?.status === 'paused' && !vm.pending;
    return [
      {action: 'restart', label: LABELS.restart, enabled: running},
      {action: 'shutdown', label: LABELS.shutdown, enabled: running},
      {action: 'pause', label: LABELS.pause, enabled: running},
      {action: 'force-stop', label: LABELS['force-stop'], enabled: running || paused, danger: true},
    ];
  }
  // Actions that lose work or data ask first, in the card.
  const CONFIRM = new Set(['force-stop', 'switch', 'delete']);
  const needsConfirm = action => CONFIRM.has(action);
  function confirmation(vm, action, snapshot) {
    const name = vm?.name || 'This VM';
    if (action === 'force-stop') return {title: `Force stop ${name}?`, body: 'It stops at once, like pulling the power. Unsaved work in it is lost.', confirm: 'Force stop'};
    if (action === 'switch') return {title: `Go back to “${snapshot?.name || 'this snapshot'}”?`,
      body: `${name} returns to ${snapshotDate(snapshot?.date) || 'that moment'}. Anything since then is lost unless you snapshot it first.`, confirm: 'Go back', snapshotFirst: true};
    if (action === 'delete') return {title: `Delete “${snapshot?.name || 'this snapshot'}”?`, body: 'The VM stays as it is now. You can’t go back to this snapshot afterwards.', confirm: 'Delete'};
    return null;
  }

  const GB = 2 ** 30;
  // Bytes as "10.4 GB" (one decimal under 100, none above); null as "—".
  function bytes(value) {
    if (!Number.isFinite(value) || value < 0) return '—';
    const gb = value / GB;
    return (gb >= 100 ? Math.round(gb) : Math.round(gb * 10) / 10).toFixed(gb >= 100 ? 0 : 1).replace(/\.0$/, '') + ' GB';
  }
  const megabytes = mb => Number.isFinite(mb) ? bytes(mb * 2 ** 20) : '—';
  const percent = value => Number.isFinite(value) ? Math.round(Math.max(0, Math.min(100, value))) + '%' : '—';
  // Seconds as "6 d 18 h", "3 h 12 min", "12 min", "under 1 min".
  function uptime(secs) {
    if (!Number.isFinite(secs) || secs < 0) return '';
    const d = Math.floor(secs / 86400), h = Math.floor(secs % 86400 / 3600), m = Math.floor(secs % 3600 / 60);
    if (d) return `${d} d ${h} h`;
    if (h) return `${h} h ${m} min`;
    return m ? `${m} min` : 'under 1 min';
  }
  // prlctl's "2026-11-18 09:42:00" as "Nov 18 · 09:42".
  function snapshotDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(value || ''));
    if (!match) return '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${months[Number(match[2]) - 1] || ''} ${Number(match[3])} · ${match[4]}:${match[5]}`;
  }

  // The VMs a placement shows: ['*'] is all, else the chosen UUIDs in Parallels' order.
  function visible(vms, chosen) {
    const list = Array.isArray(vms) ? vms : [];
    if (!Array.isArray(chosen) || !chosen.length || chosen.includes('*')) return list;
    return list.filter(vm => chosen.includes(vm.uuid));
  }
  function counts(vms) {
    const list = Array.isArray(vms) ? vms : [];
    return {total: list.length, running: list.filter(vm => vm.status === 'running').length,
      suspended: list.filter(vm => vm.status === 'suspended' || vm.status === 'paused').length};
  }
  // The hero's line under the count.
  function heroLine(vms) {
    const c = counts(vms);
    return `of ${c.total} VM${c.total === 1 ? '' : 's'}` + (c.suspended ? ` · ${c.suspended} suspended` : '');
  }
  // Options for the placement's VM setting.
  const vmOptions = vms => (Array.isArray(vms) ? vms : []).map(vm => ({value: vm.uuid, label: vm.name, detail: `${vm.os} · ${status(vm).label}`}));
  // One-line facts: "Windows 11 · 4 vCPU · 8 GB · bridged".
  function facts(vm) {
    return [vm.os, Number.isFinite(vm.cpus) ? `${vm.cpus} vCPU` : '', megabytes(vm.memoryMB), vm.network && vm.network !== 'none' ? vm.network : '']
      .filter(part => part && part !== '—').join(' · ');
  }
  const toolsNote = vm => vm?.tools?.state === 'outdated' ? `Tools ${vm.tools.version || ''} · update`.replace('  ', ' ')
    : vm?.tools?.state === 'not installed' ? 'Parallels Tools not installed' : '';
  // Snapshot controls hide where Parallels gave no list (an Apple Virtualization VM, say).
  const canSnapshot = vm => Array.isArray(vm?.snapshots);

  // Which focused VM to keep: the one chosen before if still shown, else the first running.
  function focusFor(vms, previous) {
    if (vms.some(vm => vm.uuid === previous)) return previous;
    return (vms.find(vm => vm.status === 'running') || vms[0])?.uuid ?? null;
  }

  // Points for the load chart's SVG polyline, in a viewBox of width × height.
  function chartPoints(history, key, width, height, span = 600000) {
    const all = Array.isArray(history) ? history : [], list = all.filter(p => Number.isFinite(p?.[key]));
    if (!list.length) return '';
    const end = all.at(-1).at;
    return list.map(p => {
      const x = Math.max(0, width - (end - p.at) / span * width), y = height - Math.max(0, Math.min(100, p[key])) / 100 * height;
      return `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`;
    }).join(' ');
  }

  globalThis.parallelsModel = {layoutFor, status, primaryAction, powerActions, needsConfirm, confirmation, bytes, megabytes, percent,
    uptime, snapshotDate, visible, counts, heroLine, vmOptions, facts, toolsNote, canSnapshot, focusFor, chartPoints, LABELS};
})();
