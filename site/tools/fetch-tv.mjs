// Resolves the Emby demo's real TV shows and movies against TheTVDB (API v4) and downloads
// the posters and backdrops it shows.
//
// usage: node site/tools/fetch-tv.mjs [--refresh]
//
// site/src/edge/tv-catalog.json lists titles by search term, type and year (plus the episode
// shown, for a series). The first run logs in with TVDB_API_KEY (and optional TVDB_PIN) from
// site/.env.local or the environment, searches for each title and writes what it found (TVDB
// id, English name and overview, year, genres, US rating, runtime, episode name and overview,
// artwork URLs and file names) back into the catalog under `resolved`, which is committed.
// Later runs only download artwork missing from site/.media-cache/tv/, from the stored URLs,
// which needs no key, so a fresh checkout gets the same catalog. --refresh searches again.
//
// The artwork belongs to its owners, so it stays out of git: site/.media-cache/ is ignored,
// and site/build.mjs copies it into dist/widget-view/emby/art/ (running this script first if
// needed). The Emby view only shows art/<32 hex>.jpg, hence the hashed file names.
import {mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const catalogPath = join(here, '../src/edge/tv-catalog.json');
const cache = join(here, '../.media-cache/tv');
const refresh = process.argv.includes('--refresh');
const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
const api = 'https://api4.thetvdb.com/v4';

// The file name the snapshot refers to: stable for a catalog key and kind.
export const artFile = (key, kind) => createHash('sha256').update(`tv/${key}/${kind}`).digest('hex').slice(0, 32) + '.jpg';
// Re-encoded sizes, matching what the Emby collector asks the server for.
const sizes = {poster: 440, backdrop: 1280};

async function credentials() {
  const env = {TVDB_API_KEY: process.env.TVDB_API_KEY, TVDB_PIN: process.env.TVDB_PIN};
  try {
    for (const line of (await readFile(join(here, '../.env.local'), 'utf8')).split('\n')) {
      const m = /^\s*(TVDB_API_KEY|TVDB_PIN)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && !env[m[1]]) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch {}
  return env;
}

let token = null;
async function login() {
  const {TVDB_API_KEY: apikey, TVDB_PIN: pin} = await credentials();
  if (!apikey) throw new Error('TVDB_API_KEY is not set (site/.env.local)');
  const res = await fetch(api + '/login', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify(pin ? {apikey, pin} : {apikey})});
  if (!res.ok) throw new Error(`TheTVDB login answered ${res.status}`);
  token = (await res.json()).data.token;
}
async function tvdb(path) {
  if (!token) await login();
  const res = await fetch(api + path, {headers: {authorization: 'Bearer ' + token, accept: 'application/json'}});
  if (!res.ok) throw new Error(`TheTVDB ${path.split('?')[0]} answered ${res.status}`);
  return (await res.json()).data;
}

const norm = s => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const english = (list, field, fallback) => list?.find(t => t.language === 'eng')?.[field] || fallback;
const best = (artworks, type, textless) => artworks?.filter(a => a.type === type && (textless ? !a.includesText && !a.language : a.language === 'eng' || !a.language))
  .sort((a, b) => b.score - a.score)[0]?.image;

async function resolveTitle(entry) {
  const hits = await tvdb(`/search?${new URLSearchParams({query: entry.query, type: entry.type, year: String(entry.year), limit: '10'})}`);
  const hit = hits.find(h => norm(h.name) === norm(entry.query) || norm(h.translations?.eng) === norm(entry.query)) || hits[0];
  if (!hit) throw new Error(`No TheTVDB ${entry.type} “${entry.query}” (${entry.year})`);
  const id = hit.tvdb_id;
  const d = await tvdb(`/${entry.type === 'movie' ? 'movies' : 'series'}/${id}/extended?meta=translations&short=false`);
  const us = d.contentRatings?.find(r => r.country === 'usa');
  const posterType = entry.type === 'movie' ? 14 : 2, backdropType = entry.type === 'movie' ? 15 : 3;
  const resolved = {
    tvdbId: Number(id), type: entry.type,
    name: english(d.translations?.nameTranslations, 'name', d.name).replace(/ \(\d{4}\)$/, ''),
    year: Number(d.year) || entry.year,
    overview: english(d.translations?.overviewTranslations, 'overview', d.overview),
    genres: (d.genres || []).map(g => g.name),
    // TheTVDB lacks a US rating for some titles; the catalog entry's `rating` fills the gap.
    rating: us?.name || entry.rating || null,
    runtime: d.runtime || d.averageRuntime || null,
    posterUrl: best(d.artworks, posterType) || d.image,
    poster: artFile(entry.key, 'poster'),
  };
  if (entry.backdrop) {
    resolved.backdropUrl = best(d.artworks, backdropType, true) || best(d.artworks, backdropType);
    resolved.backdrop = artFile(entry.key, 'backdrop');
  }
  if (entry.episode) {
    let found = null;
    for (let page = 0; !found && page < 20; page++) {
      const data = await tvdb(`/series/${id}/episodes/default/eng?page=${page}`);
      found = data.episodes?.find(e => e.seasonNumber === entry.episode.season && e.number === entry.episode.number);
      if (!data.episodes?.length) break;
    }
    if (!found) throw new Error(`No S${entry.episode.season}E${entry.episode.number} of ${resolved.name}`);
    resolved.episode = {id: found.id, season: found.seasonNumber, number: found.number, name: found.name,
      overview: found.overview, aired: found.aired, year: Number(found.year) || null, runtime: found.runtime};
  }
  return resolved;
}

const exists = p => stat(p).then(() => true, () => false);
const limit = 240e3;   // bytes per image
async function download(url, file, width) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  await mkdir(dirname(file), {recursive: true});
  const raw = file + '.download';
  await writeFile(raw, Buffer.from(await res.arrayBuffer()));
  try {
    // sips ships with macOS; elsewhere keep the original JPEG.
    for (const quality of [78, 70, 62, 54]) {
      execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), '--resampleWidth', String(width), raw, '--out', file], {stdio: 'ignore'});
      if ((await stat(file)).size <= limit) break;
    }
  } catch {
    await writeFile(file, await readFile(raw));
  }
  await rm(raw, {force: true});
}

let changed = false, downloaded = 0;
await mkdir(cache, {recursive: true});
catalog.resolved ??= {};
for (const entry of catalog.titles) {
  if (refresh || !catalog.resolved[entry.key]) {
    try {
      catalog.resolved[entry.key] = await resolveTitle(entry);
      changed = true;
      console.log(`resolved ${catalog.resolved[entry.key].name} (${catalog.resolved[entry.key].year})`);
    } catch (e) {
      console.warn(`skipped ${entry.key}: ${e.message}`);
      if (!catalog.resolved[entry.key]) continue;
    }
  }
  const r = catalog.resolved[entry.key];
  for (const kind of ['poster', 'backdrop']) {
    if (!r[kind] || !r[kind + 'Url']) continue;
    const file = join(cache, r[kind]);
    if (await exists(file)) continue;
    await download(r[kind + 'Url'], file, sizes[kind]);
    downloaded++;
  }
}
if (changed) await writeFile(catalogPath, JSON.stringify(catalog, null, 2) + '\n');
console.log(`tv: ${Object.keys(catalog.resolved).length} titles, ${downloaded} images downloaded${changed ? ', catalog updated' : ''}`);
