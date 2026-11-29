import {seed, layout} from '/edge/host.js';
import packages from '/edge/packages.js';

const $ = s => document.querySelector(s);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

// Navigation border once the page scrolls.
const nav = $('.nav');
const onScroll = () => nav.classList.toggle('scrolled', scrollY > 8);
addEventListener('scroll', onScroll, {passive: true}); onScroll();

// The newest release's version, from the same lookup /download uses.
fetch('/api/release').then(r => r.ok ? r.json() : null).then(info => {
  if (!info?.version) return;
  for (const el of document.querySelectorAll('[data-version]')) el.textContent = `Free · ${info.version}`;
}).catch(() => {});

// ── The live Edge ─────────────────────────────────────────────────────────────
const screen = $('#screen'), glass = $('#glass'), device = $('#device'), chips = $('#chips');
let frame = null;

function fit() {
  if (!frame) return;
  frame.style.transform = `scale(${glass.clientWidth / 2560})`;
}
new ResizeObserver(fit).observe(glass);

function boot() {
  if (frame) return;
  seed(location.hash.startsWith('#page=') ? location.hash.slice(6) : layout.pages[0].id);
  frame = document.createElement('iframe');
  frame.title = 'Dashledge, running live with demo data';
  frame.src = '/app/stage.html';
  frame.addEventListener('load', () => { screen.querySelector('.boot')?.remove(); markCurrent(); });
  screen.append(frame);
  fit();
}

// Start the dashboard as it nears the viewport, and lay the device flat as it arrives.
new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) boot();
}, {rootMargin: '400px'}).observe(glass);
new IntersectionObserver(entries => {
  for (const e of entries) device.classList.toggle('flat', e.intersectionRatio > .55 || reduced);
}, {threshold: [0, .55, 1]}).observe(device);

// Page chips: choosing one writes edge.current, which the dashboard watches.
const current = () => localStorage.getItem('edge.current');
for (const p of layout.pages) {
  const b = document.createElement('button');
  b.className = 'chip'; b.type = 'button'; b.role = 'tab'; b.textContent = p.name; b.dataset.page = p.id;
  b.onclick = () => go(p.id);
  chips.append(b);
}
function markCurrent() {
  const id = current();
  for (const c of chips.children) {
    const on = c.dataset.page === id;
    c.setAttribute('aria-selected', on);
    // Scroll only the chip row, never the page.
    if (on && c.getAttribute('data-was') !== 'on') chips.scrollTo({left: c.offsetLeft - (chips.clientWidth - c.offsetWidth) / 2, behavior: reduced ? 'auto' : 'smooth'});
    c.setAttribute('data-was', on ? 'on' : '');
  }
}
export function go(id) {
  boot();
  localStorage.setItem('edge.current', id);
  // The dashboard frame gets a storage event for this and switches pages.
  markCurrent();
}
// The dashboard changes pages itself on a swipe: follow it.
addEventListener('storage', e => { if (e.key === 'edge.current') markCurrent(); });
setInterval(markCurrent, 1200);

function step(n) {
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

// ── Widget cards ──────────────────────────────────────────────────────────────
const icon = id => packages.find(p => p.id === id)?.iconData;
const cards = [
  ['spotify', 'Spotify', 'Cover art, the queue, your playlists and a live spectrum. Skip a track without leaving your work.', '/app/widget-icons/spotify.svg', '#1ed760'],
  ['system', 'Mac instruments', 'CPU, GPU, memory, disk and network, with 90 seconds of history and per-core activity.', '/app/widget-icons/cpu.svg', '#f88d4f'],
  ['weather', 'Weather', 'The conditions over a live sky, a 24-hour curve with the chance of rain, and the week ahead.', icon('weather'), '#5aa9ff'],
  ['plans', 'AI Plan Monitor', 'How much of your Claude or Codex allowance is left, when it resets, and whether your pace runs it out first.', icon('plans'), '#d97757'],
  ['omlx', 'oMLX', 'Your local model’s decode speed as it generates, memory by loaded model, and a week of usage.', icon('omlx'), '#a394ff'],
  ['desk', 'Mail & Calendar', 'Your inbox beside the week ahead. Tap a meeting link to join.', '/app/widget-icons/googledesk.svg', '#5ac8fa'],
  ['today', 'Reminders & Shortcuts', 'Check off reminders with a fingertip, and run Mac Shortcuts from big, colourful buttons.', icon('reminders'), '#ff9f0a'],
  ['markets', 'Market Watch', 'Real-time trades for the US stocks and ETFs you follow, with pre-market and after-hours sessions.', '/app/widget-icons/markets.svg', '#30d158'],
  ['unraid', 'Unraid', 'Array health, disk temperatures, storage activity and your containers.', icon('unraid'), '#ff6b3d'],
  ['proxmox', 'Proxmox', 'Cluster nodes, virtual machines and guest GPU telemetry.', icon('proxmox'), '#e57000'],
  ['comfy', 'ComfyUI', 'Render queues, worker activity and your newest images as they finish.', icon('comfy'), '#bf5af2'],
  ['emby', 'Emby & Jellyfin', 'Who’s watching what, at what bitrate, with playback controls.', icon('emby'), '#52b54b'],
  ['everyday', 'Everyday tools', 'Clocks for every time zone, a focus timer, a scratchpad and a readout of this Mac.', '/app/widget-icons/clock.svg', '#f4f1ea'],
];
const cardBox = $('#cards');
for (const [page, title, text, src, glow] of cards) {
  if (!layout.pages.some(p => p.id === page)) continue;
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'card reveal'; b.style.setProperty('--glow', glow);
  b.innerHTML = `<span class="ico">${src ? `<img src="${src}" alt="">` : ''}</span><h3></h3><p></p><span class="go">Put it on the Edge →</span>`;
  b.querySelector('h3').textContent = title; b.querySelector('p').textContent = text;
  b.onclick = () => { go(page); $('#live').scrollIntoView({behavior: reduced ? 'auto' : 'smooth', block: 'center'}); };
  cardBox.append(b);
}
$('#also').textContent = 'Apple Music, Slack Workspace, Apple Photos, Run-DMD, Ember, world clocks, a JSON widget for your own endpoint — and whatever the community builds next.';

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

// Reveal sections as they scroll in.
for (const el of document.querySelectorAll('.trio article, .section-head, .layout-copy, .presets, .plugin-grid, .final > *')) el.classList.add('reveal');
const reveal = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); reveal.unobserve(e.target); }
}, {rootMargin: '0px 0px -8% 0px'});
for (const el of document.querySelectorAll('.reveal')) reveal.observe(el);
