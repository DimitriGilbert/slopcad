/**
 * The geometry backend the fixture sessions boot: the real kernel adapters
 * inside module workers (see `../worker-fixture/*-worker-entry`). The
 * worker protocol carries operations, not capability declarations, so the
 * host pins each booted entry's DECLARED capabilities here — the adapter's
 * own capability constant is the single source of truth, and a session
 * that boots a different worker entry must re-pin this fact from that
 * backend's declaration.
 *
 * The bounds inspection (Phase 27.1) displays the tightness fact: bounds
 * of boolean results are the tight axis-aligned boxes only where the
 * kernel declares `tightBooleanBounds`; a kernel without the declaration
 * may report conservative containers, and the readout must say so.
 *
 * The default backend (Phase 3 of the SpringRep integration plan) is the
 * SpringRep exact B-rep kernel — the credible workbench default whose
 * B-rep surface executes the sweep/loft/blend/edit families exactly. The
 * Manifold option exists for the byte-determinism case: a baseline that
 * needs it must pin `"manifold"` explicitly, and none currently do. The
 * OCCT option is for compositions that need the surface-op family or the
 * BREP/IGES exchange SpringRep honestly declines.
 */

import {
  MANIFOLD_BACKEND_ID,
  MANIFOLD_KERNEL_CAPABILITIES,
} from "@slopcad/cad-kernel-manifold";
import {
  OCCT_BACKEND_ID,
  OCCT_KERNEL_CAPABILITIES,
} from "@slopcad/cad-kernel-occt";
import {
  SPRINGREP_KERNEL_ID,
  SPRINGREP_KERNEL_CAPABILITIES,
} from "@slopcad/cad-kernel-springrep";

/**
 * The Manifold backend's declaration, pinned from its own capability
 * constant — the declaration a session boots when it pins `"manifold"`
 * explicitly (no current consumer does).
 */
export const WORKBENCH_SESSION_BACKEND = {
  /** The backend id the booted worker entry hosts. */
  id: MANIFOLD_BACKEND_ID,
  /** Whether boolean-result bounds are declared tight. */
  tightBooleanBounds: MANIFOLD_KERNEL_CAPABILITIES.tightBooleanBounds,
} as const;

/**
 * The OpenCascade backend's declaration, pinned from its own capability
 * constant — the declaration the sweep-capable complete-workbench route
 * (Phase 38) reports, whose booted worker entry hosts the OCCT kernel.
 */
export const OCCT_SESSION_BACKEND = {
  id: OCCT_BACKEND_ID,
  tightBooleanBounds: OCCT_KERNEL_CAPABILITIES.tightBooleanBounds,
} as const;

/**
 * The SpringRep backend's declaration — the session boot's default —
 * pinned from the adapter's own capability constant. Its
 * `tightBooleanBounds` is true (the exact B-rep's tight boxes), and the
 * rest of the declaration the workbench reads lives in the adapter's
 * constant itself (`surfaceOps`/`intersectionCurve` false — the honest
 * declines that surface verbatim in the workbench).
 */
export const SPRINGREP_SESSION_BACKEND = {
  id: SPRINGREP_KERNEL_ID,
  tightBooleanBounds: SPRINGREP_KERNEL_CAPABILITIES.tightBooleanBounds,
} as const;

/** The worker backends a fixture session can boot. */
export type FixtureSessionBackendId = "springrep" | "manifold" | "occt";

/** The backend declaration for the booted backend id (default: springrep). */
export function sessionBackendOf(
  backend: FixtureSessionBackendId = "springrep",
):
  | typeof SPRINGREP_SESSION_BACKEND
  | typeof WORKBENCH_SESSION_BACKEND
  | typeof OCCT_SESSION_BACKEND {
  if (backend === "manifold") return WORKBENCH_SESSION_BACKEND;
  if (backend === "occt") return OCCT_SESSION_BACKEND;
  return SPRINGREP_SESSION_BACKEND;
}
