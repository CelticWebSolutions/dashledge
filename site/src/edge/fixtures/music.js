// The built-in Spotify widget (ui/spotify*.js), answered from a small library of real music.
// Shapes follow src-tauri/src/spotify_queue.rs (spotify_player, spotify_queue, spotify_panel,
// spotify_playlists, spotify_detail, …) and instruments.rs (spotify, spotify_spectrum).
// Playback is simulated: the position advances in real time, tracks roll over at their end,
// and transport, queue, playlist, album and device choices change what the next poll returns.
//
// Artists, albums, tracks, genres, release dates and durations come from ../music-catalog.js,
// resolved from the iTunes Search API by site/tools/fetch-music.mjs. Album covers are served
// from /edge/media/music/, which site/build.mjs fills from a git-ignored download cache.
// Playlists (names, covers, owner) are the demo's own.
import {page, slot} from '../layout.js';
import catalog from '../music-catalog.js';

const art = name => new URL(`../art/music/${name}.svg`, import.meta.url).href;
const cover = file => new URL(`../media/music/${file}`, import.meta.url).href;

// A stable 22-character Spotify-style ID for each item.
function sid(text) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let h = 2166136261, out = '';
  for (let i = 0; i < 22; i++) {
    for (const c of text + i) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    out += chars[h % chars.length];
  }
  return out;
}

// ---- Library ---------------------------------------------------------------------------
// One album per artist; iTunes has no artist photos, so an artist's picture is their cover.
const artists = {}, albums = [], tracks = {}, byKey = {};
for (const entry of catalog.albums.filter(e => e.resolved)) {
  const r = entry.resolved;
  const artist = artists[r.artistId] ??= {name: r.artist, uri: 'spotify:artist:' + sid('artist ' + r.artistId),
    art: cover(r.cover), genres: [], followers: null};
  if (!artist.genres.includes(r.genre)) artist.genres.push(r.genre);
  const album = {name: r.album, artist, uri: 'spotify:album:' + sid('album ' + r.collectionId), art: cover(r.cover),
    release: r.released, bpm: entry.bpm, tracks: []};
  albums.push(album);
  for (const [key, t] of Object.entries(r.tracks).sort((a, b) => a[1].number - b[1].number)) {
    const track = {uri: 'spotify:track:' + sid('track ' + t.id), title: t.name, artist, album,
      duration: Math.round(t.durationMs / 1000), bpm: entry.bpm};
    tracks[track.uri] = track;
    album.tracks.push(track.uri);
    byKey[key] = track.uri;
  }
}
// Catalog track keys, skipping any whose album didn't resolve.
const keyed = keys => keys.map(k => byKey[k]).filter(Boolean);

// Playlists: [name, cover, owner, [catalog track keys]]
const owner = 'Nova Reyes';
const playlistList = [
  ['Heavy Rotation', 'pl-heavy-rotation', owner, ['birds', 'espresso', 'dtmf', 'luther', 'femin', 'summer', 'sexy', 'places', '360', 'deeperwell', 'stchroma', 'ponpon', 'ppp', 'wildflower']],
  ['Deep Focus Hours', 'pl-deep-focus', owner, ['chihiro', 'may9', 'holdme', 'ten', 'adore', 'juna', 'nature', 'summer', 'cardinal']],
  ['Late Night Drive', 'pl-late-night-drive', owner, ['dracula', 'luther', 'tvoff', 'noid', 'birds', 'places', 'loser', 'nuevayol', 'vondutch']],
  ['Sunday Slow Burn', 'pl-sunday-slow-burn', owner, ['deeperwell', 'cardinal', 'sexy', 'juna', 'wildflower', 'holdme', 'toogood', 'ponpon']],
  ['Studio Warmup', 'pl-studio-warmup', owner, ['360', 'vondutch', 'hottogo', 'squabble', 'taste', 'apple', 'sticky']],
  ['Rainy Window', 'pl-rainy-window', owner, ['wildflower', 'chihiro', 'nature', 'may9', 'cardinal', 'juna', 'lunch']],
  ['Morning Pages', 'pl-morning-pages', owner, ['ponpon', 'deeperwell', 'juna', 'ppp', 'toogood', 'sexy']],
  ['Coffeehouse Acoustic', 'pl-coffeehouse', owner, ['cardinal', 'toogood', 'sexy', 'holdme', 'may9', 'nature']],
  ['Weekend Kitchen', 'pl-weekend-kitchen', owner, ['espresso', 'hottogo', 'baile', 'taste', 'bedchem', 'femin', 'apple']],
  ['Running in Neon', 'pl-running-neon', owner, ['360', 'squabble', 'places', 'vondutch', 'sticky', 'dracula', 'hottogo']],
  ['Golden Hour', 'pl-golden-hour', owner, ['espresso', 'summer', 'baile', 'pinkpony', 'ppp', 'nuevayol']],
  ['Fresh Finds Weekly', 'pl-fresh-finds', 'Dashledge Radio', ['summer', 'dracula', 'loser', 'dtmf', 'nuevayol', 'casual', 'lunch', 'adore']],
];
const playlists = playlistList.map(([name, pic, by, keys]) => ({
  name, owner: by, uri: 'spotify:playlist:' + sid('playlist ' + name), art: art(pic),
  followers: 1200 + (sid(name).charCodeAt(3) * 37), tracks: keyed(keys),
})).filter(p => p.tracks.length);
const contexts = Object.fromEntries([...playlists, ...albums].map(c => [c.uri, c]));

// ---- Devices ---------------------------------------------------------------------------
const devices = [
  {id: sid('device studio'), name: 'Studio Mac', type: 'Computer', is_active: true, volume_percent: 68},
  {id: sid('device living'), name: 'Living Room Speaker', type: 'Speaker', is_active: false, volume_percent: 42},
  {id: sid('device kitchen'), name: 'Kitchen Display', type: 'Speaker', is_active: false, volume_percent: 35},
  {id: sid('device phone'), name: 'Nova’s Phone', type: 'Smartphone', is_active: false, volume_percent: 80},
].map(d => ({...d, is_private_session: false, is_restricted: false, supports_volume: true}));

// ---- Player state ----------------------------------------------------------------------
const start = playlists[0];
const state = {
  context: start.uri,
  order: start.tracks.slice(),   // the context's own order, kept for un-shuffling
  list: start.tracks.slice(),    // what plays, in order
  index: 0,
  playing: true,
  base: 71.4,                    // seconds into the track at `at`
  at: Date.now(),
  shuffle: false,
  repeatMode: 'context',
  saved: new Set(keyed(['birds', 'summer', 'juna', 'deeperwell'])),
};
const current = () => tracks[state.list[state.index]];
const position = () => state.base + (state.playing ? (Date.now() - state.at) / 1000 : 0);
function seekTo(seconds) { state.base = Math.max(0, seconds); state.at = Date.now(); }

// Listening history: a believable afternoon, then whatever finishes during the visit.
const history = [];
{
  const recent = keyed(['places', 'ppp', 'chihiro', 'may9', 'luther', 'cardinal', 'dtmf', 'sexy', 'femin', 'stchroma',
    'summer', 'apple', 'holdme', 'espresso', 'deeperwell', 'nuevayol', 'juna', 'wildflower']);
  let at = Date.now() - 75000;
  for (const uri of recent) {
    const t = tracks[uri];
    at -= (t.duration + 4 + (t.title.length % 7) * 60) * 1000;
    history.push({uri: t.uri, at});
  }
}

// Move past every track that has ended since the last look.
function settle() {
  let guard = 0;
  while (state.playing && guard++ < 50) {
    const t = current(), pos = position();
    if (pos < t.duration) return;
    const endedAt = Date.now() - (pos - t.duration) * 1000;
    history.unshift({uri: t.uri, at: endedAt});
    if (state.repeatMode === 'track') { state.base = pos - t.duration; state.at = Date.now(); continue; }
    if (state.index + 1 < state.list.length) state.index++;
    else if (state.repeatMode === 'context') state.index = 0;
    else { state.playing = false; seekTo(0); return; }
    state.base = pos - t.duration; state.at = Date.now();
  }
}

function skip(step) {
  settle();
  const n = state.list.length;
  if (step < 0 && position() > 3) { seekTo(0); return; }
  let next = state.index + step;
  if (next >= n) next = state.repeatMode === 'off' ? n - 1 : 0;
  if (next < 0) next = state.repeatMode === 'off' ? 0 : n - 1;
  state.index = next; seekTo(0);
}

function shuffled(list, seed) {
  const out = list.slice();
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
function setShuffle(on) {
  settle();
  const now = state.list[state.index];
  state.shuffle = on;
  if (on) {
    const rest = state.list.filter((_, i) => i !== state.index);
    state.list = [now, ...shuffled(rest, Date.now() & 0xffff)];
    state.index = 0;
  } else {
    // Back to the context's order, keeping anything queued by hand.
    const extra = state.list.filter(u => !state.order.includes(u));
    state.list = [...state.order, ...extra.filter(u => u !== now)];
    if (!state.list.includes(now)) state.list.splice(0, 0, now);
    state.index = state.list.indexOf(now);
  }
}

function playContext(uri, firstTrack) {
  const context = contexts[uri];
  if (!context) throw new Error('Spotify could not find the device or item. (404 Not Found)');
  state.context = uri;
  state.order = context.tracks.slice();
  state.list = state.shuffle ? [context.tracks[0], ...shuffled(context.tracks.slice(1), Date.now() & 0xffff)] : context.tracks.slice();
  state.index = Math.max(0, firstTrack ? state.list.indexOf(firstTrack) : 0);
  state.playing = true; seekTo(0);
}

// Play a track now. Inside the current album or playlist, jump to it; otherwise slot it in next.
function playTrack(uri) {
  if (!tracks[uri]) throw new Error('Invalid Spotify URI.');
  settle();
  const at = state.list.indexOf(uri);
  if (at >= 0) state.index = at;
  else { state.list.splice(state.index + 1, 0, uri); state.index++; }
  state.playing = true; seekTo(0);
}

let queued = 0, queuedFor = null;
function enqueue(uri) {
  if (!tracks[uri]) throw new Error('Invalid Spotify URI.');
  settle();
  if (queuedFor !== state.list[state.index]) { queued = 0; queuedFor = state.list[state.index]; }
  state.list.splice(state.index + 1 + queued, 0, uri);
  queued++;
}

// ---- Response shapes -------------------------------------------------------------------
const activeDevice = () => devices.find(d => d.is_active);
function playerValue() {
  settle();
  const t = current();
  return {
    title: t.title, uri: t.uri, artist: t.artist.name, artistUri: t.artist.uri, restricted: false, disallows: {},
    album: t.album.name, artwork: t.album.art, playing: state.playing, position: Math.min(position(), t.duration),
    duration: t.duration, context: state.context, device: {...activeDevice()}, repeatMode: state.repeatMode,
    shuffle: state.shuffle, repeat: state.repeatMode !== 'off', status: '',
  };
}
const apiTrack = uri => {
  const t = tracks[uri];
  return {uri, name: t.title, duration_ms: t.duration * 1000, is_playable: true, artists: [{name: t.artist.name, uri: t.artist.uri}],
    album: {name: t.album.name, uri: t.album.uri, images: [{url: t.album.art, width: 600, height: 600}]}};
};
function upNext() {
  settle();
  const items = [];
  for (let i = state.index + 1; items.length < 12; i++) {
    if (i >= state.list.length) { if (state.repeatMode !== 'context') break; i = 0; }
    if (i === state.index) break;
    const t = tracks[state.list[i]];
    items.push({uri: t.uri, title: t.title, artist: t.artist.name, art: t.album.art});
  }
  return items;
}

function search(query, offset) {
  const words = query.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/\s+/).filter(Boolean);
  const all = Object.values(tracks);
  const text = t => `${t.title} ${t.artist.name} ${t.album.name} ${t.artist.genres.join(' ')}`.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let found = all.filter(t => words.every(w => text(t).includes(w)));
  if (!found.length) found = all.filter(t => words.some(w => text(t).split(/[^a-z0-9&]+/).some(x => x.startsWith(w.slice(0, 2)))));
  if (!found.length) found = all;
  const items = found.slice(offset, offset + 10).map(t => apiTrack(t.uri));
  return {tracks: {items, total: found.length, offset, next: offset + 10 < found.length ? 'more' : null}};
}

// ---- The spectrum: a plausible band analysis at the track's tempo --------------------------
const smooth = new Float32Array(32);
function spectrum(waveform) {
  if (!state.playing) return new Array(waveform ? 288 : 32).fill(0).map((v, i) => i < 32 ? 0 : 128);
  const t = current(), pos = position(), beat = 60 / t.bpm;
  const phase = (pos % beat) / beat, eighth = (pos % (beat / 2)) / (beat / 2);
  const bar = Math.floor(pos / beat) % 4;
  const kick = Math.exp(-phase * 7), snare = (bar === 1 || bar === 3) ? Math.exp(-phase * 9) : 0, hat = Math.exp(-eighth * 14);
  // Sections: a quieter intro and breakdown, a fuller chorus.
  const section = .72 + .28 * Math.sin(pos / 19 + t.bpm);
  const levels = [];
  for (let i = 0; i < 32; i++) {
    const x = i / 31;
    let v = 205 - 120 * x - 40 * x * x;                                 // pink-ish slope
    v += 80 * kick * Math.max(0, 1 - i / 6);                             // kick in the lows
    v += 70 * snare * Math.exp(-Math.pow((i - 14) / 5, 2));              // snare body
    v += 55 * hat * Math.max(0, (i - 20) / 11);                          // hats up top
    v += 34 * Math.sin(pos * (1.3 + i * .17) + i * 1.9) * (0.6 + .4 * x); // melody movement
    v += (Math.random() - .5) * 38;
    v *= section;
    smooth[i] = smooth[i] * .35 + Math.max(0, v) * .65;
    levels.push(Math.max(0, Math.min(255, Math.round(smooth[i]))));
  }
  if (waveform) {
    const energy = (levels[0] + levels[4] + levels[12]) / 765;
    for (let n = 0; n < 256; n++) {
      const a = n / 256 * Math.PI * 2;
      const s = Math.sin(a * 2 + pos * 3) * 52 * energy + Math.sin(a * 5 - pos * 7) * 26 * energy + Math.sin(a * 17 + pos * 13) * 9 + (Math.random() - .5) * 10;
      levels.push(Math.max(0, Math.min(255, Math.round(128 + s * (0.6 + kick * .6)))));
    }
  }
  return levels;
}

// ---- Commands ----------------------------------------------------------------------------
function transport(action, enabled) {
  settle();
  switch (action) {
    case 1:
      if (enabled !== state.playing) { state.base = position(); state.at = Date.now(); state.playing = enabled; }
      break;
    case 2: skip(1); break;
    case 3: skip(-1); break;
    case 4: setShuffle(!!enabled); break;
    case 5: state.repeatMode = enabled ? 'context' : 'off'; break;
    default: throw new Error('Unknown playback control.');
  }
}

export const handlers = {
  spotify_player({action = 0, enabled}) {
    if (action) { transport(action, enabled); return {accepted: true}; }
    return playerValue();
  },
  // The Mac's local Spotify app (used when no Web API client is set).
  spotify({action = 0}) {
    if (action) transport(action, action === 1 ? !state.playing : action === 4 ? !state.shuffle : state.repeatMode === 'off');
    return playerValue();
  },
  spotify_queue() { return {current: current().uri, items: upNext()}; },
  spotify_playlists({offset = 0}) {
    const page = playlists.slice(offset, offset + 50);
    return {items: page.map(p => ({uri: p.uri, name: p.name, owner: p.owner, art: p.art})), next: null};
  },
  spotify_play_playlist({uri}) { playContext(uri); return null; },
  spotify_play_queue_track({context, tracks: list}) {
    const first = list?.[0];
    if (!first) throw new Error('Choose a song from Up next.');
    if (context && contexts[context] && context !== state.context) playContext(context, first);
    else playTrack(first);
    return null;
  },
  spotify_detail({uri}) {
    const a = Object.values(artists).find(x => x.uri === uri);
    if (a) return {name: a.name, art: a.art, genres: a.genres, followers: a.followers, owner: null};
    const p = contexts[uri];
    if (p) return {name: p.name, art: p.art, genres: null, followers: p.followers ?? null, owner: p.owner ?? p.artist?.name ?? null};
    throw new Error('Spotify could not find the device or item. (404 Not Found)');
  },
  spotify_panel({action}) {
    switch (action?.kind) {
      case 'search': return search(action.query || '', action.offset || 0);
      case 'enqueue': enqueue(action.uri); return null;
      case 'devices': return {devices: devices.map(d => ({...d}))};
      case 'transfer': {
        const d = devices.find(x => x.id === action.device);
        if (!d) throw new Error('Spotify could not find the device or item. (404 Not Found)');
        devices.forEach(x => x.is_active = x === d);
        return null;
      }
      case 'volume': {
        const d = devices.find(x => x.id === action.device);
        if (d) d.volume_percent = action.percent;
        return null;
      }
      case 'seek': settle(); seekTo(Math.min(current().duration, action.milliseconds / 1000)); return null;
      case 'repeat': state.repeatMode = action.mode; return null;
      case 'releases': {
        const a = Object.values(artists).find(x => x.uri === action.artist);
        // The catalog's real albums by this artist, newest first.
        const items = albums.filter(al => al.artist === a).sort((x, y) => y.release.localeCompare(x.release))
          .map(al => ({uri: al.uri, name: al.name, album_type: 'album', release_date: al.release, images: [{url: al.art}]}));
        return {items: items.slice(action.offset || 0), next: null};
      }
      case 'play_album': playContext(action.uri); return null;
      case 'save': state.saved.add(action.uri); return null;
      case 'saved': return [state.saved.has(action.uri)];
      case 'history':
        settle();
        return {items: history.slice(0, 50).map(h => ({track: apiTrack(h.uri), played_at: new Date(h.at).toISOString()}))};
      default: throw new Error('Invalid Spotify control value.');
    }
  },
  spotify_spectrum({waveform}) { return spectrum(!!waveform); },
  spotify_catalog_link() { return null; },
  spotify_connect() { return null; },
};

// The widget keeps its Spotify connection in localStorage. Mark the demo as connected, with
// playlist, history and library access, the spectrum on and the Studio Mac as the device.
try {
  const client = 'd3e1f0a9b8c7465e9f2a1b0c3d4e5f60';
  for (const key of ['client', 'connectControl', 'playlistAccess', 'history', 'library'])
    localStorage.setItem('edge.spotify.' + key, client);
  localStorage.setItem('edge.spotify.authorizedAt', String(Date.now()));
  localStorage.setItem('edge.spotify.spectrum', 'on');
  localStorage.setItem('edge.spotify.device', JSON.stringify({client, id: devices[0].id, name: devices[0].name}));
} catch {}

export const pages = [
  page('spotify', 'Now Playing', 'One', [slot('music-spotify', 'spotify')], 10),
  page('studio', 'Studio', 'Featured', [slot('music-studio-spotify', 'spotify'), slot('music-studio-cpu', 'cpu'), slot('music-studio-gpu', 'gpu')], 15),
];
