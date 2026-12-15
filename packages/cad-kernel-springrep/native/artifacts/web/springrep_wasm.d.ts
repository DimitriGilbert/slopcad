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

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly execute: (a: number, b: number) => [number, number];
    readonly version: () => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
