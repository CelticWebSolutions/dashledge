// Parallels detail view: one VM's snapshots, power actions and settings. widget.js calls
// `parallelsDetail.build(vm, context)` and places what it returns. Destructive actions
// (go back to a snapshot, delete one, force stop) ask first, inside the view, never in a sheet.
(() => {
  const M = window.parallelsModel;
  // The open confirmation and the selected snapshot, kept across the 2-second redraws.
  let state = {uuid: null, selected: null, confirm: null};

  function reset(uuid) { if (state.uuid !== uuid) state = {uuid, selected: null, confirm: null}; }
  const sorted = list => [...list].sort((a, b) => String(a.date).localeCompare(String(b.date)));

  function build(vm, c) {
    reset(vm.uuid);
    const {h, append, button, chip, mark} = c;
    const redraw = () => c.rerender();

    const head = h('header', 'pl-head pl-detail-head');
    append(head, button('Back', {kind: 'square', glyph: 'back', aria: 'Back to all VMs', onTap: () => { state = {uuid: null, selected: null, confirm: null}; c.close(); }}),
      mark(), h('strong', 'pl-name', vm.name), chip(vm), h('span', 'pl-sub pl-push pl-detail-facts', [M.facts(vm),
        vm.diskUsedBytes ? `${M.bytes(vm.diskUsedBytes)} / ${M.megabytes(vm.diskMB)} disk` : ''].filter(Boolean).join(' · ')));

    // Snapshots
    const snaps = h('section', 'pl-card pl-snaps');
    const snapHead = h('div', 'pl-vm-top');
    snapHead.append(h('h2', 'pl-title', 'Snapshots'));
    if (M.canSnapshot(vm) && !vm.pending) snapHead.append(button('Take snapshot', {kind: 'primary', glyph: 'snapshot', aria: `Take a snapshot of ${vm.name}`, onTap: () => c.takeSnapshot(vm)}));
    snaps.append(snapHead);
    const list = h('div', 'pl-snap-list pl-scroll');
    list.dataset.scroll = 'snapshots';
    if (!M.canSnapshot(vm)) list.append(h('p', 'pl-facts', 'Parallels didn’t list snapshots for this VM. Apple Virtualization VMs may not support them.'));
    else if (!vm.snapshots.length) list.append(h('p', 'pl-facts', 'No snapshots yet. A snapshot saves this VM’s disk and memory, so you can come back to this moment.'));
    for (const snap of sorted(vm.snapshots || [])) {
      const selected = state.selected === snap.id;
      const item = h('div', 'pl-snap' + (selected ? ' pl-snap-on' : '') + (snap.current ? ' pl-snap-current' : ''));
      const pick = h('button', 'pl-snap-pick');
      pick.type = 'button';
      pick.setAttribute('aria-pressed', String(selected));
      append(pick, h('i', 'pl-snap-dot'), h('b', '', snap.name), h('small', '', [M.snapshotDate(snap.date), snap.current ? 'current' : ''].filter(Boolean).join(' · ')));
      pick.addEventListener('click', () => { state.selected = selected ? null : snap.id; state.confirm = null; redraw(); });
      item.append(pick);
      if (selected && !vm.pending) {
        const tools = h('div', 'pl-actions');
        append(tools,
          button('Go back here', {onTap: () => { state.confirm = {action: 'switch', id: snap.id}; redraw(); }}),
          button('Delete', {kind: 'square', glyph: 'trash', aria: `Delete snapshot ${snap.name}`, onTap: () => { state.confirm = {action: 'delete', id: snap.id}; redraw(); }}));
        item.append(tools);
      }
      list.append(item);
    }
    if (M.canSnapshot(vm)) {
      const now = h('div', 'pl-snap pl-snap-now');
      append(now, h('i', 'pl-snap-dot'), h('b', '', 'Now'), h('small', '', M.status(vm).label));
      list.append(now);
    }
    snaps.append(list);

    // Power
    const power = h('section', 'pl-card pl-power');
    power.append(h('h2', 'pl-title', 'Power'));
    const row = h('div', 'pl-actions pl-wrap');
    const primary = M.primaryAction(vm);
    if (primary) row.append(button(primary.label, {kind: 'primary', glyph: primary.action, aria: `${primary.label} ${vm.name}`, onTap: () => c.power(vm, primary.action)}));
    for (const item of M.powerActions(vm)) {
      if (primary && item.action === primary.action) continue;
      row.append(button(item.label, {kind: 'ghost', glyph: item.action, className: item.danger ? 'pl-warn' : '', disabled: !item.enabled,
        aria: `${item.label.replace('…', '')} ${vm.name}`,
        onTap: () => { if (M.needsConfirm(item.action)) { state.confirm = {action: item.action}; redraw(); } else c.power(vm, item.action); }}));
    }
    power.append(row);

    // Settings
    const settings = h('section', 'pl-card pl-settings');
    settings.append(h('h2', 'pl-title', 'Settings'));
    const facts = h('dl', 'pl-dl');
    const fact = (term, value) => append(facts, h('dt', '', term), h('dd', '', value));
    fact('Network', [vm.network, vm.ip].filter(Boolean).join(' · ') || '—');
    fact('Starts with Mac', vm.startup?.autostart ? 'On' : 'Off');
    if (vm.startup?.onWindowClose) fact('Closing its window', {suspend: 'Suspends', stop: 'Shuts down', keep: 'Keeps running', 'keep running': 'Keeps running'}[vm.startup.onWindowClose] || vm.startup.onWindowClose);
    fact('Pause when idle', vm.startup?.pauseIdle ? 'On' : 'Off');
    fact('TPM · encrypted', `${vm.security?.tpm ? 'Yes' : 'No'} · ${vm.security?.encrypted ? 'Yes' : 'No'}`);
    settings.append(facts);
    const tools = M.toolsNote(vm);
    if (tools) settings.append(h('p', 'pl-chip pl-sus pl-tools', vm.tools?.state === 'outdated' ? `${tools} inside ${vm.os}` : tools));

    const main = h('main', 'pl-main pl-detail');
    const side = h('div', 'pl-detail-side pl-scroll');
    side.dataset.scroll = 'detail-side';
    append(side, power, settings);
    append(main, snaps, side);

    const parts = [head, main];
    const alert = c.alertLine(vm);
    if (alert) parts.splice(1, 0, alert);
    if (state.confirm && !vm.pending) parts.push(confirmPanel(vm, c));
    return parts;
  }

  // The confirmation sits over the bottom of the view, inside the frame.
  function confirmPanel(vm, c) {
    const {h, append, button} = c;
    const snap = state.confirm.id ? (vm.snapshots || []).find(s => s.id === state.confirm.id) : null;
    if (state.confirm.id && !snap) { state.confirm = null; return null; }
    const words = M.confirmation(vm, state.confirm.action, snap);
    const panel = h('section', 'pl-confirm');
    panel.setAttribute('role', 'alertdialog');
    panel.setAttribute('aria-label', words.title);
    const text = h('div', 'pl-confirm-text');
    append(text, h('strong', '', words.title), h('p', '', words.body));
    const buttons = h('div', 'pl-actions');
    const go = () => {
      const {action, id} = state.confirm;
      state.confirm = null;
      state.selected = null;
      if (action === 'force-stop') c.power(vm, 'force-stop');
      else c.send('snapshot', {vm: vm.uuid, action, id});
      c.rerender();
    };
    append(buttons, button('Cancel', {onTap: () => { state.confirm = null; c.rerender(); }}),
      words.snapshotFirst && M.canSnapshot(vm) ? button('Snapshot first', {onTap: () => c.takeSnapshot(vm)}) : null,
      button(words.confirm, {kind: 'danger', onTap: go}));
    append(panel, text, buttons);
    return panel;
  }

  window.parallelsDetail = {build, _state: () => state};
})();
