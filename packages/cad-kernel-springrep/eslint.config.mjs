import rootConfig from "../../eslint.config.mjs";

/**
 * Package-local eslint entry: the wrapper crate's generated glue and build
 * intermediates under `native/` (wasm-bindgen artifacts, the Rust sources,
 * the reproduction smoke) are not TypeScript sources and are not part of
 * this package's tsconfig program, so they are globally ignored; the root
 * rule set applies to everything else unchanged.
 */
export default [{ ignores: ["native/**"] }, ...rootConfig];
