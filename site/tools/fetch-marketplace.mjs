// Reads the Dashledge Marketplace (dgruhin-hrizn/dashledge-plugins) for the website: the newest
// listed version of each plugin, its summary and screenshots, and, from the released package
// itself, the title, category and icon. Writes site/.media-cache/marketplace/ (gitignored):
//   listings.json   [{id, title, version, publisher, firstParty, category, summary, icon, screenshots}]
//   <id>.<ext>      icons and screenshots
// usage: node site/tools/fetch-marketplace.mjs
import {mkdir, writeFile, rm, mkdtemp, readFile, readdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '../.media-cache/marketplace');
const REGISTRY = 'dgruhin-hrizn/dashledge-plugins';
// Examples and templates stay out of the showcase.
const SKIP = new Set(['plugin.dashledge.weather-example']);

const headers = {'user-agent': 'dashledge.com build', accept: 'application/vnd.github+json'};
async function json(url) {
  const res = await fetch(url, {headers});
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}
async function bytes(url) {
  const res = await fetch(url, {headers: {'user-agent': headers['user-agent']}});
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
const raw = path => `https://raw.githubusercontent.com/${REGISTRY}/HEAD/${path}`;
const semver = v => v.split('.').map(Number);
const newer = (a, b) => { const x = semver(a), y = semver(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

const tree = await json(`https://api.github.com/repos/${REGISTRY}/git/trees/HEAD?recursive=1`);
const revoked = new Set((await json(raw('revoked.json')).catch(() => [])).map?.(r => `${r.id}@${r.version}`) || []);
const latest = new Map();
for (const {path} of tree.tree) {
  const m = /^listings\/([^/]+)\/(\d+\.\d+\.\d+)\.json$/.exec(path);
  if (!m || SKIP.has(m[1]) || revoked.has(`${m[1]}@${m[2]}`)) continue;
  if (!latest.has(m[1]) || newer(m[2], latest.get(m[1]))) latest.set(m[1], m[2]);
}

await rm(out, {recursive: true, force: true});
await mkdir(out, {recursive: true});
const listings = [];
for (const [id, version] of [...latest].sort()) {
  try {
    const listing = await json(raw(`listings/${id}/${version}.json`));
    const {repo, tag, asset} = listing.source;
    // The released package: widget.json for the title, category and icon.
    const dir = await mkdtemp(join(tmpdir(), 'dashledge-listing-'));
    await writeFile(join(dir, asset), await bytes(`https://github.com/${repo}/releases/download/${tag}/${asset}`));
    execFileSync('unzip', ['-q', '-o', join(dir, asset), '-d', join(dir, 'pkg')]);
    const pkgRoot = join(dir, 'pkg');
    const top = await readdir(pkgRoot);
    const root = top.includes('widget.json') ? pkgRoot : join(pkgRoot, top[0]);
    const manifest = JSON.parse(await readFile(join(root, 'widget.json'), 'utf8'));
    let icon = null;
    if (manifest.icon) {
      const ext = manifest.icon.split('.').pop();
      icon = `${id}.${ext}`;
      await writeFile(join(out, icon), await readFile(join(root, manifest.icon)));
    }
    const screenshots = [];
    for (const shot of listing.screenshots || []) {
      const name = `${id}.${shot}`;
      await writeFile(join(out, name), await bytes(raw(`listings/${id}/${shot}`)));
      screenshots.push(name);
    }
    await rm(dir, {recursive: true, force: true});
    listings.push({id, title: manifest.title, version, publisher: listing.publisher,
      firstParty: id.startsWith('plugin.dashledge.'), category: manifest.category || '',
      summary: listing.summary || manifest.description || '', notes: listing.notes || '',
      description: manifest.description || '', minAppVersion: manifest.minAppVersion || '', icon, screenshots,
      homepage: manifest.homepage || `https://github.com/${repo}`});
    console.log(`  ${id} ${version}`);
  } catch (error) {
    console.warn(`  skipped ${id}: ${error.message}`);
  }
}
await writeFile(join(out, 'listings.json'), JSON.stringify(listings, null, 2));
console.log(`Marketplace: ${listings.length} listings`);
