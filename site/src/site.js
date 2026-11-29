import {seed, layout, setColors, colors, defaultColors} from '/edge/host.js';
import {HIGHLIGHTS, TEXTS, followsColors} from '/app/placement-colors.js';
import {titles} from '/app/model.js';
import packages from '/edge/packages.js';

const $ = s => document.querySelector(s);
const masthead = $('.masthead');
const onScroll = () => masthead.classList.toggle('scrolled', scrollY > 8);
addEventListener('scroll', onScroll, {passive: true}); onScroll();
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;


// The newest release's version, from the same lookup /download uses.
fetch('/api/release').then(r => r.ok ? r.json() : null).then(info => {
  if (!info?.version) return;
  for (const el of document.querySelectorAll('[data-version]')) el.textContent = `Free · ${info.version}`;
}).catch(() => {});

// ── The live Edge ─────────────────────────────────────────────────────────────
const screen = $('#screen'), glass = $('#glass'), chips = $('#chips');
let frame = null;

function fit() {
  if (!frame) return;
  frame.style.transform = `scale(${glass.clientWidth / 2560})`;
}
new ResizeObserver(fit).observe(glass);

// ── Links to a widget: /?widget=weather opens the live Edge on that page, in view ──────
// The value can be a page id (weather), a page name (vault), any widget on a page (reminders opens
// Today, cpu opens System), a widget's title (unraid, comfyui) or one of a few everyday words.
const slug = v => String(v || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');
const aliases = {music: 'spotify', nowplaying: 'spotify', player: 'spotify', metrics: 'system', instruments: 'system',
  mac: 'system', stats: 'system', ai: 'plans', claude: 'plans', codex: 'plans', aiplans: 'plans', llm: 'omlx',
  mail: 'desk', calendar: 'desk', email: 'desk', mailcalendar: 'desk', stocks: 'markets', marketwatch: 'markets',
  todo: 'today', tasks: 'today', nas: 'unraid', server: 'unraid', homelab: 'proxmox', vm: 'proxmox', vms: 'proxmox',
  render: 'comfy', jellyfin: 'emby', media: 'emby', movies: 'emby', tv: 'emby'};
function pageFor(value) {
  const want = slug(value);
  if (!want) return null;
  const pages = layout.pages;
  const byId = pages.find(p => slug(p.id) === want) || pages.find(p => slug(p.name) === want);
  if (byId) return byId.id;
  if (aliases[want] && pages.some(p => p.id === aliases[want])) return aliases[want];
  // A widget's kind or title: prefer the page it fills alone.
  const holds = p => p.slots.some(s => slug(s.kind) === want || slug(packages.find(k => k.id === s.kind)?.title) === want);
  // The page it fills alone, else the page it leads (cpu opens System, not Studio), else any.
  const leads = p => slug(p.slots[0]?.kind) === want;
  return (pages.find(p => p.slots.length === 1 && holds(p)) || pages.find(p => leads(p)) || pages.find(holds))?.id || null;
}
const params = new URLSearchParams(location.search);
const linked = pageFor(params.get('widget') || params.get('page') || (location.hash.startsWith('#page=') ? location.hash.slice(6) : ''));

// Keep the address pointing at the page on the Edge, so it can be shared as it is.
function remember(id) {
  if (!id || !layout.pages.some(p => p.id === id)) return;
  const url = new URL(location.href);
  if (url.searchParams.get('widget') === id) return;
  url.searchParams.delete('page');
  url.searchParams.set('widget', id);
  history.replaceState(history.state, '', url);
}

function boot() {
  if (frame) return;
  seed(linked || layout.pages[0].id);
  frame = document.createElement('iframe');
  frame.title = 'Dashledge, running live with demo data';
  frame.src = '/app/stage.html';
  frame.addEventListener('load', () => { screen.querySelector('.boot')?.remove(); markCurrent(); });
  screen.append(frame);
  fit();
}

// Start the dashboard as it nears the viewport.
new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) boot();
}, {rootMargin: '400px'}).observe(glass);


// Page chips: choosing one writes edge.current, which the dashboard watches.
const current = () => localStorage.getItem('edge.current');
for (const p of layout.pages) {
  const b = document.createElement('button');
  b.className = 'chip'; b.type = 'button'; b.role = 'tab'; b.textContent = p.name; b.dataset.page = p.id;
  b.onclick = () => go(p.id);
  chips.append(b);
}
let touched = !!linked;
function markCurrent() {
  const id = current();
  if (touched && frame) remember(id);
  for (const c of chips.children) {
    const on = c.dataset.page === id;
    c.setAttribute('aria-selected', on);
    // Scroll only the chip row, never the page.
    if (on && c.getAttribute('data-was') !== 'on') chips.scrollTo({left: c.offsetLeft - (chips.clientWidth - c.offsetWidth) / 2, behavior: reduced ? 'auto' : 'smooth'});
    c.setAttribute('data-was', on ? 'on' : '');
  }
}
export function go(id) {
  touched = true;
  boot();
  localStorage.setItem('edge.current', id);
  // The dashboard frame gets a storage event for this and switches pages.
  markCurrent();
  markNote();
}
// The dashboard changes pages itself on a swipe: follow it.
addEventListener('storage', e => { if (e.key === 'edge.current') markCurrent(); });
setInterval(markCurrent, 1200);

function step(n) {
  touched = true;
  boot();
  // The dashboard is one frame further in, inside the app's Edge shell.
  const w = frame?.contentDocument?.querySelector('iframe')?.contentWindow;
  if (w) w.dispatchEvent(new w.CustomEvent('edgepageswipe', {detail: n}));
  setTimeout(markCurrent, 60);
}
$('#prev').onclick = () => step(-1);
$('#next').onclick = () => step(1);

// Full screen: the Edge fills the display (turned sideways on a portrait phone).
const live = $('#live');
async function immersive(on) {
  live.classList.toggle('immersive', on);
  document.body.style.overflow = on ? 'hidden' : '';
  try {
    if (on && !document.fullscreenElement) await live.requestFullscreen?.({navigationUI: 'hide'});
    if (!on && document.fullscreenElement) await document.exitFullscreen();
  } catch {}
  requestAnimationFrame(() => { fitImmersive(); fit(); });
}
function fitImmersive() {
  // A rotated device measures its unrotated box; scale against its own width.
  if (!frame) return;
  frame.style.transform = `scale(${glass.offsetWidth / 2560})`;
}
$('#expand').onclick = () => immersive(!live.classList.contains('immersive'));
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && live.classList.contains('immersive')) immersive(false); });
addEventListener('keydown', e => { if (e.key === 'Escape' && live.classList.contains('immersive')) immersive(false); });
addEventListener('resize', () => requestAnimationFrame(fitImmersive));

// ── The widget index: each row puts that page on the Edge ─────────────────────
const icon = id => packages.find(p => p.id === id)?.iconData;
const rows = [
  ['spotify', 'Spotify', 'The cover, the queue, your playlists and a live spectrum. Skip a track without leaving your work.', '/app/widget-icons/spotify.svg'],
  ['system', 'Mac instruments', 'CPU, GPU, memory, disk and network, with ninety seconds of history and every core.', '/app/widget-icons/cpu.svg'],
  ['weather', 'Weather', 'Conditions over a live sky, the next 24 hours with the chance of rain, and the week ahead.', icon('weather')],
  ['plans', 'AI Plan Monitor', 'How much of your Claude or Codex allowance is left, when it resets, and whether your pace runs it out first.', icon('plans')],
  ['omlx', 'oMLX', 'Your local model’s decode speed as it writes, memory by loaded model, a week of usage.', icon('omlx')],
  ['desk', 'Mail & Calendar', 'Your inbox beside the week ahead. Tap a meeting link to join it.', '/app/widget-icons/googledesk.svg'],
  ['today', 'Reminders & Shortcuts', 'Tick off reminders with a fingertip and run Mac Shortcuts from big buttons.', icon('reminders')],
  ['markets', 'Market Watch', 'Real-time trades for the US stocks and ETFs you follow, before and after the bell.', '/app/widget-icons/markets.svg'],
  ['unraid', 'Unraid', 'Array health, disk temperatures, storage activity and your containers.', icon('unraid')],
  ['proxmox', 'Proxmox', 'Cluster nodes, virtual machines and guest GPU telemetry.', icon('proxmox')],
  ['comfy', 'ComfyUI', 'Render queues, worker load and your newest images as they finish.', icon('comfy')],
  ['emby', 'Emby & Jellyfin', 'Who’s watching what, at what bitrate, on which screen.', icon('emby')],
];
const index = $('#cards');
for (const [page, title, text, src] of rows) {
  if (!layout.pages.some(p => p.id === page)) continue;
  const li = document.createElement('li');
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'row';
  b.innerHTML = `<span class="ico">${src ? `<img src="${src}" alt="">` : ''}</span><h3></h3><p></p><span class="go">Show it ↑</span>`;
  b.querySelector('h3').textContent = title; b.querySelector('p').textContent = text;
  b.onclick = () => { go(page); $('#live').scrollIntoView({behavior: reduced ? 'auto' : 'smooth', block: 'center'}); };
  li.append(b); index.append(li);
}
$('#also').textContent = 'Apple Music, Slack, Apple Photos, world clocks, a focus timer, Run-DMD, Ember, a JSON widget for your own endpoint, and whatever people build next.';

// ── Layout presets: light up one section after another ───────────────────────
const cells = [...document.querySelectorAll('.preset i')];
if (!reduced) {
  let n = 0;
  setInterval(() => {
    cells.forEach(c => c.classList.remove('lit'));
    for (const preset of document.querySelectorAll('.preset')) {
      const own = preset.querySelectorAll('i');
      own[n % own.length].classList.add('lit');
    }
    n++;
  }, 1100);
}

// ── Make it yours: the Appearance colors, as Settings sets them in the app ────
// Whether a widget follows them is the app's own rule (followsColors): packages say so in their
// manifest, built-in tiles do unless they carry a palette of their own (album art, brands).
const accents = [['Ember', defaultColors.accent], ...HIGHLIGHTS];
const texts = [['Paper', defaultColors.primary], ...TEXTS];
const note = $('#tint-note'), status = $('#tint-status'), pick = $('.tint-pick');
const pageName = id => layout.pages.find(p => p.id === id)?.name || id;
const bundled = kind => packages.find(p => p.id === kind);
const widgetName = kind => bundled(kind)?.title || titles[kind] || kind;
function support(id) {
  const page = layout.pages.find(p => p.id === id);
  const kinds = (page?.slots || []).map(s => s.kind).filter(k => k && k !== 'empty');
  const follow = kinds.filter(k => followsColors(k, {bundled: bundled(k)}));
  return {kinds, follow, own: kinds.filter(k => !follow.includes(k)),
    level: !kinds.length ? 'none' : follow.length === kinds.length ? 'all' : follow.length ? 'some' : 'none'};
}
const followingPages = layout.pages.filter(p => support(p.id).level === 'all').map(p => p.id);
const list = names => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);

function swatches(box, choices, key, label) {
  for (const [name, hex] of choices) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'swatch'; b.role = 'radio';
    b.dataset.hex = hex; b.title = name;
    b.setAttribute('aria-label', `${label}: ${name}`);
    b.style.setProperty('--c', hex);
    if (key === 'primary') b.textContent = 'Aa';
    b.onclick = () => {
      boot();
      // The color applies to the page on the Edge. If nothing on it follows, say so right here.
      setColors({[key]: hex});
      markColors();
      if (support(current()).level === 'none') { status.classList.remove('nudge'); void status.offsetWidth; status.classList.add('nudge'); }
    };
    box.append(b);
  }
}
swatches($('#accents'), accents, 'accent', 'Highlight');
swatches($('#texts'), texts, 'primary', 'Text');

function markColors() {
  const now = colors();
  for (const b of document.querySelectorAll('#accents .swatch')) b.setAttribute('aria-checked', b.dataset.hex === now.accent);
  for (const b of document.querySelectorAll('#texts .swatch')) b.setAttribute('aria-checked', b.dataset.hex === now.primary);
  $('#tint').style.setProperty('--pick', now.accent);
}
let shownFor = null;
function markNote() {
  const id = current();
  if (id === shownFor) return;
  shownFor = id;
  const {follow, own, level} = support(id);
  status.dataset.level = level;
  pick.classList.toggle('muted', level === 'none');
  if (level === 'all') {
    status.textContent = follow.length > 1 ? `Every widget on ${pageName(id)} follows your colors` : `${widgetName(follow[0])} follows your colors`;
    note.textContent = 'Tap a highlight or a text color and watch it change on the Edge.';
  } else if (level === 'some') {
    status.textContent = `${list(follow.map(widgetName))} ${follow.length > 1 ? 'follow' : 'follows'} your colors`;
    note.textContent = `${list(own.map(widgetName))} ${own.length > 1 ? 'keep' : 'keeps'} ${own.length > 1 ? 'their' : 'its'} own palette, the way ${own.length > 1 ? 'they do' : 'it does'} in the app.`;
  } else {
    status.textContent = `${list(own.map(widgetName)) || pageName(id)} ${own.length > 1 ? 'keep' : 'keeps'} ${own.length > 1 ? 'their' : 'its'} own colors`;
    note.replaceChildren('Nothing on this page follows them, just as in the app. Try ');
    followingPages.slice(0, 4).forEach((f, i, all) => {
      const a = document.createElement('button');
      a.type = 'button'; a.className = 'inline'; a.textContent = pageName(f);
      a.onclick = () => go(f);
      note.append(a, i < all.length - 2 ? ', ' : i === all.length - 2 ? ' or ' : '.');
    });
  }
}
markColors(); markNote();
addEventListener('storage', e => { if (e.key === 'edge.current') markNote(); });
setInterval(markNote, 800);

// ── The Marketplace: pick a listing and it shows on the featured Edge ──────────
import('/market.js').then(async ({listings, byline, detailsUrl, icon, previewer}) => {
  const all = await listings();
  const shelf = $('#listings');
  const dots = $('#feature-dots');
  const view = previewer($('#feature-shots'), {onShot: (n, count) => {
    dots.replaceChildren(...Array.from({length: count > 1 ? count : 0}, (_, i) => {
      const d = document.createElement('i'); if (i === n) d.className = 'on'; return d;
    }));
  }});
  const items = [];
  let auto = 0, chosen = -1;
  function choose(i, byHand = false) {
    if (byHand) { clearInterval(auto); auto = 0; }
    chosen = i;
    const l = all[i];
    items.forEach((b, j) => b.setAttribute('aria-selected', j === i));
    view.show(l);
    $('#feature-label').textContent = byHand ? l.category : 'Featured';
    $('#feature-name').textContent = l.title;
    const by = $('#feature-by');
    by.className = 'badge' + (l.firstParty ? ' first' : ''); by.textContent = byline(l);
    $('#feature-sum').textContent = l.summary;
    $('#feature-link').href = detailsUrl(l);
    $('#feature-link').textContent = `${l.title} in the Marketplace`;
  }
  all.forEach((l, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'listing'; b.role = 'option';
    const text = document.createElement('span'); text.className = 'l-text';
    text.innerHTML = '<span class="l-head"><b></b></span><span class="l-sum"></span><span class="l-meta"></span>';
    text.querySelector('b').textContent = l.title;
    const tag = document.createElement('span'); tag.className = 'badge' + (l.firstParty ? ' first' : ''); tag.textContent = byline(l);
    text.querySelector('.l-head').append(tag);
    text.querySelector('.l-sum').textContent = l.summary;
    text.querySelector('.l-meta').textContent = [l.category, 'v' + l.version].filter(Boolean).join(' · ');
    b.append(icon(l), text);
    b.onclick = () => {
      choose(i, true);
      if (innerWidth < 960) $('.feature').scrollIntoView({behavior: reduced ? 'auto' : 'smooth', block: 'center'});
    };
    items.push(b); li.append(b); shelf.append(li);
  });
  // Start on the first listing with previews, then move through the ones that have them
  // until a visitor picks one.
  const shown = all.map((l, i) => l.previews?.length ? i : -1).filter(i => i >= 0);
  choose(shown[0] ?? 0);
  if (shown.length > 1 && !reduced) {
    auto = setInterval(() => choose(shown[(shown.indexOf(chosen) + 1) % shown.length]), 9000);
  }
}).catch(() => $('.market')?.remove());

// A link to a widget starts the Edge right away and scrolls it into view.
if (linked) {
  boot();
  const show = () => $('#live').scrollIntoView({block: 'center', behavior: 'auto'});
  requestAnimationFrame(show);
  addEventListener('load', () => setTimeout(show, 50), {once: true});
}
