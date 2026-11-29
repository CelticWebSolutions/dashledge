// Renders the share cards (site/src/og.png, site/src/og-marketplace.png) from tools/og/*.html.
// Product shots come from a fresh build: the demo's own pages and the Marketplace previews.
// usage: node site/build.mjs && node site/tools/og/render.mjs
import {cp, mkdir, rm} from 'node:fs/promises';
import {execFileSync, spawn} from 'node:child_process';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
const here = dirname(fileURLToPath(import.meta.url)), site = join(here, '../..'), dist = join(site, 'dist');
const stage = join(dist, '_og');
await rm(stage, {recursive: true, force: true}); await mkdir(stage, {recursive: true});
for (const f of ['og.css', 'home.html', 'marketplace.html']) await cp(join(here, f), join(stage, f));
const shot = join(site, 'tools/shot.sh');
for (const page of ['weather', 'system', 'desk']) execFileSync(shot, [dist, page, join(stage, page + '.png'), '14000']);
const prev = join(site, 'src/marketplace-previews');
await cp(join(prev, 'plugin.dashledge.crowdsec/1-threat-map.jpg'), join(stage, 'crowdsec.jpg'));
await cp(join(prev, 'plugin.dashledge.frigate/1-live-cameras.jpg'), join(stage, 'frigate.jpg'));
await cp(join(prev, 'plugin.dashledge.download-clients/1-three-clients-live.jpg'), join(stage, 'downloads.jpg'));
const port = 8900 + Math.floor(Math.random() * 90);
const server = spawn('python3', ['-m', 'http.server', String(port), '--directory', dist], {stdio: 'ignore'});
await new Promise(r => setTimeout(r, 800));
try {
  for (const [page, out] of [['home', 'og.png'], ['marketplace', 'og-marketplace.png']]) {
    const raw = join(stage, page + '@2x.png');
    execFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--hide-scrollbars',
      `--user-data-dir=${join(stage, 'profile-' + page)}`, '--window-size=1200,630', '--force-device-scale-factor=2',
      '--virtual-time-budget=4000', `--screenshot=${raw}`, `http://localhost:${port}/_og/${page}.html`], {stdio: 'ignore'});
    execFileSync('magick', [raw, '-resize', '1200x630', '-strip', '-quality', '92', join(site, 'src', out)]);
    console.log('wrote src/' + out);
  }
} finally { server.kill(); await rm(stage, {recursive: true, force: true}); }
