// Resolves the demo's real music catalog against Apple's public iTunes Search API and
// downloads the album covers the Spotify demo shows.
//
// usage: node site/tools/fetch-music.mjs [--refresh]
//
// site/src/edge/music-catalog.js lists albums by artist, album title and the tracks wanted
// (each under a short key the fixture uses). The first run searches iTunes for each album,
// looks its tracks up, and writes what it found (IDs, names, genre, release date, durations,
// artwork URL, cover filename) back into the catalog under `resolved`, which is committed.
// Later runs only download covers missing from site/.media-cache/music/, from the stored
// artwork URLs, so a fresh checkout gets the same catalog. --refresh searches again.
//
// The covers are label artwork, so they stay out of git: site/.media-cache/ is ignored, and
// site/build.mjs copies it to dist/edge/media/music/ (running this script first if needed).
import {mkdir, stat, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const catalogPath = join(here, '../src/edge/music-catalog.js');
const cache = join(here, '../.media-cache/music');
const refresh = process.argv.includes('--refresh');
const catalog = (await import(pathToFileURL(catalogPath).href + '?' + Date.now())).default;

// iTunes allows roughly 20 calls a minute; stay well under it.
let last = 0;
async function itunes(path, params) {
  const wait = last + 3200 - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  last = Date.now();
  const url = `https://itunes.apple.com/${path}?` + new URLSearchParams({country: 'US', ...params});
  const res = await fetch(url);
  if (!res.ok) throw new Error(`iTunes ${path} answered ${res.status}`);
  return (await res.json()).results;
}

const norm = s => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

async function resolveAlbum(entry) {
  // Album search ranks covers and tributes highly, so find the artist, then their albums.
  const people = await itunes('search', {term: entry.artist, entity: 'musicArtist', limit: '10'});
  const person = people.find(r => norm(r.artistName) === norm(entry.artist));
  if (!person) throw new Error(`No iTunes artist ${entry.artist}`);
  const found = (await itunes('lookup', {id: String(person.artistId), entity: 'album', limit: '200'}))
    .filter(r => r.wrapperType === 'collection');
  const candidates = found.filter(r => !/ - (single|ep)$/i.test(r.collectionName) && norm(r.collectionName).startsWith(norm(entry.album)));
  // Prefer the plain album over deluxe or alternate editions, and the explicit (original) one.
  candidates.sort((a, b) => a.collectionName.length - b.collectionName.length
    || (b.collectionExplicitness === 'explicit') - (a.collectionExplicitness === 'explicit'));
  const album = candidates[0];
  if (!album) throw new Error(`No iTunes album for ${entry.artist} – ${entry.album}`);
  const songs = (await itunes('lookup', {id: String(album.collectionId), entity: 'song', limit: '200'})).filter(r => r.kind === 'song');
  const tracks = {};
  for (const [key, title] of Object.entries(entry.tracks)) {
    const song = songs.find(s => norm(s.trackName) === norm(title)) || songs.find(s => norm(s.trackName).startsWith(norm(title)));
    if (!song) throw new Error(`No track “${title}” on ${album.collectionName}`);
    tracks[key] = {id: song.trackId, name: song.trackName, durationMs: song.trackTimeMillis, number: song.trackNumber};
  }
  const artworkUrl = album.artworkUrl100.replace(/\/100x100bb\./, '/600x600bb.');
  return {
    collectionId: album.collectionId, artistId: album.artistId, artist: album.artistName, album: album.collectionName,
    genre: album.primaryGenreName, released: album.releaseDate.slice(0, 10), artworkUrl,
    cover: `${album.collectionId}.${artworkUrl.split('.').pop()}`, tracks,
  };
}

const exists = p => stat(p).then(() => true, () => false);
let changed = false, downloaded = 0;
await mkdir(cache, {recursive: true});
for (const entry of catalog.albums) {
  if (refresh || !entry.resolved) {
    try {
      entry.resolved = await resolveAlbum(entry);
      changed = true;
      console.log(`resolved ${entry.resolved.artist} – ${entry.resolved.album}`);
    } catch (e) {
      console.warn(`skipped: ${e.message}`);   // the fixture leaves out unresolved albums
      if (!entry.resolved) continue;
    }
  }
  const file = join(cache, entry.resolved.cover);
  if (!await exists(file)) {
    const res = await fetch(entry.resolved.artworkUrl);
    if (!res.ok) throw new Error(`Cover for ${entry.resolved.album} answered ${res.status}`);
    await writeFile(file, Buffer.from(await res.arrayBuffer()));
    downloaded++;
  }
}
if (changed) {
  await writeFile(catalogPath, '// The demo\'s real music, resolved from the iTunes Search API by site/tools/fetch-music.mjs.\n' +
    '// Edit `artist`, `album`, `bpm` (drives the spectrum only) and `tracks`; `resolved` is written by the script.\n' +
    '// Cover images are not committed: they download to site/.media-cache/music/.\n' +
    'export default ' + JSON.stringify(catalog, null, 2) + ';\n');
}
console.log(`music: ${catalog.albums.length} albums, ${downloaded} covers downloaded${changed ? ', catalog updated' : ''}`);
