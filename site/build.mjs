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
