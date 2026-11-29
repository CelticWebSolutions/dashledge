// A video clip (a highlight, a recording, a trailer) in a Dashledge view, with touch-sized
// controls. Copy this file into your view.
//
// Manifest:
//   "permissions": ["media"],
//   "media": ["https://cdn.example.com/clips/*/*.mp4"]   // and the host in connector.hosts
//
// View (the player fills `stage`, so give it a size):
//   <script src="clip-player.js"></script>
//   const player = playClip(document.getElementById('stage'), 'https://cdn.example.com/clips/12/goal.mp4',
//     {title: 'Goal: Kane 54′', keepUntil: endOfToday, onState: state => console.log(state), onClose: () => back()});
//   player.stop();
// States: loading, playing, paused, ended, error. `error` comes with a message as the
// second argument.
//
// The source is a path or URL for `Dashledge.media.open`, or `{media: path}`. Other kinds of
// source, such as an embedded video service, would arrive as their own key with their own
// capability; the controls and states stay the same.
//
// How it plays:
// - The <video> is made with document.createElement. One cloned from a <template> plays but
//   shows black in WebKit.
// - It starts with sound. When WebKit refuses that, the clip plays muted and offers a
//   "Tap for sound" button instead of waiting.
// - The seek bar is a range input marked data-edge-range, so a drag on the Edge seeks
//   instead of turning the page.
// - On a short strip the controls sit beside the picture, so they never cover it.
// - stop() pauses, drops the src and releases the clip, so Dashledge can let the file go.
(() => {
  const STYLE = `
.dl-clip{position:absolute;inset:0;container-type:size;background:#000;overflow:hidden;
  --s:var(--px-scale,1);font:600 calc(15px*var(--s))/1.2 system-ui,sans-serif;color:#fff}
/* Pinned, not sized in percent: a percentage height in a grid or flex parent resolves to nothing or to the clip's own size. */
.dl-clip video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000}
.dl-clip-bar{position:absolute;inset:auto 0 0 0;display:flex;align-items:center;gap:calc(8px*var(--s));
  padding:calc(6px*var(--s)) calc(10px*var(--s));background:linear-gradient(transparent,rgba(0,0,0,.78) 45%)}
.dl-clip-top{position:absolute;inset:0 0 auto 0;display:flex;align-items:center;gap:calc(10px*var(--s));
  padding:calc(6px*var(--s)) calc(10px*var(--s));background:linear-gradient(rgba(0,0,0,.7),transparent)}
.dl-clip-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dl-clip button{display:grid;place-items:center;min-width:calc(44px*var(--s));height:calc(44px*var(--s));padding:0 calc(10px*var(--s));
  border:0;border-radius:calc(22px*var(--s));background:rgba(255,255,255,.14);color:inherit;font:inherit;cursor:pointer}
.dl-clip button:active{background:rgba(255,255,255,.3)}
.dl-clip button:focus-visible{outline:calc(2px*var(--s)) solid var(--accent,#fff);outline-offset:calc(2px*var(--s))}
.dl-clip button svg{width:calc(20px*var(--s));height:calc(20px*var(--s));fill:currentColor}
.dl-clip input[type=range]{flex:1;min-width:0;height:calc(44px*var(--s));accent-color:var(--accent,#fff);margin:0}
.dl-clip-time{font-variant-numeric:tabular-nums;white-space:nowrap;min-width:6.4em;text-align:right}
.dl-clip-sound{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%)}
.dl-clip-note{position:absolute;inset:0;display:grid;place-items:center;text-align:center;padding:1em;color:rgba(255,255,255,.8)}
.dl-clip [hidden]{display:none}
/* A short strip: the picture on the left, title and controls beside it instead of over it. */
@container (max-height: 300px) and (min-aspect-ratio: 3/1) {
  .dl-clip video{right:auto;width:calc(100cqh*16/9)}
  .dl-clip-top,.dl-clip-bar{left:calc(100cqh*16/9);background:none;padding-left:calc(16px*var(--s))}
  .dl-clip-top{bottom:50%;align-items:flex-end}
  .dl-clip-bar{top:50%;align-items:flex-start}
  .dl-clip-sound{left:calc(50cqh*16/9)}
}`;
  const ICONS = {
    play: 'M8 5v14l11-7z', pause: 'M6 5h4v14H6zm8 0h4v14h-4z',
    sound: 'M3 9v6h4l5 5V4L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z',
    muted: 'M3 9v6h4l5 5V4L7 9H3zm13.6 3 2.7-2.7-1.4-1.4-2.7 2.7-2.7-2.7-1.4 1.4 2.7 2.7-2.7 2.7 1.4 1.4 2.7-2.7 2.7 2.7 1.4-1.4z',
    close: 'M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z',
  };
  let styled = false;
  const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;
  const clock = s => {
    if (!Number.isFinite(s)) return '0:00';
    s = Math.max(0, Math.floor(s));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };
  const sourceOf = source => (typeof source === 'string' ? {media: source} : source || {});

  window.playClip = function playClip(container, source, options = {}) {
    if (!styled) {
      const style = document.createElement('style');
      style.textContent = STYLE;
      document.head.append(style);
      styled = true;
    }
    const {title = '', keepUntil, connection, onState = () => {}, onClose = null} = options;
    const root = document.createElement('div');
    root.className = 'dl-clip';
    root.innerHTML = `<div class="dl-clip-note">Loading…</div>
      <div class="dl-clip-top"><span class="dl-clip-title"></span>${onClose ? `<button type="button" data-close aria-label="Close">${icon('close')}</button>` : ''}</div>
      <button type="button" class="dl-clip-sound" hidden>${icon('sound')}&nbsp;Tap for sound</button>
      <div class="dl-clip-bar" hidden>
        <button type="button" data-play aria-label="Pause">${icon('pause')}</button>
        <input type="range" min="0" max="1000" value="0" step="1" data-edge-range aria-label="Position">
        <span class="dl-clip-time">0:00 / 0:00</span>
        <button type="button" data-mute aria-label="Mute">${icon('sound')}</button>
      </div>`;
    root.querySelector('.dl-clip-title').textContent = title;
    const video = document.createElement('video');
    video.playsInline = true;
    video.preload = 'auto';
    root.prepend(video);
    // The player fills the container, whatever its layout; it needs a positioned box.
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    container.replaceChildren(root);

    const note = root.querySelector('.dl-clip-note'), bar = root.querySelector('.dl-clip-bar');
    const playButton = root.querySelector('[data-play]'), muteButton = root.querySelector('[data-mute]');
    const seek = root.querySelector('input[type=range]'), time = root.querySelector('.dl-clip-time');
    const soundOffer = root.querySelector('.dl-clip-sound');
    let clip = null, stopped = false, dragging = false, starting = false, state = '';
    const report = (next, detail) => { if (next !== state || detail) { state = next; onState(next, detail); } };
    const fail = message => {
      if (stopped) return;
      note.textContent = message;
      note.hidden = false;
      bar.hidden = true;
      report('error', message);
    };
    const paint = () => {
      const playing = !video.paused && !video.ended;
      playButton.innerHTML = icon(playing ? 'pause' : 'play');
      playButton.setAttribute('aria-label', playing ? 'Pause' : 'Play');
      muteButton.innerHTML = icon(video.muted ? 'muted' : 'sound');
      muteButton.setAttribute('aria-label', video.muted ? 'Unmute' : 'Mute');
      if (!video.muted) soundOffer.hidden = true;
      if (!dragging && video.duration) seek.value = String(Math.round(video.currentTime / video.duration * 1000));
      time.textContent = clock(video.currentTime) + ' / ' + clock(video.duration);
    };
    const start = async () => {
      starting = true;
      try {
        await video.play();
      } catch (error) {
        if (error?.name !== 'NotAllowedError' || stopped) return;
        // No sound without a real interaction: play muted and offer it.
        video.muted = true;
        soundOffer.hidden = false;
        // Refused even muted: wait on the play button.
        await video.play().catch(() => report('paused'));
      } finally {
        starting = false;
      }
      paint();
    };

    video.addEventListener('loadedmetadata', () => { note.hidden = true; bar.hidden = false; paint(); });
    video.addEventListener('timeupdate', paint);
    video.addEventListener('volumechange', paint);
    video.addEventListener('playing', () => { note.hidden = true; paint(); report('playing'); });
    video.addEventListener('pause', () => { paint(); if (!video.ended && !starting) report('paused'); });
    video.addEventListener('ended', () => { paint(); report('ended'); });
    video.addEventListener('waiting', () => report('loading'));
    video.addEventListener('error', () => fail('This clip won’t play here.'));
    playButton.addEventListener('click', () => (video.paused || video.ended ? start() : video.pause()));
    muteButton.addEventListener('click', () => { video.muted = !video.muted; });
    soundOffer.addEventListener('click', () => { video.muted = false; start(); });
    seek.addEventListener('input', () => {
      dragging = true;
      if (video.duration) time.textContent = clock(seek.value / 1000 * video.duration) + ' / ' + clock(video.duration);
    });
    seek.addEventListener('change', () => {
      dragging = false;
      if (video.duration) video.currentTime = seek.value / 1000 * video.duration;
    });
    root.querySelector('[data-close]')?.addEventListener('click', () => onClose());

    report('loading');
    const {media} = sourceOf(source);
    if (typeof media !== 'string' || !media) fail('No clip to play.');
    else window.Dashledge.media.open(media, {keepUntil, connection}).then(opened => {
      if (stopped) return opened.close();
      clip = opened;
      video.src = opened.url;
      start();
    }, error => fail(String(error?.message || '').startsWith('Media limit:') ? 'Too many clips are open. Close one and try again.'
      : 'The clip didn’t load.'));

    return {
      video,
      stop() {
        if (stopped) return;
        stopped = true;
        video.pause();
        video.removeAttribute('src');
        video.load();
        clip?.close();
        root.remove();
      },
    };
  };
})();
