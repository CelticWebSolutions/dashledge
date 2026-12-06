// The update dialog: opened by the automatic update check (updater.rs) instead of installing
// on its own. It shows what's new since the installed version and lets the user install now,
// later, or skip this version. Release notes go in as text, never HTML.
import {parseNotes, downloadSize, releaseDate} from './update-notes.js';
import {updateView} from './update-status.js';
import {system} from './platform.js';

// Only the Mac installs an update in place. Windows and Linux open the release's download
// page instead (updater.rs `install`), so the dialog says that, as Settings does.
export function installCopy(os) {
  if (os === 'macos') return {
    button: 'Install and Relaunch',
    note: 'Installing quits Dashledge and opens the new version. Your pages, widgets and connections stay as they are.',
    starting: 'Starting the update…',
  };
  return {
    button: 'Open Download Page',
    note: 'The release’s download page opens. Download the new version there and install it. Your pages, widgets and connections stay as they are.',
    starting: 'Opening the download page…',
  };
}
const copy = installCopy(system);

const invoke = (cmd, args) => window.__TAURI__.core.invoke(cmd, args);
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const buttons = () => ['update-skip', 'update-later', 'update-install'].map($);
let installing = false;

function release(entry) {
  const box = el('article', 'release');
  const head = el('div', 'release-head');
  head.append(el('strong', '', 'Dashledge ' + entry.version));
  const date = releaseDate(entry.date);
  if (date) { const time = el('time', '', date); time.dateTime = entry.date; head.append(time); }
  box.append(head);
  const {groups, paragraphs} = parseNotes(entry.notes);
  for (const text of paragraphs) box.append(el('p', '', text));
  for (const group of groups) {
    const list = el('ul');
    for (const item of group.items) list.append(el('li', '', item));
    box.append(el('h3', '', group.title), list);
  }
  if (!groups.length && !paragraphs.length) box.append(el('p', 'empty', 'Fixes and improvements.'));
  return box;
}

function show(offer) {
  if (!offer) {
    $('update-title').textContent = 'No update is waiting';
    $('update-sub').textContent = 'Dashledge checks for updates at launch and daily.';
    $('update-releases').append(el('p', 'empty', 'Nothing to install right now.'));
    $('update-warning').hidden = true;
    $('update-skip').hidden = $('update-install').hidden = true;
    $('update-later').textContent = 'Close';
    return;
  }
  $('update-title').textContent = `Dashledge ${offer.version} is available`;
  const size = downloadSize(offer.size);
  $('update-sub').textContent = `You have ${offer.current}.` + (size ? ` The download is ${size}.` : '');
  $('update-releases').replaceChildren(...offer.releases.map(release));
}

function progress(status) {
  const view = updateView(status), bar = $('update-progress');
  $('update-progress-row').hidden = false;
  const line = $('update-status');
  line.textContent = view.text;
  line.className = status?.state === 'failed' ? 'warning' : '';
  bar.hidden = !view.busy;
  if (view.bar === 'indeterminate') bar.removeAttribute('value');
  else if (view.busy) bar.value = view.bar;
}

async function poll() {
  while (installing) {
    try { progress(await invoke('update_status')); } catch {}
    await new Promise(done => setTimeout(done, 250));
  }
}

async function choose(choice) {
  if (installing) return;
  if (choice !== 'install') {
    try { await invoke('update_choice', {choice}); } catch (e) { progress({state: 'failed', message: String(e)}); }
    return;
  }
  installing = true;
  for (const button of buttons()) button.disabled = true;
  progress({state: 'checking', message: copy.starting});
  poll();
  try {
    // On success the Mac's updater quits Dashledge and opens the new version, so this rarely
    // returns there. Elsewhere the download page opens and the dialog closes.
    await invoke('update_choice', {choice: 'install'});
  } catch (e) {
    installing = false;
    let status = null;
    try { status = await invoke('update_status'); } catch {}
    progress(status?.state === 'failed' ? status : {state: 'failed', message: 'Update failed. ' + e});
    for (const button of buttons()) button.disabled = false;
    $('update-install').textContent = 'Try Again';
  }
}

// Tests import this module for `installCopy` without a page.
if (globalThis.document) {
  // Worded before the offer arrives, so the window never shows the Mac's text elsewhere.
  $('update-install').textContent = copy.button;
  $('update-warning').textContent = copy.note;
  $('update-skip').onclick = () => choose('skip');
  $('update-later').onclick = () => choose('later');
  $('update-install').onclick = () => choose('install');
  addEventListener('keydown', event => { if (event.key === 'Escape' && !installing) choose('later'); });

  invoke('update_offer').then(show).catch(e => progress({state: 'failed', message: String(e)}))
    .finally(() => $('update-install').focus());
}
