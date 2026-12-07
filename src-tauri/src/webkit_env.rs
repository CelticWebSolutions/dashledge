//! WebKitGTK settings Dashledge picks before WebKit starts (Linux).
//!
//! WebKitGTK paints with Skia on the GPU from worker threads ("SkiaGPUWorker"). On
//! quit, a web process runs the graphics driver's exit handlers on its main thread
//! while a worker is still freeing textures, so it crashes: a SIGSEGV in Mesa's
//! `virgl_hw_res_destroy`, or a SIGABRT in `options_tbl_fini`. With WebKitGTK 2.52 it
//! crashed on 7 of 10 quits, and on none with the workers turned off (WebKit bugs
//! 298025 and 303336 are the same class). With no workers WebKit still paints on the
//! GPU, from the web process's main thread.
//!
//! A value the user set wins. Web processes inherit these from the app process.

/// Each variable and the value Dashledge uses when the user hasn't set one.
const DEFAULTS: &[(&str, &str)] = &[("WEBKIT_SKIA_GPU_PAINTING_THREADS", "0")];

/// The defaults to set: those whose variable the user hasn't set.
fn missing(is_set: impl Fn(&str) -> bool) -> Vec<(&'static str, &'static str)> {
    DEFAULTS.iter().copied().filter(|(name, _)| !is_set(name)).collect()
}

/// Sets the defaults in this process. Call it first in `run`, before any thread starts:
/// changing the environment isn't safe while another thread may read it.
pub fn apply() {
    if !cfg!(target_os = "linux") {
        return;
    }
    for (name, value) in missing(|name| std::env::var_os(name).is_some()) {
        std::env::set_var(name, value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turns_off_gpu_painting_threads_by_default() {
        assert_eq!(missing(|_| false), vec![("WEBKIT_SKIA_GPU_PAINTING_THREADS", "0")]);
    }

    #[test]
    fn keeps_a_value_the_user_set() {
        assert!(missing(|name| name == "WEBKIT_SKIA_GPU_PAINTING_THREADS").is_empty());
    }
}
