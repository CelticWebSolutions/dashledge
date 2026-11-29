// The Marketplace on dashledge.com: listings as the registry had them when the site was built
// (tools/fetch-marketplace.mjs), with each plugin's previews: 2560 x 720 shots of its real view.
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

// Most broadly interesting first: sports and home security for almost anyone, then the media
// server tools, then live TV and server security. Listings not named here follow, by name.
const ORDER = ['plugin.dgruhin-hrizn.scorebug', 'plugin.dashledge.frigate', 'plugin.dashledge.sonarr',
  'plugin.dashledge.radarr', 'plugin.dashledge.download-clients', 'plugin.dashledge.dispatcharr',
  'plugin.dgruhin-hrizn.crowdsec'];
const rank = id => { const i = ORDER.indexOf(id); return i < 0 ? ORDER.length : i; };

export async function listings() {
  const res = await fetch('/marketplace/listings.json');
  if (!res.ok) throw new Error('No listings');
  return (await res.json()).sort((a, b) => rank(a.id) - rank(b.id) || a.title.localeCompare(b.title));
}

// How a publisher reads on the page; links keep the real GitHub login.
export const byline = l => l.firstParty ? 'by Dashledge' : 'by ' + l.publisher.replace(/-hrizn$/, '');
export const detailsUrl = l => '/marketplace#' + encodeURIComponent(l.id);

export function icon(l, size = 56) {
  const box = document.createElement('span');
  box.className = 'l-ico';
  box.style.setProperty('--size', size + 'px');
  if (l.icon) {
    const img = document.createElement('img');
    img.src = '/marketplace/' + l.icon; img.alt = '';
    box.append(img);
  }
  return box;
}

export function badge(l) {
  const b = document.createElement('span');
  b.className = 'badge' + (l.firstParty ? ' first' : '');
  b.textContent = byline(l);
  return b;
}

// A preview on a small Edge: the listing's shots crossfade one after another. With none yet,
// the plugin's icon and name sit on the glass. Returns {show(listing), stop()}.
export function previewer(glass, {interval = 3600, onShot = null} = {}) {
  let timer = 0, shots = [], n = 0;
  function stop() { clearInterval(timer); timer = 0; }
  function go(i) {
    if (!shots.length) return;
    shots[n].classList.remove('on');
    n = (i + shots.length) % shots.length;
    shots[n].classList.add('on');
    onShot?.(n, shots.length);
  }
  function show(l) {
    stop();
    glass.replaceChildren();
    shots = (l.previews || []).map((src, i) => {
      const img = document.createElement('img');
      img.src = src; img.alt = `${l.title} on the Edge`; img.decoding = 'async';
      if (i === 0) img.className = 'on';
      glass.append(img);
      return img;
    });
    n = 0;
    if (!shots.length) {
      const empty = document.createElement('div');
      empty.className = 'glass-empty';
      empty.append(icon(l, 96));
      const name = document.createElement('b'); name.textContent = l.title;
      empty.append(name);
      glass.append(empty);
    }
    onShot?.(0, shots.length);
    if (shots.length > 1 && !reduced) timer = setInterval(() => go(n + 1), interval);
  }
  return {show, stop, go: i => { stop(); go(i); }};
}
