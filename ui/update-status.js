// What Settings shows for Dashledge's own update check, from the `update_status` command:
// {state, message, progress}. Busy states poll quickly and show a progress bar.
const BUSY = new Set(['checking', 'downloading', 'verifying', 'installing']);

export const updateBusy = status => BUSY.has(status?.state);

// bar: null for no bar, 'indeterminate' while the length of a step is unknown, else 0…1.
// tone: the status tag colour Settings already uses (ok, accent, warning, muted).
export function updateView(status) {
  const state = status?.state || 'idle', message = status?.message || '';
  const bar = !BUSY.has(state) ? null
    : state === 'downloading' && Number.isFinite(status.progress) ? Math.min(1, Math.max(0, status.progress))
    : 'indeterminate';
  const tone = state === 'current' ? 'ok' : state === 'failed' ? 'warning' : state === 'available' ? 'accent' : 'muted';
  return {text: message || 'Checks for updates at launch and daily.', bar, tone, busy: bar !== null};
}

// The overview card already shows "Version x.y.z" above this line, so it says the short form.
export function updateSummary(status) {
  if (status?.state === 'current') return 'Up to date';
  return updateView(status).text;
}
