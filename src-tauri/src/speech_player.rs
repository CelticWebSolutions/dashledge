//! Plays the natural voice's audio: the WAV files the speech runtime writes (`kokoro.rs`),
//! at Dashledge's own volume, so muting it or turning it down leaves the system volume and
//! other apps alone. One clip plays at a time; a new one replaces it.
//!
//! On the Mac this is `speech.m` (AVAudioPlayer). Elsewhere a thread of its own plays
//! through rodio: WASAPI on Windows, ALSA on Linux (PipeWire and PulseAudio answer there
//! too). It opens the output device for the first clip and closes it once nothing has
//! played for half a minute, so an idle Dashledge holds no audio device.
//!
//! `play` reads the whole file before it returns, as AVAudioPlayer does: the caller deletes
//! it straight after, and Windows can't delete a file that's still open.

use std::path::Path;

/// Plays `file` at `volume` 0…1, replacing whatever is playing. Returns its length in
/// seconds, or 0 when it can't be played.
pub fn play(file: &Path, volume: f32) -> f64 {
    imp::play(file, clamp_volume(volume))
}

/// Stops what's playing, if anything.
pub fn stop() {
    imp::stop();
}

/// Volume is 0…1; anything else (NaN included) is silence rather than a surprise.
fn clamp_volume(volume: f32) -> f32 {
    if volume.is_finite() {
        volume.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::ffi::{c_char, CString};
    use std::path::Path;

    extern "C" {
        fn speech_play_file(path: *const c_char, volume: f32) -> f64;
        fn speech_stop();
    }

    pub fn play(file: &Path, volume: f32) -> f64 {
        match CString::new(file.to_string_lossy().as_bytes()) {
            Ok(path) => unsafe { speech_play_file(path.as_ptr(), volume) },
            Err(_) => 0.0,
        }
    }

    pub fn stop() {
        unsafe { speech_stop() };
    }
}

/// A decoded clip: interleaved samples, -1…1.
#[cfg_attr(target_os = "macos", allow(dead_code))]
struct Clip {
    channels: u16,
    rate: u32,
    samples: Vec<f32>,
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
impl Clip {
    fn seconds(&self) -> f64 {
        self.samples.len() as f64 / (f64::from(self.rate) * f64::from(self.channels))
    }
}

/// The longest clip played: far more than a 500-character line takes to say.
#[cfg_attr(target_os = "macos", allow(dead_code))]
const MAX_SECONDS: u64 = 10 * 60;

/// Reads a whole WAV: PCM of 8 to 32 bits or 32-bit float, mono or stereo, 8–192 kHz, at
/// most `MAX_SECONDS`. Anything else is `None`.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn decode<R: std::io::Read>(reader: R) -> Option<Clip> {
    let wav = hound::WavReader::new(reader).ok()?;
    let spec = wav.spec();
    if !(1..=2).contains(&spec.channels) || !(8_000..=192_000).contains(&spec.sample_rate) {
        return None;
    }
    let limit = MAX_SECONDS * u64::from(spec.sample_rate) * u64::from(spec.channels);
    if u64::from(wav.len()) > limit {
        return None;
    }
    let samples: Vec<f32> = match (spec.sample_format, spec.bits_per_sample) {
        (hound::SampleFormat::Float, 32) => wav.into_samples::<f32>().collect::<Result<_, _>>().ok()?,
        (hound::SampleFormat::Int, bits @ 8..=32) => {
            let scale = 1.0 / (1u64 << (bits - 1)) as f32;
            wav.into_samples::<i32>().map(|s| s.map(|s| s as f32 * scale)).collect::<Result<_, _>>().ok()?
        }
        _ => return None,
    };
    Some(Clip { channels: spec.channels, rate: spec.sample_rate, samples })
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use super::{decode, Clip};
    use rodio::{buffer::SamplesBuffer, ChannelCount, DeviceSinkBuilder, MixerDeviceSink, Player, SampleRate};
    use std::path::Path;
    use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::OnceLock;
    use std::time::{Duration, Instant};

    /// How long the output device stays open with nothing playing.
    const IDLE_CLOSE: Duration = Duration::from_secs(30);
    /// How long `play` waits for the device to open before giving up on the clip.
    const OPEN_WAIT: Duration = Duration::from_secs(3);

    /// Counts stops. A stop never waits for room in the queue: the thread compares this
    /// with the count each clip was sent under, so nothing sent before a stop plays after it.
    static STOPS: AtomicU64 = AtomicU64::new(0);

    enum Command {
        /// The clip, its volume, the stop count it was sent under, and where to answer
        /// whether it started.
        Play(Clip, f32, u64, SyncSender<bool>),
        /// Wakes the thread to look at `STOPS`; dropped harmlessly when the queue is full.
        Stop,
    }

    /// The player thread's queue. Bounded: speech plays one sentence at a time, so it never
    /// holds more than a stop and a clip.
    fn sender() -> Option<&'static SyncSender<Command>> {
        static SENDER: OnceLock<Option<SyncSender<Command>>> = OnceLock::new();
        SENDER
            .get_or_init(|| {
                let (tx, rx) = sync_channel(4);
                std::thread::Builder::new().name("speech-player".into()).spawn(move || run(rx)).ok().map(|_| tx)
            })
            .as_ref()
    }

    pub fn play(file: &Path, volume: f32) -> f64 {
        let Some(clip) = std::fs::File::open(file).ok().map(std::io::BufReader::new).and_then(decode) else {
            return 0.0;
        };
        let seconds = clip.seconds();
        let Some(tx) = sender() else { return 0.0 };
        let (answer, started) = sync_channel(1);
        if tx.try_send(Command::Play(clip, volume, STOPS.load(Ordering::SeqCst), answer)).is_err() {
            return 0.0;
        }
        match started.recv_timeout(OPEN_WAIT) {
            Ok(true) => seconds,
            _ => 0.0,
        }
    }

    pub fn stop() {
        if let Some(tx) = sender() {
            STOPS.fetch_add(1, Ordering::SeqCst);
            let _ = tx.try_send(Command::Stop);
        }
    }

    fn open() -> Option<MixerDeviceSink> {
        let mut sink = DeviceSinkBuilder::open_default_sink().ok()?;
        sink.log_on_drop(false);
        Some(sink)
    }

    /// Owns the device and the clip playing; nothing else touches either.
    fn run(rx: Receiver<Command>) {
        let mut device: Option<MixerDeviceSink> = None;
        let mut playing: Option<(Player, u64)> = None;
        let mut idle_since = Instant::now();
        loop {
            match rx.recv_timeout(Duration::from_millis(250)) {
                Ok(Command::Play(clip, volume, stops, answer)) => {
                    if let Some((player, _)) = playing.take() {
                        player.stop();
                    }
                    if stops != STOPS.load(Ordering::SeqCst) {
                        let _ = answer.try_send(false);
                        continue;
                    }
                    if device.is_none() {
                        device = open();
                    }
                    let channels = ChannelCount::new(clip.channels);
                    let rate = SampleRate::new(clip.rate);
                    let started = match (&device, channels, rate) {
                        (Some(device), Some(channels), Some(rate)) => {
                            let player = Player::connect_new(device.mixer());
                            player.set_volume(volume);
                            player.append(SamplesBuffer::new(channels, rate, clip.samples));
                            playing = Some((player, stops));
                            true
                        }
                        _ => false,
                    };
                    let _ = answer.try_send(started);
                }
                Ok(Command::Stop) | Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if playing.as_ref().is_some_and(|(_, stops)| *stops != STOPS.load(Ordering::SeqCst)) {
                if let Some((player, _)) = playing.take() {
                    player.stop();
                }
            }
            if playing.as_ref().is_some_and(|(player, _)| !player.empty()) {
                idle_since = Instant::now();
            } else if device.is_some() && idle_since.elapsed() >= IDLE_CLOSE {
                playing = None;
                device = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(spec: hound::WavSpec, frames: usize) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(&mut out, spec).unwrap();
        for i in 0..frames * usize::from(spec.channels) {
            match spec.sample_format {
                hound::SampleFormat::Int => writer.write_sample(if i % 2 == 0 { i16::MAX } else { i16::MIN }).unwrap(),
                hound::SampleFormat::Float => writer.write_sample(0.5f32).unwrap(),
            }
        }
        writer.finalize().unwrap();
        out.into_inner()
    }

    #[test]
    fn a_clip_reports_its_length_like_avaudioplayer() {
        // What the speech runtime writes: 24 kHz mono 16-bit.
        let spec = hound::WavSpec { channels: 1, sample_rate: 24_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let clip = decode(std::io::Cursor::new(wav(spec, 12_000))).expect("decodes");
        assert_eq!(clip.seconds(), 0.5);
        assert!(clip.samples.iter().all(|s| (-1.0..=1.0).contains(s)), "samples stay in range");
        let stereo = hound::WavSpec { channels: 2, sample_rate: 48_000, bits_per_sample: 32, sample_format: hound::SampleFormat::Float };
        assert_eq!(decode(std::io::Cursor::new(wav(stereo, 48_000))).expect("decodes").seconds(), 1.0);
    }

    #[test]
    fn what_isnt_a_playable_wav_plays_nothing() {
        assert!(decode(std::io::Cursor::new(b"not a wav at all".to_vec())).is_none());
        let surround = hound::WavSpec { channels: 6, sample_rate: 48_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        assert!(decode(std::io::Cursor::new(wav(surround, 10))).is_none(), "only mono and stereo");
        assert_eq!(play(Path::new("/nonexistent/sentence-0.wav"), 1.0), 0.0, "a missing file has no length");
    }

    /// Plays a half-second tone out loud: `cargo test --lib -- --ignored plays_out_loud`.
    /// Needs an output device, so CI never runs it.
    #[test]
    #[ignore]
    fn plays_out_loud() {
        let spec = hound::WavSpec { channels: 1, sample_rate: 24_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("tone.wav");
        let mut writer = hound::WavWriter::create(&file, spec).unwrap();
        for i in 0..12_000 {
            writer.write_sample(((i as f32 * 440.0 * std::f32::consts::TAU / 24_000.0).sin() * 8_000.0) as i16).unwrap();
        }
        writer.finalize().unwrap();
        let seconds = play(&file, 0.5);
        std::fs::remove_file(&file).expect("the player has let go of the file");
        assert_eq!(seconds, 0.5, "the device opened and the tone started");
        std::thread::sleep(std::time::Duration::from_millis(700));
        stop();
    }

    #[test]
    fn volume_stays_between_silence_and_full() {
        assert_eq!(clamp_volume(0.4), 0.4);
        assert_eq!(clamp_volume(4.0), 1.0);
        assert_eq!(clamp_volume(-1.0), 0.0);
        assert_eq!(clamp_volume(f32::NAN), 0.0);
    }
}
