/**
 * Ambient module type for the bundler-pinned SpringRep WASM asset (the
 * Manifold `?url` spike pattern): Vite's `?url` suffix import resolves the
 * committed artifact at build time and yields its hashed URL, which the
 * browser worker entry hands to `springrepRuntimeFromWebUrl` — the glue's
 * own `new URL(..., import.meta.url)` resolution breaks under bundling.
 * `vite/client` declares the same shape where it is available; this
 * package has no DOM/vite client types, so the specific module is declared
 * here (the wildcard matches the relative specifier's raw text).
 */

declare module "*springrep_wasm_bg.wasm?url" {
  /** The bundler-emitted URL of `springrep_wasm_bg.wasm`. */
  const url: string;
  export default url;
}
