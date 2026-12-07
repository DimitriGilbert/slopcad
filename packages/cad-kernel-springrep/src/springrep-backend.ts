import type { KernelBackendId } from "@slopcad/cad-kernel";

/**
 * Backend identifier of the SpringRep kernel adapter — the TypeScript side
 * of the `springrep-wasm` wrapper crate (`packages/cad-kernel-springrep/
 * native/`, wasm-bindgen 0.2.130) around the SpringRep exact B-rep kernel
 * (`springrep` crate 2.2.1, dep range `2.2`). Typed as a
 * {@link KernelBackendId} so the compiler guarantees this adapter stays
 * registered in the kernel abstraction's backend list.
 */
export const SPRINGREP_KERNEL_ID: KernelBackendId = "springrep";
