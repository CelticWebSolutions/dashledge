// Demo stand-in for the Emby collector's snapshot.js: an invented home media server with
// four viewers watching real titles. The view reloads this file every five seconds, so the
// clock is kept on window: playback positions advance, Jonah pauses and resumes his episode,
// a library scan runs and finishes, and the bitrate trend follows whoever is playing.
// Titles, episodes, overviews, genres, ratings and runtimes come from TheTVDB via
// site/src/edge/tv-catalog.json. Posters and backdrops are not committed: site/tools/fetch-tv.mjs
// downloads them to site/.media-cache/tv/ and site/build.mjs copies them into art/ here.
// The viewer avatars are invented, drawn by site/tools/media-art.mjs.
(() => {
  const now = Date.now();
  const demo = window.__embyDemo ??= {start: now};
  const t = (now - demo.start) / 1000;
  const ticks = s => Math.round(s * 1e7);
  // File names are artFile(key, 'poster' | 'backdrop') in site/tools/fetch-tv.mjs.
  const art = {
    dune: 'art/b304d20660cd9e3472b21766bca26293.jpg', duneWide: 'art/3d7d5c1f9ea235a23ea0f4e04c3584f4.jpg',
    severance: 'art/3db0cb4e1756ea2f7f8e35a7357afe9c.jpg', severanceWide: 'art/730a0e1a5f89ccd4f158ec964edd79d1.jpg',
    anora: 'art/c8bff972c799bc29ad4cfe56b86fee15.jpg', anoraWide: 'art/19ab9be078c03d64b2ef45a9b2abbb68.jpg',
    shogun: 'art/ea8976f2383c7f822ce45bb9bf40da01.jpg', shogunWide: 'art/544bebb9c2820ba309c5b897f9ccefad.jpg',
    sinners: 'art/ad5f4c793f5d5b6845a7fe6508c9eabb.jpg', pitt: 'art/96d931c7f6240950e81652f787b7d195.jpg',
    adolescence: 'art/7fc8edc928ac1a21cee5d065085270b6.jpg', andor: 'art/5cc156db2203480d8e969ae78e08a541.jpg',
    maren: 'art/2d7c4ea7b3b07695de803d651dcb434a.jpg', theo: 'art/84454825aa77dc6be5d7dfaacac68cd9.jpg',
    priya: 'art/df27e522cc518e24d55986cb77ef1852.jpg', jonah: 'art/e827bfb15e993980001848fca7841c52.jpg',
  };

  // Jonah's episode: paused for a minute, then playing for a minute, and so on.
  const jonahPaused = at => ((at % 120) + 120) % 120 < 60;
  const jonahPlayed = at => Math.floor(at / 120) * 60 + Math.max(0, (at % 120) - 60);

  const streams = [
    {id: 'demo-s1', itemId: 'm-4101', user: 'Maren', avatar: art.maren, client: 'Emby for Apple TV', device: 'Living Room', clientVersion: '2.1.4',
      type: 'Movie', title: 'Dune: Part Two', year: 2024, rating: 'PG-13', poster: art.dune, backdrop: art.duneWide,
      genres: ['Drama', 'Science Fiction'],
      overview: 'Paul Atreides unites with Chani and the Fremen while on a warpath of revenge against the conspirators who destroyed his family. Facing a choice between the love of his life and the fate of the known universe, he endeavors to prevent a terrible future only he can foresee.',
      duration: 167 * 60, start: 5870, playing: () => true,
      method: 'DirectPlay', container: 'mkv', bitrate: 48.2e6, video: '4K HEVC HDR10', audio: 'English TrueHD Atmos 7.1', videoMode: 'Direct play', audioMode: 'Direct play'},
    {id: 'demo-s2', itemId: 'e-7725', user: 'Theo', avatar: art.theo, client: 'Emby for iOS', device: 'Theo’s iPad', clientVersion: '2.2.31',
      type: 'Episode', series: 'Severance', title: 'Chikhai Bardo', season: 2, episode: 7, year: 2025, rating: 'TV-MA',
      poster: art.severance, backdrop: art.severanceWide, genres: ['Science Fiction', 'Drama', 'Thriller'],
      overview: 'An old romance intersects with a deadly present threat.',
      duration: 50 * 60, start: 1310, playing: () => true,
      method: 'Transcode', container: 'ts', bitrate: 8.0e6, video: '1080p H264', audio: 'English AAC Stereo', videoMode: 'Transcode', audioMode: 'Transcode'},
    {id: 'demo-s3', itemId: 'm-3388', user: 'Priya', avatar: art.priya, client: 'Emby Web', device: 'Studio Mac', clientVersion: '4.8.10',
      type: 'Movie', title: 'Anora', year: 2024, rating: 'R', poster: art.anora, backdrop: art.anoraWide,
      genres: ['Comedy', 'Drama', 'Romance'],
      overview: 'A young sex worker from Brooklyn meets and impulsively marries the son of an oligarch. Once the news reaches Russia, her fairytale is threatened.',
      duration: 139 * 60, start: 2210, playing: () => true,
      method: 'Remux', container: 'mkv', bitrate: 21.6e6, video: '1080p HEVC', audio: 'English EAC3 5.1', videoMode: 'Stream copy', audioMode: 'Stream copy'},
    {id: 'demo-s4', itemId: 'e-9012', user: 'Jonah', avatar: art.jonah, client: 'Emby for Android TV', device: 'Den TV', clientVersion: '2.0.96',
      type: 'Episode', series: 'Shōgun', title: 'Crimson Sky', season: 1, episode: 9, year: 2024, rating: 'TV-MA',
      poster: art.shogun, backdrop: art.shogunWide, genres: ['Drama', 'Adventure', 'Action'],
      overview: 'Mariko arrives in Osaka for the fight of her life. Blackthorne and Yabushige scramble to save their own heads as their options dwindle.',
      duration: 60 * 60, start: 2402, playing: at => !jonahPaused(at), played: jonahPlayed,
      method: 'DirectPlay', container: 'mkv', bitrate: 12.4e6, video: '1080p H264', audio: 'Japanese AC3 5.1', videoMode: 'Direct play', audioMode: 'Direct play'},
  ];

  const sessions = streams.map(({start, playing, played, duration, ...s}) => {
    const watched = played ? played(t) : t;
    return {...s, last: new Date(now - 4000).toISOString(), paused: !playing(t),
      duration: ticks(duration), position: ticks((start + watched) % duration)};
  });
  sessions.push(
    {id: 'demo-s5', user: 'Noor', client: 'Emby for Samsung', device: 'Bedroom TV', last: new Date(now - 6 * 60000).toISOString(), paused: false},
    {id: 'demo-s6', user: 'Callum', client: 'Emby for Android', device: 'Pixel 9', last: new Date(now - 11 * 60000).toISOString(), paused: false},
  );

  // Five minutes of estimated bitrate on a six-second grid, so the line slides as time passes.
  const rateAt = at => {
    const s = (at - demo.start) / 1000;
    const wobble = Math.sin(at / 23000) * 2.4e6 + Math.sin(at / 7100) * 1.1e6;
    return streams.reduce((sum, x) => sum + (x.playing(s) ? x.bitrate : 0), 0) + wobble;
  };
  const rates = [];
  for (let at = Math.floor((now - 300000) / 6000) * 6000 + 6000; at <= now; at += 6000) rates.push({at, value: rateAt(at), known: true});

  // A library scan runs for three minutes out of every four.
  const scan = t % 240;
  const tasks = scan < 180 ? [{name: 'Scan media library', progress: 22 + scan / 180 * 78}] : [];

  // Only the newest addition carries a poster, as the collector sends it.
  const recent = [
    {itemId: 'm-5120', title: 'Sinners', type: 'Movie', year: 2025, rating: 'R', poster: art.sinners},
    {itemId: 'm-5118', title: 'One Battle After Another', type: 'Movie', year: 2025, rating: 'R'},
    {itemId: 's-0871', title: 'The Pitt', type: 'Series', year: 2025, rating: 'TV-MA'},
    {itemId: 'm-5102', title: 'Weapons', type: 'Movie', year: 2025, rating: 'R'},
    {itemId: 's-0866', title: 'Adolescence', type: 'Series', year: 2025, rating: 'TV-MA'},
    {itemId: 's-0862', title: 'The Studio', type: 'Series', year: 2025, rating: 'TV-MA'},
    {itemId: 'm-5090', title: 'Conclave', type: 'Movie', year: 2024, rating: 'PG'},
    {itemId: 's-0859', title: 'Andor', type: 'Series', year: 2022, rating: 'TV-14'},
  ];

  const weekly = [
    {id: 'e-7725', title: 'Severance', seconds: 61 * 3600 + 22 * 60, poster: art.severance},
    {id: 'm-4101', title: 'Dune: Part Two', seconds: 23 * 3600 + 48 * 60, poster: art.dune},
    {id: 'e-9012', title: 'Shōgun', seconds: 19 * 3600 + 5 * 60, poster: art.shogun},
    {id: 's-0871', title: 'The Pitt', seconds: 14 * 3600 + 31 * 60, poster: art.pitt},
    {id: 'm-3388', title: 'Anora', seconds: 11 * 3600 + 12 * 60, poster: art.anora},
    {id: 's-0859', title: 'Andor', seconds: 9 * 3600 + 40 * 60, poster: art.andor},
    {id: 'm-5120', title: 'Sinners', seconds: 7 * 3600 + 3 * 60, poster: art.sinners},
    {id: 's-0866', title: 'Adolescence', seconds: 4 * 3600 + 47 * 60, poster: art.adolescence},
  ];

  const at = now - 1200;
  window.serverSnapshot?.({kind: 'emby', at: now, rates, sections: {
    sessions: {at, value: sessions},
    recent: {at: now - 240000, value: recent},
    info: {at: now - 60000, value: {ServerName: 'hearth', Version: '4.8.10.0', HasUpdateAvailable: false, HasPendingRestart: false}},
    tasks: {at, value: tasks},
    event: {at: now - 30000, value: [{name: 'Library scan completed · 6 new items', at: new Date(now - 30000).toISOString()}]},
    counts: {at: now - 300000, value: {MovieCount: 1286, SeriesCount: 214, EpisodeCount: 9873}},
    weekly: {at: now - 600000, value: {source: 'Server history', entries: weekly}},
  }});
})();
