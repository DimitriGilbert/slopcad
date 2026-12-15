/* tslint:disable */
/* eslint-disable */

/**
 * Executes one JSON command against the solid arena and answers with one
 * JSON response — the wrapper's single FFI seam. Malformed requests answer
 * `{"ok": false, "error": {"code": "kernel/invalid-request", ...}}`. The
 * `catch_unwind` boundary below catches an unexpected internal panic on the
 * native target (where the tests run) and answers it as `kernel/numerical`;
 * on `wasm32-unknown-unknown` the crate builds with `panic = "abort"`
 * (unwind is unavailable on stable for that target), so an internal panic
 * there lowers to an unreachable trap the host catches as a
 * `WebAssembly.RuntimeError` — the instance is NOT torn down, and because
 * `dispatch` runs inside the arena's `with_borrow_mut`, the trap leaves the
 * `RefCell` borrow flag set: every subsequent `execute` on the same runtime
 * fails identically until the runtime is discarded (the boundary is
 * retained as the native-target safety net, not a wasm recovery). The
 * primary defense everywhere is springrep's own `Result` discipline: every
 * fallible step returns an error, so no malformed or meaningless input
 * ever panics.
 */
export function execute(command: string): string;

/**
 * Reports the resolved SpringRep crate version and this wrapper's version
 * as JSON: `{"springrep": "...", "wrapper": "0.1.0"}`.
 */
export function version(): string;
