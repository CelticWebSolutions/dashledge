// /marketplace: every listed plugin with its previews, details and how to install it.
import {listings, badge, icon, previewer} from '/market.js';

const $ = s => document.querySelector(s);
const masthead = $('.masthead');
const onScroll = () => masthead.classList.toggle('scrolled', scrollY > 8);
addEventListener('scroll', onScroll, {passive: true}); onScroll();

const all = await listings().catch(() => []);
const list = $('#mp-list');
// The build rendered a plain copy of the list into the page; this one replaces it.
if (all.length) list.replaceChildren();

for (const l of all) {
  const article = document.createElement('article');
  article.className = 'mp-item';
  article.id = l.id;
  article.dataset.first = l.firstParty;
  article.dataset.category = l.category;

  // The preview: a small Edge with the plugin's shots, and a thumbnail for each.
  const shotBox = document.createElement('div');
  shotBox.className = 'mp-shots';
  const device = document.createElement('div'); device.className = 'feature-device';
  const glass = document.createElement('div'); glass.className = 'feature-glass';
  device.append(glass);
  const thumbs = document.createElement('div'); thumbs.className = 'mp-thumbs';
  const view = previewer(glass, {interval: 4200, onShot: n => {
    [...thumbs.children].forEach((t, i) => t.setAttribute('aria-pressed', i === n));
  }});
  (l.previews || []).forEach((src, i) => {
    const t = document.createElement('button');
    t.type = 'button'; t.className = 'mp-thumb';
    t.setAttribute('aria-label', `${l.title}, preview ${i + 1}`);
    t.style.backgroundImage = `url("${src}")`;
    t.onclick = () => view.go(i);
    thumbs.append(t);
  });
  if (thumbs.children.length < 2) thumbs.hidden = true;
  shotBox.append(device, thumbs);

  // The details.
  const info = document.createElement('div');
  info.className = 'mp-info';
  const head = document.createElement('div'); head.className = 'mp-head';
  const name = document.createElement('h2'); name.textContent = l.title;
  const titles = document.createElement('div');
  titles.append(name, badge(l));
  head.append(icon(l, 72), titles);
  const summary = document.createElement('p'); summary.className = 'mp-sum'; summary.textContent = l.summary;
  const facts = document.createElement('dl'); facts.className = 'mp-facts';
  for (const [k, v] of [['Category', l.category], ['Version', l.version], ['Needs', l.minAppVersion && `Dashledge ${l.minAppVersion} or later`]]) {
    if (!v) continue;
    const d = document.createElement('div');
    d.innerHTML = '<dt></dt><dd></dd>';
    d.querySelector('dt').textContent = k; d.querySelector('dd').textContent = v;
    facts.append(d);
  }
  info.append(head, summary, facts);
  const how = document.createElement('p'); how.className = 'mp-how';
  how.innerHTML = 'Install it from <b>Settings › Marketplace</b> in Dashledge.';
  const src = document.createElement('a'); src.className = 'more dark'; src.href = l.homepage; src.textContent = 'Source and docs';
  info.append(how, src);

  article.append(shotBox, info);
  list.append(article);
  view.show(l);
}

// Filters: everything, by Dashledge, from the community, or by category.
const filters = $('#filters');
const cats = [...new Set(all.map(l => l.category).filter(Boolean))].sort();
const options = [['All', () => true], ['By Dashledge', l => l.firstParty], ['Community', l => !l.firstParty],
  ...cats.map(c => [c, l => l.category === c])].filter(([, test], i) => i === 0 || (all.some(test) && !all.every(test)));
options.forEach(([label, test], i) => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'chip'; b.role = 'tab'; b.textContent = label;
  b.setAttribute('aria-selected', i === 0);
  b.onclick = () => {
    [...filters.children].forEach(c => c.setAttribute('aria-selected', c === b));
    all.forEach(l => { document.getElementById(l.id).hidden = !test(l); });
  };
  filters.append(b);
});

// A link to one plugin (/marketplace#plugin.id) lands on it.
if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView({block: 'start'});
