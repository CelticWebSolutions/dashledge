//! The JavaScript engine that runs package connectors (`package_connector.rs`).
//!
//! Each connector gets its own QuickJS runtime and context on its own thread. The
//! context has the language and nothing else: no fetch, XMLHttpRequest, WebSocket,
//! module loader, file, process or clock access beyond `Date`. Its only way out is
//! `__host(op, json)`, which the prelude takes and Rust checks.
//!
//! Every entry into the engine (a script, an event, and the promise jobs either one
//! queues) has a deadline. Past it, or once the connector is told to stop, QuickJS
//! raises an uncatchable error and returns. The runtime also has a memory limit and a
//! stack limit, so a script can't take the app down by allocating or recursing.
use rquickjs::{context::EvalOptions, convert::Coerced, CatchResultExt, CaughtError, Context, Ctx, FromJs, Function, Runtime, Value};
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

/// How a connector's engine is bounded.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Longest one entry (with the promise jobs it queues) may run.
    pub time: Duration,
    /// Most memory the runtime may hold, in bytes.
    pub memory: usize,
    /// Most native stack the engine may use, in bytes. Keep it well under the
    /// thread's own stack size (`THREAD_STACK`).
    pub stack: usize,
}

pub const LIMITS: Limits = Limits { time: Duration::from_secs(2), memory: 128 * 1024 * 1024, stack: 4 * 1024 * 1024 };

/// The stack size of a thread that runs an engine.
pub const THREAD_STACK: usize = 16 * 1024 * 1024;

/// The host call: the operation and its JSON arguments, answered with JSON text,
/// or `None` for JavaScript `null`.
pub type Host = Box<dyn Fn(&str, &str) -> Option<String> + 'static>;

/// Why an entry stopped early.
const TIMED_OUT: &str = "The connector ran for more than 2 seconds without waiting, and was stopped.";
const STOPPED: &str = "The connector was stopped.";
const OUT_OF_MEMORY: &str = "The connector used too much memory, and was stopped.";
/// How close to the limit a thrown `null` counts as running out of memory.
const OOM_MARGIN: i64 = 1024 * 1024;

pub struct Engine {
    // Dropped in this order: the context before its runtime.
    context: Context,
    runtime: Runtime,
    /// When the running entry must end, in nanoseconds since `epoch`; 0 when idle.
    deadline: Arc<AtomicU64>,
    epoch: Instant,
    stop: Arc<AtomicBool>,
    limits: Limits,
}

impl Engine {
    /// A fresh engine whose `__host` global calls `host`. Setting `stop` ends a
    /// running script at its next check.
    pub fn new(host: Host, limits: Limits, stop: Arc<AtomicBool>) -> Result<Engine, String> {
        let runtime = Runtime::new().map_err(|e| format!("Couldn’t start the connector engine: {e}"))?;
        runtime.set_memory_limit(limits.memory);
        runtime.set_max_stack_size(limits.stack);
        let deadline = Arc::new(AtomicU64::new(0));
        let epoch = Instant::now();
        {
            let (deadline, stop) = (deadline.clone(), stop.clone());
            runtime.set_interrupt_handler(Some(Box::new(move || {
                let at = deadline.load(Ordering::SeqCst);
                stop.load(Ordering::SeqCst) || (at != 0 && epoch.elapsed().as_nanos() as u64 >= at)
            })));
        }
        let context = Context::full(&runtime).map_err(|e| format!("Couldn’t start the connector engine: {e}"))?;
        context.with(|ctx| -> rquickjs::Result<()> {
            let call = Function::new(ctx.clone(), move |op: String, json: String| host(&op, &json))?;
            ctx.globals().set("__host", call)
        })
        .map_err(|e| format!("Couldn’t start the connector engine: {e}"))?;
        Ok(Engine { context, runtime, deadline, epoch, stop, limits })
    }

    /// Runs `source` as a classic script named `name`, then the promise jobs it queued.
    pub fn eval(&self, source: &str, name: &str) -> Result<(), String> {
        self.enter(|ctx| {
            let mut options = EvalOptions::default();
            // Connectors are classic, sloppy-mode scripts, as they were in JavaScriptCore.
            options.strict = false;
            options.filename = Some(name.to_string());
            ctx.eval_with_options::<(), _>(source, options).catch(ctx).map_err(|e| self.message(ctx, e))
        })
    }

    /// Hands an event to the prelude's `__dashledge_dispatch`, then runs the promise
    /// jobs it queued.
    pub fn dispatch(&self, event: &str) -> Result<(), String> {
        self.enter(|ctx| {
            let run = || -> rquickjs::Result<()> {
                let dispatch: Function = ctx.globals().get("__dashledge_dispatch")?;
                let event: Value = ctx.json_parse(event)?;
                dispatch.call::<_, ()>((event,))
            };
            run().catch(ctx).map_err(|e| self.message(ctx, e))
        })
    }

    /// Memory the runtime holds now, in bytes.
    #[allow(dead_code)]
    pub fn memory_used(&self) -> u64 {
        self.runtime.memory_usage().memory_used_size as u64
    }

    fn enter(&self, work: impl FnOnce(&Ctx) -> Result<(), String>) -> Result<(), String> {
        if self.stop.load(Ordering::SeqCst) {
            return Err(STOPPED.into());
        }
        let at = self.epoch.elapsed() + self.limits.time;
        self.deadline.store((at.as_nanos() as u64).max(1), Ordering::SeqCst);
        let result = self.context.with(|ctx| {
            let first = work(&ctx);
            // Promise jobs run under the same deadline. A job that throws past it is
            // reported, and the rest still run (or are cut short) so none is left half done.
            let mut jobs = Ok(());
            while let Err(error) = ctx.drain_jobs() {
                if jobs.is_ok() {
                    jobs = Err(match error.into_value(&ctx) {
                        Ok(value) => self.message(&ctx, CaughtError::Value(value)),
                        Err(_) => "A connector job failed.".to_string(),
                    });
                }
            }
            first.and(jobs)
        });
        self.deadline.store(0, Ordering::SeqCst);
        result.map_err(|error| {
            // At the limit QuickJS can't build its "out of memory" error either, and
            // throws nothing (`null`). That happens when the allocator counts slack the
            // way glibc does, so it is checked here, outside the runtime's lock.
            if (error == "null" || error == "undefined") && self.near_memory_limit() {
                OUT_OF_MEMORY.into()
            } else {
                error
            }
        })
    }

    /// Whether the runtime is within `OOM_MARGIN` of its memory limit, by the count
    /// the limit is checked against.
    fn near_memory_limit(&self) -> bool {
        let usage = self.runtime.memory_usage();
        usage.malloc_limit > 0 && usage.malloc_size + OOM_MARGIN >= usage.malloc_limit
    }

    /// The text for an error a script raised: its `String()` form, as JavaScriptCore
    /// gave it, or a plain sentence when the engine stopped it.
    fn message<'js>(&self, ctx: &Ctx<'js>, error: CaughtError<'js>) -> String {
        let text = match error {
            CaughtError::Exception(exception) => Coerced::<String>::from_js(ctx, exception.into_value()).map(|c| c.0).ok(),
            CaughtError::Value(value) => Coerced::<String>::from_js(ctx, value).map(|c| c.0).ok(),
            CaughtError::Error(rquickjs::Error::Allocation) => Some(OUT_OF_MEMORY.into()),
            CaughtError::Error(error) => Some(error.to_string()),
        }
        .unwrap_or_else(|| "Connector error".into());
        if text == "InternalError: interrupted" {
            return if self.stop.load(Ordering::SeqCst) { STOPPED.into() } else { TIMED_OUT.into() };
        }
        if text == "InternalError: out of memory" || text.starts_with("out of memory") {
            return OUT_OF_MEMORY.into();
        }
        text
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn engine_with(limits: Limits) -> (Engine, Arc<Mutex<Vec<(String, String)>>>, Arc<AtomicBool>) {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let seen = calls.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let host: Host = Box::new(move |op, json| {
            seen.lock().unwrap().push((op.to_string(), json.to_string()));
            match op {
                "echo" => Some(json.to_string()),
                _ => None,
            }
        });
        (Engine::new(host, limits, stop.clone()).unwrap(), calls, stop)
    }

    fn engine() -> (Engine, Arc<Mutex<Vec<(String, String)>>>, Arc<AtomicBool>) {
        engine_with(Limits { time: Duration::from_millis(300), ..LIMITS })
    }

    #[test]
    fn the_host_call_is_the_only_way_out() {
        let (engine, calls, _) = engine();
        engine.eval(r#"globalThis.got = __host("echo", "{\"a\":1}"); __host("other", "[]");"#, "test.js").unwrap();
        engine.eval(r#"if (got !== '{"a":1}') throw new Error("echo was " + got)"#, "check.js").unwrap();
        assert_eq!(calls.lock().unwrap().len(), 2);
        for name in ["fetch", "XMLHttpRequest", "WebSocket", "require", "process", "std", "os", "setTimeout", "import"] {
            engine.eval(&format!("if (typeof globalThis[{name:?}] !== 'undefined') throw new Error({name:?} + ' exists')"), "check.js").unwrap();
        }
        // There is no module loader: a dynamic import is refused, and nothing loads.
        engine.eval("import('./connector.js').then(() => { globalThis.loaded = true; }, e => { globalThis.refused = String(e); })", "module.js").unwrap();
        engine.eval("if (globalThis.loaded || !globalThis.refused) throw new Error('import ' + (globalThis.loaded ? 'loaded' : 'pending'))", "check.js").unwrap();
    }

    #[test]
    fn scripts_are_sloppy_mode_and_errors_read_as_javascriptcore_gave_them() {
        let (engine, _, _) = engine();
        engine.eval("undeclared = 1; with ({}) {}", "sloppy.js").unwrap();
        assert_eq!(engine.eval("null.x", "a.js").unwrap_err(), "TypeError: cannot read property 'x' of null");
        assert_eq!(engine.eval("throw new Error('boom')", "a.js").unwrap_err(), "Error: boom");
        assert_eq!(engine.eval("throw 'plain'", "a.js").unwrap_err(), "plain");
        assert!(engine.eval("this is not javascript", "a.js").unwrap_err().starts_with("SyntaxError"));
    }

    #[test]
    fn an_endless_loop_is_stopped_and_the_connector_carries_on() {
        let (engine, _, _) = engine();
        let started = Instant::now();
        assert_eq!(engine.eval("for (;;) {}", "loop.js").unwrap_err(), TIMED_OUT);
        assert!(started.elapsed() < Duration::from_secs(2), "took {:?}", started.elapsed());
        // A catch can't swallow the stop.
        assert_eq!(engine.eval("try { for (;;) {} } catch (e) {} globalThis.after = 1", "loop.js").unwrap_err(), TIMED_OUT);
        engine.eval("globalThis.after = 2", "after.js").unwrap();
        engine.eval("if (after !== 2) throw new Error('lost')", "check.js").unwrap();
    }

    #[test]
    fn an_endless_chain_of_promise_jobs_is_stopped_too() {
        let (engine, _, _) = engine();
        let started = Instant::now();
        let error = engine.eval("const spin = () => Promise.resolve().then(spin); spin();", "jobs.js").unwrap_err();
        assert_eq!(error, TIMED_OUT);
        assert!(started.elapsed() < Duration::from_secs(2));
        engine.eval("globalThis.ok = true", "after.js").unwrap();
    }

    #[test]
    fn promise_jobs_run_before_an_entry_returns() {
        let (engine, _, _) = engine();
        engine.eval("globalThis.log = []; (async () => { await null; log.push('job'); })(); log.push('sync');", "a.js").unwrap();
        engine.eval("if (log.join() !== 'sync,job') throw new Error(log.join())", "check.js").unwrap();
    }

    #[test]
    fn dispatch_hands_the_event_over_as_parsed_json() {
        let (engine, _, _) = engine();
        engine.eval("globalThis.__dashledge_dispatch = e => { globalThis.last = e; }", "prelude.js").unwrap();
        engine.dispatch(r#"{"type":"timer","id":7,"text":"</script> "}"#).unwrap();
        engine.eval("if (last.type !== 'timer' || last.id !== 7 || last.text !== '</script>\\u2028') throw new Error(JSON.stringify(last))", "check.js").unwrap();
        assert!(engine.dispatch("not json").is_err());
    }

    #[test]
    fn a_memory_bomb_is_refused_and_the_app_lives() {
        let (engine, _, _) = engine_with(Limits { memory: 16 * 1024 * 1024, ..LIMITS });
        let error = engine.eval("const a = []; for (;;) a.push('x'.repeat(1024) + a.length);", "bomb.js").unwrap_err();
        assert_eq!(error, OUT_OF_MEMORY);
        assert!(engine.memory_used() <= 16 * 1024 * 1024);
        let error = engine.eval("'x'.repeat(64 * 1024 * 1024)", "bomb.js").unwrap_err();
        assert!(error == OUT_OF_MEMORY || error.contains("RangeError"), "{error}");
    }

    #[test]
    fn a_thrown_null_far_from_the_memory_limit_stays_null() {
        let (engine, _, _) = engine();
        assert_eq!(engine.eval("throw null", "a.js").unwrap_err(), "null");
        assert_eq!(engine.eval("throw undefined", "a.js").unwrap_err(), "undefined");
    }

    #[test]
    fn deep_recursion_is_a_range_error_not_a_crash() {
        // Run on a thread sized like a connector's, as `run_connector` does.
        let error = std::thread::Builder::new()
            .stack_size(THREAD_STACK)
            .spawn(|| {
                let (deep, _, _) = engine();
                deep.eval("const f = n => f(n + 1) + 1; f(0)", "deep.js").unwrap_err()
            })
            .unwrap()
            .join()
            .unwrap();
        assert!(error.contains("RangeError") || error.contains("stack"), "{error}");
    }

    #[test]
    fn stopping_ends_a_running_script_at_once() {
        let (engine, _, stop) = engine_with(Limits { time: Duration::from_secs(60), ..LIMITS });
        let flag = stop.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            flag.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        assert_eq!(engine.eval("for (;;) {}", "loop.js").unwrap_err(), STOPPED);
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(engine.eval("1", "later.js").unwrap_err(), STOPPED);
    }

    #[test]
    fn the_host_call_can_be_taken_away() {
        let (engine, _, _) = engine();
        engine.eval("const host = globalThis.__host; delete globalThis.__host; globalThis.keep = () => host('echo', '1');", "prelude.js").unwrap();
        engine.eval("if (typeof __host !== 'undefined') throw new Error('still there'); if (keep() !== '1') throw new Error('lost')", "check.js").unwrap();
    }
}
