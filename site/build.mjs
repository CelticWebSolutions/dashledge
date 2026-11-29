// Builds dashledge.com into site/dist.
//
// The live Edge on the page runs Dashledge's real dashboard (ui/) and real widget views
// (widgets/packages/<kind>/view/), served the way the app serves them, with a demo host
// (site/src/edge/host.js) answering the app's commands with made-up data. Nothing here is
// a hand-drawn copy of a widget, so the site tracks the app as it changes.
import {cp, mkdir, readFile, readdir, rm, writeFile, stat} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
// `--out <dir>` builds somewhere else, so several builds can run side by side.
const flag = process.argv.indexOf('--out');
const out = flag > 0 ? resolve(process.argv[flag + 1]) : join(here, 'dist');
const pkgs = join(repo, 'widgets/packages');
const snapshots = join(here, 'src/edge/snapshots');

// Start clean, but keep .vercel (the link to the Vercel project) between builds.
await mkdir(out, {recursive: true});
for (const entry of await readdir(out)) if (entry !== '.vercel') await rm(join(out, entry), {recursive: true, force: true});

// 0. Real album covers for the Spotify demo are label artwork, so they stay out of git in
// site/.media-cache/music/ (ignored). If that cache is empty, fill it with
// tools/fetch-music.mjs (needs the network) before step 1 copies src/, since a first fetch
// may also update src/edge/music-catalog.js. Offline, the build goes on without covers.
const musicCache = join(here, '.media-cache/music');
const cached = await readdir(musicCache).catch(() => []);
if (!cached.length) {
  try { execFileSync(process.execPath, [join(here, 'tools/fetch-music.mjs')], {stdio: 'inherit'}); }
  catch { console.warn('warning: could not fetch album covers; the music demo will show none'); }
}

// 0b. Emby demo posters and backdrops: real titles from TheTVDB, also kept out of git, in
// site/.media-cache/tv/. If that cache is empty, fill it with tools/fetch-tv.mjs, which
// downloads from the URLs stored in src/edge/tv-catalog.json and only needs TVDB_API_KEY
// (site/.env.local) to resolve new titles. Without network or key the build goes on, and
// step 3b copies whatever is cached.
const tvCache = join(here, '.media-cache/tv');
if (!(await readdir(tvCache).catch(() => [])).length) {
  try { execFileSync(process.execPath, [join(here, 'tools/fetch-tv.mjs')], {stdio: 'inherit'}); }
  catch { console.warn('warning: could not fetch TV artwork; the Emby demo will show no posters'); }
}

// 1. The marketing page and its assets.
await cp(join(here, 'src'), out, {recursive: true, filter: src => !src.includes('/edge/snapshots')});
await mkdir(join(out, 'brand'), {recursive: true});
for (const f of ['dashledge-icon.svg', 'dashledge-icon.png', 'dashledge-mark.svg', 'dashledge-wordmark.svg'])
  await cp(join(repo, 'docs/brand', f), join(out, 'brand', f));
// The wordmark as a sprite the page colours with currentColor, and a light mark for dark screens.
const wordmark = await readFile(join(repo, 'docs/brand/dashledge-wordmark.svg'), 'utf8');
await writeFile(join(out, 'brand/wordmark.svg'), wordmark.replace(/<style>.*?<\/style>/s, '')
  .replace(/(<svg[^>]*>)([\s\S]*)<\/svg>/, '$1<g id="w" fill="currentColor">$2</g></svg>'));
const mark = await readFile(join(repo, 'docs/brand/dashledge-mark.svg'), 'utf8');
await writeFile(join(out, 'brand/dashledge-mark-light.svg'), mark.replace('<svg ', '<svg fill="#f4f1ea" '));

// The cached covers, served same-origin beside the demo (fixtures/music.js loads them).
await cp(musicCache, join(out, 'edge/media/music'), {recursive: true}).catch(() => {});

// 2. The dashboard, at /app/. Package frames ask for a few files at the root, as in the app.
await cp(join(repo, 'ui'), join(out, 'app'), {recursive: true,
  filter: src => !/\/(settings|preview|edge)\.html$/.test(src)});
for (const f of ['package-sdk.js', 'scrollbars.css', 'package-ui.css'])
  await cp(join(repo, 'ui', f), join(out, f));

// 3. Each bundled package: its view at /widget-view/<id>/, with the SDK injected the way
// widget_host.rs does it, plus a demo snapshot standing in for its collector's output.
const packages = [];
for (const kind of (await readdir(pkgs)).filter(k => !k.startsWith('_')).sort()) {
  const manifestPath = join(pkgs, kind, 'widget.json');
  try { await stat(manifestPath); } catch { continue; }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const ui = (manifest.permissions || []).includes('ui');
  const view = join(pkgs, kind, 'view');
  const dest = join(out, 'widget-view', manifest.id);
  await cp(view, dest, {recursive: true});
  for (const file of await readdir(dest, {recursive: true})) {
    if (!file.endsWith('.html')) continue;
    const html = await readFile(join(dest, file), 'utf8');
    const kit = ui ? '<link rel="stylesheet" href="/package-ui.css">' : '';
    await writeFile(join(dest, file), html.replace('<head>',
      `<head>${kit}<link rel="stylesheet" href="/scrollbars.css"><script src="/package-sdk.js"></script>`));
  }
  // Everything in snapshots/<id>/ (outputs and globbed folders such as previews/) sits
  // beside the view, where the collector would have written it.
  try { await cp(join(snapshots, kind), dest, {recursive: true}); } catch {}
  let iconData = null;
  try {
    const icon = await readFile(join(pkgs, kind, manifest.icon));
    iconData = `data:${manifest.icon.endsWith('.svg') ? 'image/svg+xml' : 'image/png'};base64,${icon.toString('base64')}`;
  } catch {}
  packages.push({...manifest, origin: 'bundled', tier: manifest.collector ? 'collector' : 'view', iconData});
}
await writeFile(join(out, 'edge/packages.js'), 'export default ' + JSON.stringify(packages) + ';\n');

// 3b. The cached Emby artwork (step 0b) joins the committed avatars in the view's art/,
// where the demo snapshot.js refers to it as art/<32 hex>.jpg.
try { await cp(tvCache, join(out, 'widget-view/emby/art'), {recursive: true}); }
catch { console.warn('warning: no TV artwork in site/.media-cache/tv/'); }

// 4. Every module in src/edge/fixtures/ adds command handlers and demo pages.
const fixtures = (await readdir(join(here, 'src/edge/fixtures'))).filter(f => f.endsWith('.js')).sort();
await writeFile(join(out, 'edge/fixtures/index.js'),
  fixtures.map((f, i) => `import * as f${i} from './${f}';`).join('\n') +
  `\nexport default [${fixtures.map((_, i) => 'f' + i).join(', ')}];\n`);

console.log(`Built ${packages.length} widget packages into ${out}`);

// 5. The Marketplace section reads site/.media-cache/marketplace/ (gitignored), filled from the
// registry by tools/fetch-marketplace.mjs. Fetch it when empty; offline, the section hides itself.
{
  const cache = join(here, '.media-cache/marketplace');
  let have = false;
  try { have = (await readdir(cache)).includes('listings.json'); } catch {}
  if (!have) {
    try { (await import('node:child_process')).execFileSync('node', [join(here, 'tools/fetch-marketplace.mjs')], {stdio: 'inherit'}); }
    catch { console.warn('Marketplace listings unavailable; the section will hide itself.'); }
  }
  try { await cp(cache, join(out, 'marketplace'), {recursive: true}); } catch {}
  // Previews: a listing's own wide (2560 x 720) screenshots, else the ones kept in
  // src/marketplace-previews/<id>/ (rendered from each plugin's real view with demo data).
  try {
    const file = join(out, 'marketplace/listings.json');
    const listings = JSON.parse(await readFile(file, 'utf8'));
    for (const l of listings) {
      l.previews = (l.screenshots || []).filter(s => !/tile/.test(s)).map(s => '/marketplace/' + s);
      if (l.previews.length) continue;
      const dir = join(here, 'src/marketplace-previews', l.id);
      try { l.previews = (await readdir(dir)).filter(f => /\.(jpe?g|png|webp)$/.test(f)).sort().map(f => `/marketplace-previews/${l.id}/${f}`); } catch {}
    }
    await writeFile(file, JSON.stringify(listings, null, 2));
  } catch {}
}

// 6. Search and sharing: JSON-LD on each page, the Marketplace list rendered into its HTML (the
// script replaces it on load), and a sitemap.
{
  const SITE = 'https://dashledge.com';
  // The released version, as /api/release reports it; left out offline rather than guessed.
  const version = await fetch('https://api.github.com/repos/dgruhin-hrizn/dashledge/releases/latest',
    {headers: {'user-agent': 'dashledge.com build', accept: 'application/vnd.github+json'}})
    .then(r => r.ok ? r.json() : null).then(r => r?.tag_name?.replace(/^v/, '')).catch(() => undefined);
  const today = new Date().toISOString().slice(0, 10);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);
  const ld = data => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
  let listings = [];
  try { listings = JSON.parse(await readFile(join(out, 'marketplace/listings.json'), 'utf8')); } catch {}
  // The page's own order (market.js), so the prerender matches what the script shows.
  const ORDER = [...((await readFile(join(here, 'src/market.js'), 'utf8')).match(/const ORDER = \[([^\]]*)\]/)?.[1] || '')
    .matchAll(/'([^']+)'/g)].map(m => m[1]);
  const rank = id => { const i = ORDER.indexOf(id); return i < 0 ? 1e3 : i; };
  listings.sort((a, b) => rank(a.id) - rank(b.id) || a.title.localeCompare(b.title));
  const byline = l => l.firstParty ? 'Dashledge' : l.publisher.replace(/-hrizn$/, '');

  const org = {'@type': 'Organization', '@id': SITE + '/#org', name: 'Dashledge', url: SITE + '/',
    logo: {'@type': 'ImageObject', url: SITE + '/icon-512.png', width: 512, height: 512},
    sameAs: ['https://github.com/dgruhin-hrizn/dashledge']};
  const site = {'@type': 'WebSite', '@id': SITE + '/#website', url: SITE + '/', name: 'Dashledge',
    inLanguage: 'en-US', publisher: {'@id': SITE + '/#org'}};
  const app = {'@type': 'SoftwareApplication', '@id': SITE + '/#app', name: 'Dashledge',
    description: 'A touch dashboard for the CORSAIR XENEON EDGE on your Mac: music, live system stats, weather, mail and calendar, your homelab and more, with widgets from the Dashledge Marketplace.',
    alternateName: ['Dashledge for Mac', 'Dashledge for XENEON EDGE'],
    url: SITE + '/', applicationCategory: 'UtilitiesApplication', applicationSubCategory: 'Dashboard',
    operatingSystem: 'macOS', processorRequirements: 'Apple silicon (M1 or later)',
    keywords: 'CORSAIR XENEON EDGE, XENEON EDGE Mac, XENEON EDGE macOS, touch dashboard, Mac widgets, Apple silicon, second screen, touchscreen',
    featureList: ['Touch support for the CORSAIR XENEON EDGE on macOS', 'Spotify and Apple Music controls', 'Live Mac CPU, GPU, memory and network stats',
      'Weather, Mail, Calendar, Reminders and Shortcuts', 'Homelab widgets for Unraid, Proxmox, Emby and ComfyUI', 'Sandboxed plugin Marketplace'], ...(version ? {softwareVersion: version} : {}), downloadUrl: SITE + '/download',
    installUrl: SITE + '/download', license: 'https://opensource.org/licenses/MIT', isAccessibleForFree: true,
    image: SITE + '/og.png', screenshot: SITE + '/og.png',
    offers: {'@type': 'Offer', price: '0', priceCurrency: 'USD', availability: 'https://schema.org/InStock'},
    publisher: {'@id': SITE + '/#org'}, codeRepository: 'https://github.com/dgruhin-hrizn/dashledge'};
  const home = {'@type': 'WebPage', '@id': SITE + '/#page', url: SITE + '/', name: 'Dashledge: Touch Dashboard for the CORSAIR XENEON EDGE on Mac',
    isPartOf: {'@id': SITE + '/#website'}, about: [{'@id': SITE + '/#app'}, {'@id': SITE + '/#edge'}], inLanguage: 'en-US',
    primaryImageOfPage: {'@type': 'ImageObject', url: SITE + '/og.png', width: 1200, height: 630}};
  // The hardware the site is about (CORSAIR's product, described, not sold here).
  const edge = {'@type': 'Thing', '@id': SITE + '/#edge', name: 'CORSAIR XENEON EDGE',
    alternateName: 'XENEON EDGE', sameAs: 'https://www.corsair.com/us/en/p/monitors/cc-9011306-ww/xeneon-edge-14-5-lcd-touchscreen-cc-9011306-ww',
    description: '14.5-inch 2560 x 720 touchscreen display that connects over USB-C (DisplayPort Alt Mode) or HDMI.'};
  // The homepage FAQ, read from its own markup so the two never drift.
  const homeHtml = await readFile(join(out, 'index.html'), 'utf8');
  const strip = h => h.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const faq = {'@type': 'FAQPage', '@id': SITE + '/#faq', mainEntity: [...homeHtml.matchAll(/<div class="qa">\s*<h3>([\s\S]*?)<\/h3>\s*<p>([\s\S]*?)<\/p>/g)]
    .map(([, q, a]) => ({'@type': 'Question', name: strip(q), acceptedAnswer: {'@type': 'Answer', text: strip(a)}}))};
  const guide = {'@type': 'TechArticle', '@id': SITE + '/xeneon-edge-mac#article', url: SITE + '/xeneon-edge-mac',
    headline: 'How to use the CORSAIR XENEON EDGE on a Mac', inLanguage: 'en-US', dateModified: today,
    description: 'Connect the CORSAIR XENEON EDGE to a Mac, make its touchscreen work on macOS and turn it into a touch dashboard.',
    image: [SITE + '/guide/edge-weather.jpg', SITE + '/guide/edge-system.jpg', SITE + '/og.png?v=2'], author: {'@id': SITE + '/#org'}, publisher: {'@id': SITE + '/#org'},
    about: [{'@id': SITE + '/#edge'}, {'@id': SITE + '/#app'}], proficiencyLevel: 'Beginner',
    isPartOf: {'@id': SITE + '/#website'},
    breadcrumb: {'@type': 'BreadcrumbList', itemListElement: [
      {'@type': 'ListItem', position: 1, name: 'Dashledge', item: SITE + '/'},
      {'@type': 'ListItem', position: 2, name: 'XENEON EDGE on Mac', item: SITE + '/xeneon-edge-mac'}]}};
  const plugin = l => ({'@type': 'SoftwareApplication', name: l.title, description: l.summary,
    url: `${SITE}/marketplace#${encodeURIComponent(l.id)}`, applicationCategory: 'UtilitiesApplication',
    applicationSubCategory: l.category || undefined, operatingSystem: 'macOS', softwareVersion: l.version,
    image: l.previews?.[0] ? SITE + l.previews[0] : undefined, isAccessibleForFree: true,
    offers: {'@type': 'Offer', price: '0', priceCurrency: 'USD'},
    author: l.firstParty ? {'@id': SITE + '/#org'} : {'@type': 'Person', name: byline(l), url: `https://github.com/${l.publisher}`},
    isPartOf: {'@id': SITE + '/#app'}, ...(l.homepage ? {sameAs: l.homepage} : {})});
  const market = {'@type': 'CollectionPage', '@id': SITE + '/marketplace#page', url: SITE + '/marketplace',
    name: 'Dashledge Marketplace: Widgets for the XENEON EDGE', isPartOf: {'@id': SITE + '/#website'}, inLanguage: 'en-US',
    primaryImageOfPage: {'@type': 'ImageObject', url: SITE + '/og-marketplace.png', width: 1200, height: 630},
    breadcrumb: {'@type': 'BreadcrumbList', itemListElement: [
      {'@type': 'ListItem', position: 1, name: 'Dashledge', item: SITE + '/'},
      {'@type': 'ListItem', position: 2, name: 'Marketplace', item: SITE + '/marketplace'}]},
    mainEntity: {'@type': 'ItemList', numberOfItems: listings.length,
      itemListElement: listings.map((l, i) => ({'@type': 'ListItem', position: i + 1, item: plugin(l)}))}};

  const inject = async (file, graph) => {
    const path = join(out, file);
    const html = await readFile(path, 'utf8');
    await writeFile(path, html.replace('<!-- build:jsonld -->', ld({'@context': 'https://schema.org', '@graph': graph})));
  };
  await inject('index.html', [org, site, app, home, edge, faq]);
  await inject('xeneon-edge-mac.html', [org, site, app, edge, guide]);
  await inject('marketplace.html', [org, site, market]);

  // The Marketplace list in the HTML itself, for crawlers and for the first paint.
  const items = listings.map(l => `<article class="mp-item" id="${esc(l.id)}"><div class="mp-shots"><div class="feature-device"><div class="feature-glass">${
    l.previews?.[0] ? `<img class="on" src="${esc(l.previews[0])}" alt="${esc(l.title)} on the Edge" width="2560" height="720">` : ''}</div></div></div>` +
    `<div class="mp-info"><div class="mp-head"><div><h2>${esc(l.title)}</h2><span class="badge${l.firstParty ? ' first' : ''}">by ${esc(byline(l))}</span></div></div>` +
    `<p class="mp-sum">${esc(l.summary)}</p><p class="mp-how">Install it from <b>Settings › Marketplace</b> in Dashledge.</p>` +
    (l.homepage ? `<a class="more dark" href="${esc(l.homepage)}">Source and docs</a>` : '') + `</div></article>`).join('');
  const mp = join(out, 'marketplace.html');
  await writeFile(mp, (await readFile(mp, 'utf8')).replace('<div class="mp-list" id="mp-list"></div>', `<div class="mp-list" id="mp-list">${items}</div>`));

  await writeFile(join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url><loc>${SITE}/</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>1.0</priority><image:image><image:loc>${SITE}/og.png</image:loc></image:image></url>
  <url><loc>${SITE}/xeneon-edge-mac</loc><lastmod>${today}</lastmod><changefreq>monthly</changefreq><priority>0.9</priority><image:image><image:loc>${SITE}/guide/edge-weather.jpg</image:loc></image:image><image:image><image:loc>${SITE}/guide/edge-system.jpg</image:loc></image:image></url>
  <url><loc>${SITE}/marketplace</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority><image:image><image:loc>${SITE}/og-marketplace.png</image:loc></image:image>${
    listings.flatMap(l => (l.previews || []).slice(0, 1)).map(p => `<image:image><image:loc>${SITE}${esc(p)}</image:loc></image:image>`).join('')}</url>
</urlset>
`);
  console.log(`SEO: JSON-LD on 3 pages, ${listings.length} plugins prerendered, sitemap written (v${version})`);
}
