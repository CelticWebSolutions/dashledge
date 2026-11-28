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
// The view runs in a sandboxed frame with an opaque origin, where a blob: media URL
// doesn't play. The MediaSource is attached with `video.srcObject` instead.
//
// Cameras send a keyframe every few seconds or less often, and WebKit won't evict the
// group of pictures being played. So the player trims only behind the playhead, at most
// every 5 seconds; restarts the stream when the buffer passes 90 seconds anyway; and
// restarts when no data arrives, or the picture stops moving, for 12 seconds.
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
      source = null;
    };
    // Append queued segments one at a time; stay near the live edge and trim old video.
    // A trim can remove nothing (WebKit keeps the group of pictures being played), so it
    // runs at most every 5 seconds: trimming on every pump would loop remove → updateend
    // → remove and never append again, freezing the picture.
    const pump = () => {
      if (!buffer || buffer.updating) return;
      const ranges = buffer.buffered;
      if (ranges.length) {
        const start = ranges.start(0), end = ranges.end(ranges.length - 1);
        if (end - video.currentTime > 2.5) video.currentTime = end - 0.4;
        // A camera that rarely sends a keyframe can't be trimmed at all: start afresh
        // before its buffer grows without bound.
        if (end - start > MAX_SPAN) { onState('reconnecting'); return restart(); }
        const now = Date.now();
        if (video.currentTime - start > maxBuffer * 1.5 && now - lastTrim > TRIM_EVERY) {
          lastTrim = now;
          try { buffer.remove(start, video.currentTime - maxBuffer); return; } catch {}
        }
      }
      const next = queue.shift();
      if (next) {
        try { buffer.appendBuffer(next); } catch (error) { onState('error'); restart(); }
      }
    };
    const attach = mime => {
      source = new Source();
      video.srcObject = source;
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
