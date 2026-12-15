//! `springrep-wasm` — the wasm-bindgen wrapper crate around the SpringRep
//! exact B-rep kernel for slopcad's kernel-backend family. The TypeScript
//! adapter calls ONE entry, [`execute`], with a JSON command and reads one
//! JSON response back; [`version`] reports the pinned kernel and wrapper
//! versions. Everything inside is ordinary safe Rust: a thread-local solid
//! arena, serde-typed commands, and SpringRep errors mapped onto structured
//! `kernel/*` codes (see README for the protocol and the code table).

mod arena;
mod commands;
mod error;
mod profile;
mod protocol;

use std::any::Any;
use std::panic::{AssertUnwindSafe, catch_unwind};

use wasm_bindgen::prelude::wasm_bindgen;

use crate::commands::dispatch;
use crate::error::codes;
use crate::protocol::{error_response, ok_response};

/// Executes one JSON command against the solid arena and answers with one
/// JSON response — the wrapper's single FFI seam. Malformed requests answer
/// `{"ok": false, "error": {"code": "kernel/invalid-request", ...}}`. The
/// `catch_unwind` boundary below catches an unexpected internal panic on the
/// native target (where the tests run) and answers it as `kernel/numerical`;
/// on `wasm32-unknown-unknown` the crate builds with `panic = "abort"`
/// (unwind is unavailable on stable for that target), so an internal panic
/// there lowers to an unreachable trap the host catches as a
/// `WebAssembly.RuntimeError` — the instance is NOT torn down, and because
/// `dispatch` runs inside the arena's `with_borrow_mut`, the trap leaves the
/// `RefCell` borrow flag set: every subsequent `execute` on the same runtime
/// fails identically until the runtime is discarded (the boundary is
/// retained as the native-target safety net, not a wasm recovery). The
/// primary defense everywhere is springrep's own `Result` discipline: every
/// fallible step returns an error, so no malformed or meaningless input
/// ever panics.
#[wasm_bindgen]
pub fn execute(command: &str) -> String {
    let dispatched = catch_unwind(AssertUnwindSafe(|| dispatch(command)));
    match dispatched {
        Ok(Ok(result)) => ok_response(result),
        Ok(Err(error)) => error_response(error.code, error.message),
        Err(payload) => error_response(
            codes::NUMERICAL,
            format!("internal kernel failure: {}", panic_message(&payload)),
        ),
    }
}

/// Reports the resolved SpringRep crate version and this wrapper's version
/// as JSON: `{"springrep": "...", "wrapper": "0.1.0"}`.
#[wasm_bindgen]
pub fn version() -> String {
    serde_json::json!({
        "springrep": springrep::VERSION,
        "wrapper": env!("CARGO_PKG_VERSION"),
    })
    .to_string()
}

/// Reads a panic payload's message without assuming its type.
fn panic_message(payload: &Box<dyn Any + Send>) -> String {
    if let Some(message) = payload.downcast_ref::<&'static str>() {
        (*message).to_string()
    } else if let Some(message) = payload.downcast_ref::<String>() {
        message.clone()
    } else {
        "opaque panic payload".to_string()
    }
}
