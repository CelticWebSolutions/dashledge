// Live video from a go2rtc MSE stream (Frigate's live view) in a Dashledge view.
//
// Manifest:
//   "permissions": ["stream"],
//   "streams": [{"id": "live", "path": "live/mse/api/ws?src={camera}"}]
// (go2rtc on its own port uses "api/ws?src={camera}".)
//
// View:
//   <video id="camera" muted playsinline></video>
//   <script src="mse-player.js"></script>
//   const player = playLive(document.getElementById('camera'), 'live', {camera: 'front_door'},
//     {onState: state => status.textContent = state});
//   player.stop();
// States: connecting, live, reconnecting, paused, unavailable, limit (too many streams
// open: fall back to snapshots; it keeps retrying in case a slot frees), unsupported, error.
//
// The view runs in a sandboxed frame with an opaque origin. On the Mac, WebKit won't play a
// blob: media URL there, so the MediaSource is attached with `video.srcObject`. Chromium
// (WebView2 on Windows) refuses a MediaSource as srcObject, so there the player falls
// back to a blob: URL, which the view's CSP allows for media.
//
// Cameras send a keyframe every few seconds or less often, and WebKit won't evict the
// group of pictures being played. So the player trims only behind the playhead, at most
// every 5 seconds, measuring from the range being played (a trim can leave a 0.1 s sliver
// of a keyframe behind as its own range). It restarts the stream when the playing range
// passes 90 seconds anyway, and when no data arrives, or the picture stops moving, for
// 12 seconds.
(() => {
  const Source = window.ManagedMediaSource || window.MediaSource;
  // What go2rtc may send, best first. It picks the first one the stream can use.
  const CANDIDATES = ['avc1.640029', 'avc1.64002A', 'avc1.640033', 'hvc1.1.6.L153.B0', 'mp4a.40.2', 'mp4a.40.5', 'flac', 'opus'];
  const supported = () => CANDIDATES.filter(codec => Source?.isTypeSupported(`video/mp4; codecs="${codec}"`)).join(',');
  const STALL = 12000, TRIM_EVERY = 5000, MAX_SPAN = 90;

  window.playLive = function playLive(video, streamId, params = {}, {onState = () => {}, maxBuffer = 10} = {}) {
    let stream = null, source = null, buffer = null, queue = [], stopped = false, paused = false, retry = 1000, timer = 0;
    let watchdog = 0, lastData = 0, lastTrim = 0;
    video.muted = true;
    video.playsInline = true;
    video.disableRemotePlayback = true; // ManagedMediaSource needs this before attaching.

    const reset = () => {
      queue = [];
      buffer = null;
      if (source && video.srcObject === source) video.srcObject = null;
      if (objectURL) { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(objectURL); objectURL = ''; }
      source = null;
    };
    // Append queued segments one at a time; stay near the live edge and trim old video.
    // A trim can remove nothing (WebKit keeps the group of pictures being played), so it
    // runs at most every 5 seconds: trimming on every pump would loop remove → updateend
    // → remove and never append again, freezing the picture. A trim can also leave a 0.1 s
    // sliver of a removed keyframe behind as its own range, so the buffer is measured from
    // the range being played, and each trim takes old slivers with it.
    const pump = () => {
      if (!buffer || buffer.updating) return;
      const ranges = buffer.buffered;
      if (ranges.length) {
        const last = ranges.length - 1, end = ranges.end(last), oldest = ranges.start(0);
        if (end - video.currentTime > 2.5) video.currentTime = end - 0.4;
        const t = video.currentTime;
        let playing = last;
        for (let i = 0; i < ranges.length; i++) if (t >= ranges.start(i) - 0.1 && t <= ranges.end(i) + 0.1) playing = i;
        const start = ranges.start(playing);
        // A camera whose playing range really can't be trimmed (it rarely sends a keyframe)
        // starts afresh before its buffer grows without bound.
        if (end - start > MAX_SPAN) { onState('reconnecting'); return restart(); }
        const now = Date.now();
        if (now - lastTrim > TRIM_EVERY && (t - start > maxBuffer * 1.5 || playing > 0)) {
          lastTrim = now;
          const to = Math.max(oldest, t - maxBuffer);
          if (to > oldest + 0.05) {
            try { buffer.remove(oldest, to); return; } catch {}
          }
        }
      }
      const next = queue.shift();
      if (next) {
        try { buffer.appendBuffer(next); } catch (error) { onState('error'); restart(); }
      }
    };
    let objectURL = '';
    const attach = mime => {
      source = new Source();
      try {
        video.srcObject = source;
      } catch {
        objectURL = URL.createObjectURL(source);
        video.src = objectURL;
      }
      source.addEventListener('sourceopen', () => {
        try {
          buffer = source.addSourceBuffer(mime);
          buffer.mode = 'segments';
          buffer.addEventListener('updateend', pump);
          pump();
          video.play().catch(() => {});
        } catch (error) {
          onState('unsupported');
        }
      }, {once: true});
    };
    // Forget the current stream first, so its own close event doesn't restart it again.
    const drop = () => {
      const current = stream;
      stream = null;
      clearInterval(watchdog);
      current?.close();
      reset();
    };
    const restart = () => {
      if (stopped) return;
      drop();
      clearTimeout(timer);
      timer = setTimeout(start, retry);
      retry = Math.min(retry * 2, 10000);
    };
    async function start() {
      if (stopped || paused || stream) return;
      if (!Source) return onState('unsupported');
      onState('connecting');
      let current;
      try {
        current = await Dashledge.stream.open(streamId, params);
      } catch (error) {
        // Past the placement's or widget's stream limit: show snapshots until a slot frees.
        onState(String(error?.message).startsWith('Stream limit:') ? 'limit' : 'unavailable');
        return restart();
      }
      if (stopped || paused) return current.close();
      stream = current;
      lastData = Date.now();
      // Restart when the server goes quiet, or when data arrives but the picture stops
      // moving (a decoder that fell behind and dropped segments it needed).
      let lastTime = -1, still = Date.now();
      watchdog = setInterval(() => {
        const now = Date.now();
        if (now - lastData > STALL) { onState('reconnecting'); return restart(); }
        if (!buffer || video.paused || document.hidden) { still = now; return; }
        if (video.currentTime !== lastTime) { lastTime = video.currentTime; still = now; }
        else if (now - still > STALL) { onState('reconnecting'); restart(); }
      }, 3000);
      current.onopen = () => current.send(JSON.stringify({type: 'mse', value: supported()}));
      current.onmessage = ({data}) => {
        if (stream !== current) return;
        lastData = Date.now();
        if (typeof data !== 'string') {
          queue.push(data);
          if (queue.length > 120) queue.splice(0, queue.length - 60); // fell behind: drop the oldest
          return pump();
        }
        const message = JSON.parse(data);
        if (message.type === 'mse') { retry = 1000; onState('live'); attach(message.value); }
        else if (message.type === 'error') { onState('error'); restart(); }
      };
      current.onclose = () => {
        if (stream !== current) return;
        stream = null;
        if (!stopped && !paused) { onState('reconnecting'); restart(); }
      };
    }
    // Hidden pages don't need video; resume when the page shows again.
    const visibility = () => {
      paused = document.hidden;
      if (paused) { clearTimeout(timer); drop(); onState('paused'); } else start();
    };
    document.addEventListener('visibilitychange', visibility);
    start();
    return {
      stop() {
        stopped = true;
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', visibility);
        drop();
      },
    };
  };
})();
