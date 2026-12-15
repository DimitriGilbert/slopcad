/**
 * The SpringRep geometry-kernel adapter: a `GeometryKernel` implementation
 * on top of the `springrep-wasm` JSON seam (the wasm-bindgen wrapper crate
 * around the SpringRep exact B-rep kernel, see `native/README.md`).
 *
 * ## Isolation
 *
 * Every engine detail stays inside this package. The public surface hands
 * out and accepts only kernel-neutral {@link KernelSolid} handles: the
 * wrapper's `u32` solid ids live in a per-instance store behind
 * {@link createSolidTag} (payload `{ id, sheet }` — `sheet` marks the
 * contract's open-shell body kind, tracked adapter-side because the
 * wrapper stores sheets in the same handle space without a wire-level
 * marker), so no id, JSON shape, or glue reference ever crosses the
 * package boundary. The initialized engine arrives as an opaque
 * {@link SpringrepRuntime}, never as a raw glue module. Kernel methods
 * never throw — every failure is a structured `KernelError` through the
 * two no-throw layers below.
 *
 * ## Layers
 *
 * - The adapter validates each op's contract input itself and fails with
 *   the contract's SPECIFIC codes before any wire traffic (primitive and
 *   transform lengths → `kernel/invalid-length`, rotations →
 *   `kernel/invalid-rotation`, boolean arity → `kernel/invalid-operands`,
 *   a foreign or disposed handle → `kernel/solid-not-owned`).
 * - {@link runSpringrepCommand} round-trips the typed command and never
 *   throws; wire errors flow into `refineWireError`, the refinement table
 *   below.
 *
 * ## Error refinement (wire code + context → contract code)
 *
 * | Wire code | Context | Contract code |
 * | --- | --- | --- |
 * | `kernel/invalid-input` | message names an unknown solid id | `kernel/solid-not-owned` |
 * | `kernel/invalid-input` | anything else (the adapter's validators are the first line; the wrapper's battery is the net) | the op's input-class code |
 * | `kernel/invalid-input` | message-keyed sweep-family batteries (each op carries its refinement rules — see {@link WireMessageRule}): a path battery failure ("the path …", "a path …") → `kernel/invalid-path`; a path chord crossing ("the path crosses itself") → `kernel/path-self-intersecting`; a profile crossing a bend's centre axis (SpringRep's per-leg revolve rule, "revolve axis crosses the profile" under `sweep.path`) → `kernel/sweep-self-intersecting`; the same message under `sweep.revolve` → `kernel/profile-axis-crossing`; a revolve angle outside `(0, 2π]` → `kernel/invalid-sweep-angle`; a helix spine battery failure → `kernel/invalid-helix`; overlapping screw coils ("a screw sweep's coils meet") → `kernel/helix-turn-overlap`; a screw profile reaching the axis ("a screw sweep's profile reaches its axis") → `kernel/profile-axis-crossing`; a loft station-order failure → `kernel/loft-unordered-stations`; a loft vertex-correspondence failure → `kernel/loft-incompatible-profiles`; a loft member-loop failure ("section N: …") → `kernel/invalid-profile`; a sweepWire spine kink ("tangent-continuity violation") → `kernel/invalid-path`; a sweepWire spine chord crossing → `kernel/path-self-intersecting` |
 * | `kernel/invalid-input` | a well-formed ordinal that names nothing in the target's topology snapshot (the blend/edit stale-reference signature — the message always carries the ordinal) → the op's own stale-reference code: `kernel/fillet-edge-unknown` / `kernel/chamfer-edge-unknown` on the blends, `kernel/shell-face-unknown` on the shell, `kernel/faceop-face-unknown` on the local-face family |
 * | other wire codes under a blend/edit command | the op's family failure code — `kernel/fillet-failed`, `kernel/chamfer-failed`, `kernel/shell-failed`, `kernel/thicken-failed` (SpringRep's own blend refusals "a blend that takes a whole face" and the not-yet-built blend variants, the shell's "faces moved through each other", the wrapper's thicken post-condition all land here, message verbatim): the engine's algorithm failed after validation passed, the family's structured code |
 * | `kernel/faceop-failed` | a face op's result refusal (the local-face family — a zero or face-perpendicular move, a replace plane at the face's own station or not bounding the face, a no-op or collapse) | `kernel/faceop-failed` |
 * | `kernel/bounds-empty` | `bounds` of the empty solid | `kernel/bounds-empty` |
 * | `kernel/section-empty` | section plane misses/grazes (the `section` op) | `kernel/section-empty` |
 * | `kernel/unsupported` | the wrapper's honesty declines (a non-zero extrude draft, a tapered helix spine, a curved sweepWire spine, an oblique or curved-face `edit.moveFace` displacement and the same declines behind the `edit.replaceFace` station move, the `edit.deleteFace` universal decline — and the wrapper's own sheet request refusal, which this adapter never triggers: its sheet variants compose `sheet.fromFaces` instead) | `kernel/unsupported-operation` |
 * | `kernel/invalid-request` | unreachable for typed commands — adapter/wrapper version skew | `kernel/unsupported-operation` |
 * | `kernel/numerical` | an engine numeric failure | `kernel/unsupported-operation` (a blend/edit command's numeric failure recodes to the family's `kernel/*-failed`) |
 * | `kernel/invalid-result` | the result would not be a valid closed solid | `kernel/unsupported-operation` (`solid.thicken` recodes it to `kernel/thicken-failed` — its post-condition) |
 * | `kernel/canceled` | unreachable (no cancelation context is wired) | `kernel/unsupported-operation` |
 * | `kernel/arena-exhausted` | the `u32` handle space is exhausted | `kernel/unsupported-operation` |
 * | `kernel/step-empty` | a STEP read with no valid solid | `kernel/unsupported-operation` through the generic mapping; `importStep` refines it to the structured `step-import/no-solids` with every rejection reason verbatim (see `./springrep-step`) |
 *
 * In every bucket the wrapper's message carries SpringRep's detail
 * verbatim — the contract's honesty discipline: refusals surface
 * verbatim in the workbench. The blend/edit families' per-command
 * failure recodes live in {@link refineWireError}'s `failureCode`
 * parameter; the message-keyed stale-reference rules are the
 * `FILLET_WIRE_RULES` / `CHAMFER_WIRE_RULES` / `SHELL_WIRE_RULES` /
 * `FACE_OP_WIRE_RULES` tables.
 *
 * ## Capability lockstep (Phase 2a)
 *
 * {@link SPRINGREP_KERNEL_CAPABILITIES} declares ONLY what this adapter
 * implements now: booleans, the transform family, mirror, the exact
 * volumes, tight boolean bounds, and surface area. The wrapper carries
 * the whole op inventory, but every later sub-phase's ops stay behind
 * their flag: each not-yet-implemented method answers the structured
 * `kernel/unsupported-operation` — the exact code its `false` flag
 * promises — so the kernel is honest at every intermediate commit; the
 * sub-phases implement the method and flip the flag together.
 */

import {
  fail,
  ok,
  valueIn,
  type AngleValue,
  type BodyId,
  type DrawingViewGeometry,
  type LengthValue,
  type ParseResult,
  type TopologySnapshot,
} from "@slopcad/cad-core";
import {
  type BoxInput,
  type CanonicalHelixSpine,
  type ChamferInput,
  type ConeInput,
  type CylinderInput,
  type DeleteFaceInput,
  type DeleteFaceKeepInput,
  type DeleteFaceKeepResult,
  type DrawingViewInput,
  type FilletInput,
  type GeometryKernel,
  type HelixSweepInput,
  type IntersectionCurveInput,
  type KernelBounds,
  type KernelCapabilities,
  type KernelError,
  type KernelErrorCode,
  type KernelResult,
  KERNEL_ERROR_CODES,
  type KernelSolid,
  type KernelWire,
  type MirrorInput,
  type MoveFaceInput,
  type ProfileExtrudeInput,
  type ProfileLoftInput,
  type ProfilePlacementInput,
  type ProfileRevolveInput,
  type ProfileSegmentInput,
  type ProfileSweepInput,
  type ProfileSweepWireInput,
  PROFILE_MAX_SEGMENT_ANGLE_RAD,
  type ReplaceFaceInput,
  type SectionInput,
  type SectionResult,
  type SheetExtendInput,
  type SheetFillPatchInput,
  type SheetKnitInput,
  type SheetOffsetInput,
  type SheetReplaceFaceInput,
  type SheetSurfaceInput,
  type SheetThickenInput,
  type SheetTrimInput,
  type SheetUnstitchInput,
  type SheetUntrimInput,
  type ShellInput,
  type SphereInput,
  type SweepPathSegmentInput,
  type Tessellation,
  type ThickenInput,
  type TransformInput,
  type WireCurveInput,
  createSolidTag,
  evaluateWire,
  helixSweepProblem,
} from "@slopcad/cad-kernel";

import { SPRINGREP_KERNEL_ID } from "./springrep-backend";
import {
  type SpringrepCommand,
  type SpringrepPathSegmentArgs,
  type SpringrepPlacementArgs,
  type SpringrepResultOf,
  type SpringrepRotationArgs,
  type SpringrepSegmentArgs,
  type SpringrepSolidProduced,
  type SpringrepWireError,
  runSpringrepCommand,
} from "./springrep-commands";
import {
  type SpringrepRuntime,
  createSpringrepNodeRuntime,
} from "./springrep-runtime";
import {
  STEP_EXPORT_ERROR_CODES,
  STEP_IMPORT_ERROR_CODES,
  SPRINGREP_STEP_PART_NAME,
  type ImportedStepModel,
  type ImportedStepSolid,
  type StepExportError,
  type StepExportOptions,
  type StepImportError,
  classifyStepBytes,
  parseStepExportOptions,
  stepImportErrorFromWire,
} from "./springrep-step";
import { springrepSnapshot } from "./springrep-topology";

/**
 * Capabilities of the SpringRep kernel, honestly declared AT THIS PHASE:
 *
 * - Booleans are exact B-rep booleans (`booleans`): SpringRep's union/
 *   difference/intersection run on exact boundaries, and disjoint
 *   intersections yield the contract's empty solid (a real handle:
 *   volume 0, empty soup, `bounds` failing `kernel/bounds-empty`).
 * - The whole transform family is exposed (`transformTranslation`,
 *   `transformRotation`, `transformScale`): the wrapper's
 *   `solid.transform` carries the contract's `p ↦ s·R·p + t` order —
 *   the world-origin axis-angle rotation first (the wrapper normalizes
 *   the axis), the uniform scale composed about the world origin with
 *   it, the translation last.
 * - Volumes are exact Green's-theorem integration over the B-rep
 *   (`exactPrimitiveVolumes`, `exactBooleanVolumes`) — no estimation
 *   band, unlike the mesh kernels.
 * - Bounds are the tight boxes of the exact result body
 *   (`tightBooleanBounds`); the empty solid refuses with
 *   `kernel/bounds-empty`.
 * - Mirror is exact (`mirror`): the wrapper's similarity transform
 *   reflects and re-winds the faces itself; every finite plane offset
 *   is legal.
 * - Surface area is exact (`surfaceArea`): SpringRep's own boundary
 *   integration, the same semantics class as its volumes.
 * - The sweep family is exact (`sweep`): `sweep.extrude` prisms the
 *   analytic profile, `sweep.revolve` screws it about an in-plane axis
 *   (Pappus-exact volumes), and `sweep.path` carries it along the
 *   contract's planar-XZ chain (line legs by Cavalieri, arc legs by
 *   Pappus). A NON-ZERO extrude draft still declines
 *   (`extrudeTaper: false`): SpringRep has no extrude draft, and a
 *   composition does not exist yet — the honest refusal, never the
 *   wrong plain prism.
 * - Loft is exact (`loft`): `loft.solid` is SpringRep's ruled morph
 *   over the ordered sections — prisms and the conic frustum family
 *   volume-exact. (SpringRep re-origins phase-shifted loops before
 *   morphing, so an authored phase twist builds the de-phased solid —
 *   the correspondence-ambiguous fixture class every engine judges per
 *   kernel; the correspondence-unambiguous fixtures are exact.)
 * - Helix is exact (`helix`): `sweep.helix` screws the start-meridian
 *   profile about the local axis — the closed-form screw volume
 *   `V = 2π·turns·A·(R̄ + ū)` exactly, drift-free by construction. A
 *   tapered spine declines (SpringRep's screw motion carries no radius
 *   growth), as does an overlapping-turn profile
 *   (`kernel/helix-turn-overlap`).
 * - Wire sweeps are collinear-exact (`sweepWire`): `wire.create` stores
 *   the shared station polyline and `sweep.sweepWire` prisms it — the
 *   Cavalieri `V = A·L` exactly. Curved spines decline (an interpolated
 *   spline would be a DIFFERENT spine, not the contract's parallel
 *   transport), kinked spines refuse `kernel/invalid-path`, and a
 *   self-crossing spine refuses `kernel/path-self-intersecting`.
 * - Sheets are exact (`sheets`): the sheet variants of extrude/revolve/
 *   sweep/loft compose `sheet.fromFaces` over the swept solid's named
 *   side faces (the caps are named `start`/`end`, every wall its
 *   segment's `seg<i>`), and `createSheet` composes the five analytic
 *   patches from the wrapper's primitives at their FULL parametric
 *   extents (plane: a box's `start` face; cylinder/cone: the `side`
 *   face; sphere: the `skin`; torus: the `tube`) — a partial sweep or
 *   bounded patch would be a DIFFERENT surface region, so those decline
 *   `kernel/unsupported-operation` rather than approximate. Sheet
 *   bodies are tracked in the handle payload: `volume` and every
 *   solid-consuming op decline a sheet operand; `area`/`bounds`,
 *   tessellation, transform, mirror, and dispose answer normally.
 * - Blends are exact (`fillet`, `chamfer`): `blend.fillet` /
 *   `blend.chamfer` run SpringRep's rolling blends over topology-snapshot
 *   edge ordinals — removed volumes are the analytic corner prisms
 *   (`r²(1−π/4)·L`, `d²/2·L`) exactly. A blend that would take a whole
 *   face refuses `kernel/fillet-failed` / `kernel/chamfer-failed`
 *   (SpringRep builds ON past a radius that still fits both adjacent
 *   faces, so "oversized" here is stricter than the OCCT probe's).
 * - The edit family is exact (`shell`, `thicken`): `edit.shell` is
 *   SpringRep's inward offset with the listed faces as openings, and
 *   `solid.thicken` the same offset with NO openings — the closed hollow
 *   `V − V_inset` — with the wrapper carrying the contract's
 *   post-conditions (a degenerate hollow refuses `kernel/shell-failed` /
 *   `kernel/thicken-failed`).
 * - Local face ops are exact where SpringRep carries them
 *   (`localFaceOps`): `edit.moveFace` is the swept-prism move along the
 *   face's outward normal (planar faces; the contract's oblique sheared
 *   prism and curved-face moves decline `kernel/unsupported-operation`
 *   verbatim), `edit.replaceFace` the parallel station move plus the
 *   shrink-only oblique half-space cut, and `edit.deleteFace` surfaces
 *   the wrapper's universal decline verbatim (the contract pins it on
 *   every kernel).
 * - Section is exact (`section`): the wrapper's half-space cut yields
 *   the kept solid AND the cross-section face's exact area/centroid from
 *   one engine boolean; a plane that misses or grazes refuses
 *   `kernel/section-empty`.
 * - Persistent topology is real (`persistentTopology`): the 2d
 *   `topologySnapshot` extension reports every solid's current
 *   regeneration as a kernel-neutral cad-core {@link TopologySnapshot} —
 *   occurrence-collapsed ordinals over the wrapper's arena walk (the same
 *   address space the blend/edit ops resolve), `springrep-name/1`
 *   construction-name identities derived from the native FaceName history
 *   model, and dual-anchored measured geometry (see `./springrep-topology`
 *   — the producing module, and this adapter's mirror of the OCCT
 *   producer). A disposed or foreign handle fails
 *   `kernel/solid-not-owned`; a sheet body declines structurally (the
 *   `volume` sheet gate — the snapshot's dual anchor needs the body's
 *   centre of mass); an invalid regeneration fails
 *   `kernel/invalid-operands`; nothing throws.
 * - The STEP exchange is real (`importStep` / `exportStep` extensions —
 *   the worker vocabulary's `step.import` / `step.export` execution
 *   backends, `./springrep-step`): the wrapper's AP214 `step.write` /
 *   `step.read` pair, face names surviving the round trip exactly, a
 *   foreign file's faces named after the read's feature, rejections
 *   surfaced verbatim, and the no-valid-solid verdict refined to the
 *   structured `step-import/no-solids` (see `./springrep-step` for the
 *   whole `step-import/*` / `step-export/*` taxonomy and the byte
 *   frontiers). Sheet-write refusal surfaces verbatim; the fixed writer's
 *   unit/schema defaults are the only accepted settings.
 * - Exact hidden-line removal is real (`hiddenLineRemoval`):
 *   `drawingView` projects through the wrapper's `draw.hiddenLines` —
 *   SpringRep's own exact HLR, chains in view-plane model millimetres
 *   over the contract's published `viewBasis` derivation — reshaped into
 *   the contract's {@link DrawingViewGeometry} with the `fidelity:
 *   "hlr-exact"` marker. `up` is ALWAYS sent (the contract makes the
 *   hint mandatory; the wrapper's absent-up derivation is an extension
 *   this adapter never uses); the zero-eye and parallel-up battery
 *   answers `kernel/invalid-operands` before any wire traffic (the OCCT
 *   adapter's codes and threshold); a sheet target declines structurally
 *   (the closed-solid gate — the wrapper's own sheet refusal would be an
 *   input-class answer, this operation consumes closed solids).
 * - Everything else is FALSE until its SpringRep integration sub-phase
 *   lands the implementation and flips its flag together: extrudeTaper,
 *   surfaceOps, and intersectionCurve. Every one of these answers the
 *   structured `kernel/unsupported-operation` — never a silent
 *   approximation. `extrudeTaper` stays false on a probed emptiness: the
 *   wrapper's `sweep.extrude` declines a non-zero draft itself and
 *   carries NO draft command (`edit`'s face moves offset existing faces,
 *   they do not draft an extrusion's walls), so no exact composition
 *   exists — the honest refusal, never the wrong plain prism.
 */
export const SPRINGREP_KERNEL_CAPABILITIES: KernelCapabilities = Object.freeze({
  booleans: true,
  transformTranslation: true,
  transformRotation: true,
  transformScale: true,
  exactPrimitiveVolumes: true,
  exactBooleanVolumes: true,
  tightBooleanBounds: true,
  persistentTopology: true,
  sweep: true,
  loft: true,
  helix: true,
  fillet: true,
  chamfer: true,
  shell: true,
  thicken: true,
  section: true,
  extrudeTaper: false,
  mirror: true,
  surfaceArea: true,
  sheets: true,
  surfaceOps: false,
  localFaceOps: true,
  sweepWire: true,
  intersectionCurve: false,
  hiddenLineRemoval: true,
});

/**
 * `tessellate`'s linear deflection (mm): the largest triangle-to-geometry
 * distance handed to the wrapper's `solid.tessellate`. The contract's
 * `tessellate` takes no deflection argument, so the adapter pins one —
 * the mesh-kernel tessellation discipline's linear companion.
 */
export const SPRINGREP_TESSELLATE_LINEAR_MM = 0.1;

/**
 * `tessellate`'s angular deflection (radians): the largest normal turn
 * across one triangle — the shared mesh-kernel segment deflection, the
 * same ceiling the Manifold adapter pins for its revolve chords.
 */
export const SPRINGREP_TESSELLATE_ANGULAR_RAD = PROFILE_MAX_SEGMENT_ANGLE_RAD;

/**
 * The per-handle payload: the wrapper's solid id — `null` once the handle
 * was disposed (subsequent operations read as `kernel/solid-not-owned`,
 * the same code that guards foreign handles) — and the body kind, `sheet`
 * marking the contract's open-shell bodies. Sheet-ness lives HERE, not on
 * the wire: the wrapper stores sheets in the same solid handle space
 * without a wire-level marker (probed: its booleans and `measure.volume`
 * answer a sheet like any solid), so the adapter's own guards are what
 * keep the contract's sheet discipline honest.
 */
interface SolidPayload {
  id: number | null;
  sheet: boolean;
}

/**
 * One message-keyed refinement rule: a wire error whose message carries
 * `fragment` (a plain substring test, first matching rule wins) refines
 * to `code`. The sweep/loft/wire families need them — the wrapper's
 * structural batteries all answer the one `kernel/invalid-input` code,
 * and only the message tells the path battery from the crossing test
 * from the per-leg bend rule (which shares SpringRep's revolve-crossing
 * message with `sweep.revolve`'s own axis rule but refines to a
 * different contract code there).
 */
interface WireMessageRule {
  readonly fragment: string;
  readonly code: KernelErrorCode;
}

function kernelError(code: KernelErrorCode, message: string): KernelError {
  return { code, message, input: null };
}

/**
 * Refines one wire error into the contract's vocabulary — the table in
 * the module doc. `fallbackInputCode` is the op's input-class code (the
 * code the op's own adapter-side validators reject with), used for
 * `kernel/invalid-input` answers the message rules do not claim.
 * `failureCode` (default the structured unsupported refusal) recodes the
 * op's OTHER wire failures — the blend/edit families pass their
 * `kernel/*-failed` code so a SpringRep algorithm failure after
 * validation passed surfaces in the family's own vocabulary, message
 * verbatim.
 */
function refineWireError(
  fallbackInputCode: KernelErrorCode,
  wire: SpringrepWireError,
  rules: readonly WireMessageRule[] = [],
  failureCode: KernelErrorCode = KERNEL_ERROR_CODES.unsupportedOperation,
): KernelError {
  if (wire.code === "kernel/invalid-input") {
    // The wrapper's unknown-handle refusals are structured (the message
    // always names the offending id): a live owned handle has a valid
    // arena id, so an id the arena rejects is a disposed or foreign
    // handle — the contract's solid-not-owned signature.
    if (wire.message.startsWith("unknown solid id:")) {
      return kernelError(KERNEL_ERROR_CODES.solidNotOwned, wire.message);
    }
    for (const rule of rules) {
      if (wire.message.includes(rule.fragment)) {
        return kernelError(rule.code, wire.message);
      }
    }
    return kernelError(fallbackInputCode, wire.message);
  }
  switch (wire.code) {
    case "kernel/bounds-empty":
      return kernelError(KERNEL_ERROR_CODES.boundsEmpty, wire.message);
    case "kernel/section-empty":
      return kernelError(KERNEL_ERROR_CODES.sectionEmpty, wire.message);
    case "kernel/faceop-failed":
      return kernelError(KERNEL_ERROR_CODES.faceOpFailed, wire.message);
    // The wrapper's honesty declines (kernel/unsupported) and the
    // remaining wire codes (invalid-request, numerical, invalid-result,
    // canceled, arena-exhausted, step-empty) surface as `failureCode`
    // with the wrapper's message verbatim — the generic structured
    // unsupported refusal unless the op's family carries a finer code
    // (the blend/edit families' `kernel/*-failed`). Never a silently
    // wrong answer; the module doc's table tracks the refinements.
    default:
      return kernelError(failureCode, wire.message);
  }
}

/**
 * Creates a structured refusal of every not-yet-implemented operation — the
 * exact code its capability flag promises, with the landing plan named.
 */
function declined(operation: string, detail: string): KernelError {
  return kernelError(
    KERNEL_ERROR_CODES.unsupportedOperation,
    `${operation} is not implemented by the springrep kernel in this phase: ${detail}`,
  );
}

// ---------------------------------------------------------------------------
// The sweep family's message-keyed refinement tables (see the module doc)
// ---------------------------------------------------------------------------

/** `sweep.revolve`'s refinement rules (the wrapper's battery → contract codes). */
const REVOLVE_WIRE_RULES: readonly WireMessageRule[] = [
  {
    fragment: "revolve axis crosses the profile",
    code: KERNEL_ERROR_CODES.profileAxisCrossing,
  },
  {
    fragment: "angle must be in (0, 2π]",
    code: KERNEL_ERROR_CODES.invalidSweepAngle,
  },
  {
    fragment: "axis.direction must be a non-zero vector",
    code: KERNEL_ERROR_CODES.invalidRotation,
  },
];

/**
 * `sweep.path`'s refinement rules. SpringRep's per-leg bend rule reuses
 * its revolve-crossing message — under the path sweep it is the
 * contract's tight-radius bend refusal (`sweep-self-intersecting`),
 * which is why the rules are per-op tables and not one global map.
 */
const SWEEP_PATH_WIRE_RULES: readonly WireMessageRule[] = [
  {
    fragment: "the path crosses itself",
    code: KERNEL_ERROR_CODES.pathSelfIntersecting,
  },
  {
    fragment: "revolve axis crosses the profile",
    code: KERNEL_ERROR_CODES.sweepSelfIntersecting,
  },
  { fragment: "the path", code: KERNEL_ERROR_CODES.invalidPath },
  { fragment: "a path ", code: KERNEL_ERROR_CODES.invalidPath },
];

/** `sweep.helix`'s refinement rules (the spine batteries and the screw rules). */
const HELIX_WIRE_RULES: readonly WireMessageRule[] = [
  {
    fragment: "a screw sweep's coils meet",
    code: KERNEL_ERROR_CODES.helixTurnOverlap,
  },
  {
    fragment: "a screw sweep's profile reaches its axis",
    code: KERNEL_ERROR_CODES.profileAxisCrossing,
  },
  { fragment: "the helix ", code: KERNEL_ERROR_CODES.invalidHelix },
  { fragment: "zero-pitch, zero-taper", code: KERNEL_ERROR_CODES.invalidHelix },
  { fragment: "spine.handedness", code: KERNEL_ERROR_CODES.invalidHelix },
];

/** `sweep.sweepWire`'s refinement rules (the generalized spine battery). */
const SWEEP_WIRE_SPINE_RULES: readonly WireMessageRule[] = [
  {
    fragment: "tangent-continuity violation",
    code: KERNEL_ERROR_CODES.invalidPath,
  },
  {
    fragment: "chord polyline crosses itself",
    code: KERNEL_ERROR_CODES.pathSelfIntersecting,
  },
];

/** `loft.solid`'s refinement rules (the collection battery). */
const LOFT_WIRE_RULES: readonly WireMessageRule[] = [
  {
    fragment: "the loft's stations must strictly increase",
    code: KERNEL_ERROR_CODES.loftUnorderedStations,
  },
  {
    fragment: "cannot be put in vertex correspondence",
    code: KERNEL_ERROR_CODES.loftIncompatibleProfiles,
  },
  {
    fragment: "a loft needs at least two sections",
    code: KERNEL_ERROR_CODES.invalidOperands,
  },
  // The member-loop battery prefixes its message with the offending
  // section's 1-based index ("section 2: …").
  { fragment: "section ", code: KERNEL_ERROR_CODES.invalidProfile },
];

/**
 * The snapshot-ordinal stale-reference rule the blend/edit families
 * share: the wrapper's resolution answers every well-formed ordinal that
 * names nothing with one message ("edge/face ordinal N names nothing in
 * the target's topology snapshot (…)") under `kernel/invalid-input` —
 * only the operation names the contract code it refines to
 * (`kernel/fillet-edge-unknown`, `kernel/shell-face-unknown`, … the
 * stale-reference signatures). The message always carries the ordinal.
 */
const snapshotUnknownRule = (code: KernelErrorCode): WireMessageRule => ({
  fragment: "names nothing in the target's topology snapshot",
  code,
});

/** `blend.fillet`'s refinement rules (the stale-edge signature). */
const FILLET_WIRE_RULES: readonly WireMessageRule[] = [
  snapshotUnknownRule(KERNEL_ERROR_CODES.filletEdgeUnknown),
];

/** `blend.chamfer`'s refinement rules (the stale-edge signature). */
const CHAMFER_WIRE_RULES: readonly WireMessageRule[] = [
  snapshotUnknownRule(KERNEL_ERROR_CODES.chamferEdgeUnknown),
];

/** `edit.shell`'s refinement rules (the stale-face signature). */
const SHELL_WIRE_RULES: readonly WireMessageRule[] = [
  snapshotUnknownRule(KERNEL_ERROR_CODES.shellFaceUnknown),
];

/**
 * The local-face family's refinement rules (`edit.moveFace` /
 * `edit.replaceFace` / `edit.deleteFace` — the stale-face signature).
 * Everything else keeps the generic mapping: the wrapper's
 * `kernel/faceop-failed` result refusals pass through directly, and its
 * oblique-move / curved-face / deleteFace honesty declines ride
 * `kernel/unsupported` → `kernel/unsupported-operation` verbatim.
 */
const FACE_OP_WIRE_RULES: readonly WireMessageRule[] = [
  snapshotUnknownRule(KERNEL_ERROR_CODES.faceOpFaceUnknown),
];

// ---------------------------------------------------------------------------
// Module-level canonicalizers (pure; the shared placement/profile/path
// mappings every profile op uses)
// ---------------------------------------------------------------------------

/** Whether a 2D point carries only finite components. */
function isFinitePoint2(point: readonly [number, number]): boolean {
  return Number.isFinite(point[0]) && Number.isFinite(point[1]);
}

/** The profile battery's non-finite-coordinate rejection. */
function profileSegmentRejection(operation: string): KernelError {
  return kernelError(
    KERNEL_ERROR_CODES.invalidProfile,
    `${operation} rejected the profile loop: a segment carries a non-finite coordinate (JSON cannot carry it, so the loop is refused before any wire traffic).`,
  );
}

/**
 * Canonicalizes one profile-segment angle magnitude to radians; a
 * non-finite magnitude is the profile battery's own refusal.
 */
function profileAngleIn(
  value: AngleValue,
  operation: string,
): KernelResult<number> {
  try {
    return ok(valueIn(value, "rad"));
  } catch {
    return fail(profileSegmentRejection(operation));
  }
}

/**
 * Validates one ellipse-family segment's semi-axes — the TS mirror of the
 * wrapper battery's ellipse guards (`native/src/profile.rs`): the radii
 * must be finite and strictly positive, and the aspect ratio (larger over
 * smaller) must not exceed {@link SPRINGREP_PROFILE_MAX_ASPECT_RATIO}
 * (an extreme ratio's chord divisions saturate the wasm32 `usize` cast
 * and demand ~68 GB). The refusal names the field, the value, and the
 * ceiling, the profile battery's own code.
 */
function ellipseRadiiIn(
  segment: Extract<ProfileSegmentInput, { kind: "ellipse" | "ellipticalArc" }>,
  operation: string,
): KernelResult<{ readonly radiusX: number; readonly radiusY: number }> {
  const { radiusX, radiusY } = segment;
  const refuse = (what: string): KernelError =>
    kernelError(
      KERNEL_ERROR_CODES.invalidProfile,
      `${operation} rejected the profile loop: an ellipse-family segment's ${what}.`,
    );
  if (!Number.isFinite(radiusX) || radiusX <= 0) {
    return fail(
      refuse(
        `radiusX ${String(radiusX)} is not a finite, strictly positive semi-axis`,
      ),
    );
  }
  if (!Number.isFinite(radiusY) || radiusY <= 0) {
    return fail(
      refuse(
        `radiusY ${String(radiusY)} is not a finite, strictly positive semi-axis`,
      ),
    );
  }
  const ratio = Math.max(radiusX / radiusY, radiusY / radiusX);
  if (!Number.isFinite(ratio) || ratio > SPRINGREP_PROFILE_MAX_ASPECT_RATIO) {
    return fail(
      refuse(
        `aspect ratio ${String(ratio)} exceeds the ceiling ${String(SPRINGREP_PROFILE_MAX_ASPECT_RATIO)} (max(radiusX/radiusY, radiusY/radiusX); the wrapper's chord divisions of a larger ratio saturate the wasm32 usize cast)`,
      ),
    );
  }
  return ok({ radiusX, radiusY });
}

/**
 * Canonicalizes one path-segment angle magnitude to radians; a non-finite
 * magnitude is the path battery's own refusal.
 */
function pathAngleIn(
  value: AngleValue,
  operation: string,
): KernelResult<number> {
  try {
    return ok(valueIn(value, "rad"));
  } catch {
    return fail(
      kernelError(
        KERNEL_ERROR_CODES.invalidPath,
        `${operation} rejected the path: an arc segment carries a non-finite angle (JSON cannot carry it, so the path is refused before any wire traffic).`,
      ),
    );
  }
}

/**
 * Validates a profile op's placement and canonicalizes it to the wire
 * form: the rotation angle a finite magnitude and the axis a non-zero
 * finite vector (`kernel/invalid-rotation` otherwise — the wrapper
 * normalizes the axis), every translation component finite
 * (`kernel/invalid-length`). The wrapper re-checks all of these; the
 * adapter's answers are the contract's SPECIFIC codes, before any wire
 * traffic.
 */
function placementOf(
  placement: ProfilePlacementInput,
  operation: string,
): KernelResult<SpringrepPlacementArgs> {
  let angle: number;
  try {
    angle = valueIn(placement.rotation.angle, "rad");
  } catch {
    return fail(
      kernelError(
        KERNEL_ERROR_CODES.invalidRotation,
        `${operation} rejected the placement rotation: its angle magnitude is not a finite number.`,
      ),
    );
  }
  const [axisX, axisY, axisZ] = placement.rotation.axis;
  if (
    !Number.isFinite(angle) ||
    !Number.isFinite(axisX) ||
    !Number.isFinite(axisY) ||
    !Number.isFinite(axisZ) ||
    (axisX === 0 && axisY === 0 && axisZ === 0)
  ) {
    return fail(
      kernelError(
        KERNEL_ERROR_CODES.invalidRotation,
        `${operation} rejected the placement rotation axis [${String(axisX)}, ${String(axisY)}, ${String(axisZ)}]: it must be a non-zero finite vector and the angle a finite magnitude.`,
      ),
    );
  }
  const translation: [number, number, number] = [0, 0, 0];
  const components: readonly (readonly [string, LengthValue])[] = [
    ["x", placement.translation.x],
    ["y", placement.translation.y],
    ["z", placement.translation.z],
  ];
  for (const [index, [component, value]] of components.entries()) {
    let mm: number;
    try {
      mm = valueIn(value, "mm");
    } catch {
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.invalidLength,
          `${operation} rejected the placement translation.${component}: its magnitude is not a finite number.`,
        ),
      );
    }
    translation[index] = mm;
  }
  return ok({
    rotation: { axis: [axisX, axisY, axisZ], angle },
    translation: {
      x: translation[0],
      y: translation[1],
      z: translation[2],
    },
  });
}

/**
 * The largest ellipse-family aspect ratio this adapter forwards — the TS
 * mirror of the wrapper battery's `PROFILE_MAX_ASPECT_RATIO`
 * (`native/src/profile.rs`): on the wasm32 target the wrapper's chord
 * divisions of a larger ratio saturate the `usize` cast and demand ~68 GB,
 * so the adapter refuses the loop pre-wire with the profile battery's own
 * code instead of trapping the worker.
 */
const SPRINGREP_PROFILE_MAX_ASPECT_RATIO = 1e6;

/**
 * The largest helix turn count this adapter forwards — the TS mirror of
 * the wrapper battery's `MAX_HELIX_TURNS` (`native/src/commands/sweeps.rs`):
 * allocation grows linearly in turns (1e6 turns saturate to a ~34 GB
 * collect on wasm32), so a larger count is refused pre-wire with the
 * spine battery's own code.
 */
const SPRINGREP_MAX_HELIX_TURNS = 10_000;

/**
 * Canonicalizes a contract profile loop to the wire's segment vocabulary —
 * the same shapes over the wire (kind names and field names included),
 * with every `AngleValue` magnitude canonicalized to radians and every
 * emitted coordinate checked finite (JSON cannot carry a non-finite
 * magnitude — it would serialize to `null` and fail the wrapper's
 * argument-shape layer as an opaque `kernel/invalid-request`; the adapter
 * refuses it with the profile battery's own code instead).
 */
function profileSegmentsOf(
  loop: readonly ProfileSegmentInput[],
  operation: string,
): KernelResult<SpringrepSegmentArgs[]> {
  const segments: SpringrepSegmentArgs[] = [];
  for (const segment of loop) {
    switch (segment.kind) {
      case "line": {
        if (!isFinitePoint2(segment.start) || !isFinitePoint2(segment.end)) {
          return fail(profileSegmentRejection(operation));
        }
        segments.push({
          kind: "line",
          start: segment.start,
          end: segment.end,
        });
        break;
      }
      case "arc": {
        if (
          !isFinitePoint2(segment.center) ||
          !Number.isFinite(segment.radius)
        ) {
          return fail(profileSegmentRejection(operation));
        }
        const startAngle = profileAngleIn(segment.startAngle, operation);
        if (!startAngle.ok) return fail(startAngle.error);
        const endAngle = profileAngleIn(segment.endAngle, operation);
        if (!endAngle.ok) return fail(endAngle.error);
        segments.push({
          kind: "arc",
          center: segment.center,
          radius: segment.radius,
          startAngle: startAngle.value,
          endAngle: endAngle.value,
        });
        break;
      }
      case "circle": {
        if (
          !isFinitePoint2(segment.center) ||
          !Number.isFinite(segment.radius)
        ) {
          return fail(profileSegmentRejection(operation));
        }
        segments.push({
          kind: "circle",
          center: segment.center,
          radius: segment.radius,
        });
        break;
      }
      case "ellipse": {
        if (!isFinitePoint2(segment.center)) {
          return fail(profileSegmentRejection(operation));
        }
        const radii = ellipseRadiiIn(segment, operation);
        if (!radii.ok) return fail(radii.error);
        const rotation = profileAngleIn(segment.rotation, operation);
        if (!rotation.ok) return fail(rotation.error);
        segments.push({
          kind: "ellipse",
          center: segment.center,
          radiusX: radii.value.radiusX,
          radiusY: radii.value.radiusY,
          rotation: rotation.value,
        });
        break;
      }
      case "ellipticalArc": {
        if (!isFinitePoint2(segment.center)) {
          return fail(profileSegmentRejection(operation));
        }
        const radii = ellipseRadiiIn(segment, operation);
        if (!radii.ok) return fail(radii.error);
        const rotation = profileAngleIn(segment.rotation, operation);
        if (!rotation.ok) return fail(rotation.error);
        const startAngle = profileAngleIn(segment.startAngle, operation);
        if (!startAngle.ok) return fail(startAngle.error);
        const endAngle = profileAngleIn(segment.endAngle, operation);
        if (!endAngle.ok) return fail(endAngle.error);
        segments.push({
          kind: "ellipticalArc",
          center: segment.center,
          radiusX: radii.value.radiusX,
          radiusY: radii.value.radiusY,
          rotation: rotation.value,
          startAngle: startAngle.value,
          endAngle: endAngle.value,
        });
        break;
      }
      case "spline": {
        if (!segment.points.every(isFinitePoint2)) {
          return fail(profileSegmentRejection(operation));
        }
        segments.push({
          kind: "spline",
          flavor: segment.flavor,
          points: segment.points,
        });
        break;
      }
    }
  }
  return ok(segments);
}

/**
 * Canonicalizes a contract sweep path to the wire's segment vocabulary:
 * 2D `(x, z)` millimetres as-is (finiteness checked — same JSON
 * discipline as the profile), arc angles canonicalized to radians, and
 * the SIGNED sweep `endAngle − startAngle` validated to the path
 * battery's domain (non-zero, magnitude in `(0, 2π]`).
 */
function pathSegmentsOf(
  path: readonly SweepPathSegmentInput[],
  operation: string,
): KernelResult<SpringrepPathSegmentArgs[]> {
  const segments: SpringrepPathSegmentArgs[] = [];
  for (const segment of path) {
    if (segment.kind === "line") {
      if (!isFinitePoint2(segment.start) || !isFinitePoint2(segment.end)) {
        return fail(
          kernelError(
            KERNEL_ERROR_CODES.invalidPath,
            `${operation} rejected the path: a line segment carries a non-finite coordinate.`,
          ),
        );
      }
      segments.push({
        kind: "line",
        start: segment.start,
        end: segment.end,
      });
      continue;
    }
    if (
      !isFinitePoint2(segment.center) ||
      !Number.isFinite(segment.radius) ||
      segment.radius <= 0
    ) {
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.invalidPath,
          `${operation} rejected the path: an arc segment carries a non-finite center or a non-positive radius.`,
        ),
      );
    }
    const startAngle = pathAngleIn(segment.startAngle, operation);
    if (!startAngle.ok) return fail(startAngle.error);
    const endAngle = pathAngleIn(segment.endAngle, operation);
    if (!endAngle.ok) return fail(endAngle.error);
    const sweep = endAngle.value - startAngle.value;
    if (sweep === 0 || Math.abs(sweep) > Math.PI * 2) {
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.invalidPath,
          `${operation} rejected the path: an arc segment's signed sweep must be non-zero with magnitude in (0, 2π], got ${String(sweep)} rad.`,
        ),
      );
    }
    segments.push({
      kind: "arc",
      center: segment.center,
      radius: segment.radius,
      startAngle: startAngle.value,
      endAngle: endAngle.value,
    });
  }
  return ok(segments);
}

/**
 * Canonicalizes one sweep-angle magnitude and validates its domain — the
 * contract's `(0, 2π]`: zero sweeps no material, beyond a full turn
 * double-covers it. Non-finite magnitudes stay on the angle-class code.
 */
function sweepAngleIn(
  value: AngleValue,
  operation: string,
): KernelResult<number> {
  let rad: number;
  try {
    rad = valueIn(value, "rad");
  } catch {
    return fail(
      kernelError(
        KERNEL_ERROR_CODES.invalidRotation,
        `${operation} rejected a sweep angle: its magnitude is not a finite number.`,
      ),
    );
  }
  if (!(rad > 0) || rad > Math.PI * 2) {
    return fail(
      kernelError(
        KERNEL_ERROR_CODES.invalidSweepAngle,
        `${operation} rejected sweep angle ${String(rad)} rad: the domain is (0, 2π] — zero sweeps no material, beyond a full turn double-covers it.`,
      ),
    );
  }
  return ok(rad);
}

/**
 * The `createSheet` composition's honesty decline: the primitive-plus-face
 * composition builds the FULL parametric extent exactly (the primitive's
 * own face IS the untrimmed patch); a bounded patch is a different
 * surface region with no exact composition, so it declines rather than
 * approximate.
 */
function partialPatchRejection(detail: string): KernelError {
  return kernelError(
    KERNEL_ERROR_CODES.unsupportedOperation,
    `${detail}: the composition builds the primitive's FULL parametric extent exactly — a bounded patch is a different surface region no exact composition exists for, so it declines rather than approximate.`,
  );
}

/**
 * Creates a SpringRep kernel bound to an initialized runtime. Handles are
 * owned per instance; create one per evaluation context (two kernels over
 * the same runtime share the wasm arena but never each other's handles).
 * Use {@link createSpringrepKernel} for the async one-call Node form.
 */
/**
 * The fallback input code of the composition-internal commands — a
 * primitive the adapter just validated, the topology snapshot of a solid
 * it just minted, `sheet.fromFaces` over freshly resolved ordinals, the
 * placement transform of a fresh handle. The adapter proved every input
 * well-formed, so any wire failure here is adapter/wrapper skew: the
 * structured unsupported refusal with the wrapper's detail verbatim.
 */
const COMPOSITION_FALLBACK: KernelErrorCode =
  KERNEL_ERROR_CODES.unsupportedOperation;

/**
 * A swept solid's wall faces carry their profile segment's name
 * (`seg<i>`, holes included); the caps are `start`/`end`, and a
 * full-turn revolve names no caps at all — the segment-named faces are
 * exactly the sheet variant's walls.
 */
const SWEPT_SIDE_NAME = /\.seg\d+$/;

/**
 * Options of the kernel's `topologySnapshot` operation (see
 * `./springrep-topology` — the producing module and the design behind its
 * identity schema).
 */
export interface SpringrepTopologySnapshotOptions {
  /** The document body whose regeneration topology is being reported. */
  readonly bodyId: BodyId;
  /** The regeneration the snapshot stands for (a non-negative integer). */
  readonly regeneration: number;
}

/**
 * The SpringRep kernel's own surface: the full kernel contract plus the
 * extensions that ride ABOVE it (like the OCCT kernel's, so this type is
 * assignable wherever a plain `GeometryKernel` is expected) — the sub-phase
 * 2d `topologySnapshot` that backs cad-core's persistent-reference
 * resolution protocol, and the sub-phase 2e STEP exchange pair
 * (`importStep` / `exportStep`, the worker vocabulary's `step.import` /
 * `step.export` execution backends). The wire-level worker twin is the
 * generic server's optional `topology` reporter (`worker-server.ts`), which
 * a Phase 3 host satisfies by direct delegation.
 */
export interface SpringrepKernel extends GeometryKernel {
  /**
   * Reports one owned solid's current topology as a kernel-neutral
   * {@link TopologySnapshot}: `springrep-name/1` identity payloads (the
   * native construction names — history-derived, stable across rebuilds),
   * occurrence-collapsed ordinals over the wrapper's arena walk (the same
   * address space the blend/edit ops resolve), and dual-anchored measured
   * geometry. A foreign or disposed handle fails with the kernel's
   * universal `kernel/solid-not-owned`; a sheet body declines
   * `kernel/unsupported-operation` (the `volume` sheet gate — the dual
   * anchor needs the body's centre of mass); an invalid regeneration
   * fails `kernel/invalid-operands`; nothing throws.
   */
  topologySnapshot(
    solid: KernelSolid,
    options: SpringrepTopologySnapshotOptions,
  ): KernelResult<TopologySnapshot>;

  /**
   * Imports raw STEP file bytes into provenance-marked geometry-only
   * solids (`origin: "imported-step"` — no feature, parameter, or history
   * anywhere behind them). Structured `step-import/*` failures on every
   * rejection — no throw, no fabricated history: an own-file round trip
   * keeps every face name, a foreign file's faces are named after the
   * read's deterministic default feature, and a read that yields no valid
   * solid answers `step-import/no-solids` with every rejection reason
   * verbatim (see `./springrep-step` for the whole taxonomy).
   */
  importStep(
    bytes: Uint8Array,
  ): ParseResult<ImportedStepModel, StepImportError>;

  /**
   * Exports one or more owned solids into ONE deterministic STEP Part 21
   * file's bytes (same solids in, same bytes out — the fixed AP214 /
   * millimetre writer emits no clock and no process-global counter). A
   * foreign or disposed handle fails with the kernel's universal
   * `kernel/solid-not-owned`; an empty list and the settings battery fail
   * with structured `step-export/*` codes; a SHEET operand surfaces
   * SpringRep's own write refusal verbatim as the structured
   * `kernel/unsupported-operation`; nothing throws.
   */
  exportStep(
    solids: readonly KernelSolid[],
    options?: StepExportOptions,
  ): ParseResult<Uint8Array, StepExportError | KernelError>;
}

export function springrepKernelFromRuntime(
  runtime: SpringrepRuntime,
): SpringrepKernel {
  const tag = createSolidTag<SolidPayload>();

  const wrapSolid = (id: number, sheet = false): KernelSolid =>
    tag.wrap({ id, sheet });

  const solidIdOf = (
    solid: KernelSolid,
    operation: string,
  ): KernelResult<number> => {
    const payload = tag.unwrap(solid);
    if (payload === undefined || payload.id === null) {
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.solidNotOwned,
          `${operation} rejected a solid handle that this kernel instance did not create (or has already disposed).`,
        ),
      );
    }
    return ok(payload.id);
  };

  /**
   * The sheet gate: resolves a handle that must be a CLOSED SOLID,
   * declining an open-sheet payload with the structured unsupported code
   * — the per-op "does this accept sheets?" answer every solid-consuming
   * operation gives honestly instead of feeding an open shell to a
   * closed-solid route (the wrapper's own booleans would silently union
   * one — probed — so the payload discipline is this adapter's to keep).
   */
  const closedSolidIdOf = (
    solid: KernelSolid,
    operation: string,
  ): KernelResult<number> => {
    const payload = tag.unwrap(solid);
    if (payload === undefined || payload.id === null) {
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.solidNotOwned,
          `${operation} rejected a solid handle that this kernel instance did not create (or has already disposed).`,
        ),
      );
    }
    if (payload.sheet) {
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.unsupportedOperation,
          `${operation} declined a sheet body: the operation consumes closed solids, and an open shell bounds no material (measure its area and bounds instead, or thicken it into a solid first).`,
        ),
      );
    }
    return ok(payload.id);
  };

  /** Disposes one locally minted intermediate id (never fails). */
  const disposeSolid = (id: number): void => {
    void runSpringrepCommand(runtime, {
      op: "solid.dispose",
      args: { solid: id },
    });
  };

  const positiveLength = (
    value: LengthValue,
    name: string,
    operation: string,
  ): KernelResult<number> => {
    // valueIn throws for non-finite magnitudes; the structured failure
    // below is the same invalid-length answer the operation-level
    // normalizer would map a boundary throw to.
    let mm: number;
    try {
      mm = valueIn(value, "mm");
    } catch {
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.invalidLength,
          `${operation} rejected ${name}: its magnitude is not a finite number.`,
        ),
      );
    }
    if (!(mm > 0)) {
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.invalidLength,
          `${operation} rejected ${name} ${String(mm)} mm: it must be strictly positive.`,
        ),
      );
    }
    return ok(mm);
  };

  const nonNegativeLength = (
    value: LengthValue,
    name: string,
    operation: string,
  ): KernelResult<number> => {
    let mm: number;
    try {
      mm = valueIn(value, "mm");
    } catch {
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.invalidLength,
          `${operation} rejected ${name}: its magnitude is not a finite number.`,
        ),
      );
    }
    if (!(mm >= 0)) {
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.invalidLength,
          `${operation} rejected ${name} ${String(mm)} mm: it must not be negative.`,
        ),
      );
    }
    return ok(mm);
  };

  /**
   * The snapshot-ordinal address battery (the blend/shell list form —
   * the contract's `kernel/invalid-operands`, before any wire traffic):
   * at least one ordinal, every one a non-negative integer, no
   * duplicates. The wrapper re-runs the same battery as the net; the
   * adapter's answers are the contract's SPECIFIC codes.
   */
  const ordinalList = (
    ordinals: readonly number[],
    kind: "edge" | "face",
    operation: string,
  ): KernelResult<readonly number[]> => {
    if (ordinals.length === 0) {
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.invalidOperands,
          `${operation} rejected the ${kind} list: at least one ${kind} ordinal is required.`,
        ),
      );
    }
    const seen = new Set<number>();
    for (const ordinal of ordinals) {
      if (!Number.isInteger(ordinal) || ordinal < 0) {
        return fail(
          kernelError(
            KERNEL_ERROR_CODES.invalidOperands,
            `${operation} rejected ${kind} ordinal ${String(ordinal)}: ordinals are non-negative integers (snapshot ${kind} addresses).`,
          ),
        );
      }
      if (seen.has(ordinal)) {
        return fail(
          kernelError(
            KERNEL_ERROR_CODES.invalidOperands,
            `${operation} rejected the ${kind} list: ordinal ${String(ordinal)} appears more than once.`,
          ),
        );
      }
      seen.add(ordinal);
    }
    return ok(ordinals);
  };

  /**
   * One snapshot-ordinal single-face address (the local-face family):
   * the non-integer/negative halves of the battery — an unknown ordinal
   * is NOT refused here, the wrapper's resolution is (its
   * stale-reference message refines to the op's
   * `kernel/faceop-face-unknown`).
   */
  const faceOrdinalOf = (
    face: number,
    operation: string,
  ): KernelResult<number> => {
    if (!Number.isInteger(face) || face < 0) {
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.invalidOperands,
          `${operation} rejected face ordinal ${String(face)}: ordinals are non-negative integers (snapshot face addresses).`,
        ),
      );
    }
    return ok(face);
  };

  /**
   * A dimensionless direction vector (the move direction, the replace
   * plane normal, the section plane's normal): a non-zero finite vector,
   * the rotation axis's discipline — passed to the wrapper raw (it
   * normalizes). The `code` distinguishes the families: the face-op
   * direction stays on the rotation class, the section plane's normal
   * on the length class (the contract's own per-op taxonomies).
   */
  const directionOf = (
    direction: readonly [number, number, number],
    operation: string,
    code: KernelErrorCode,
  ): KernelResult<readonly [number, number, number]> => {
    const [x, y, z] = direction;
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z) ||
      (x === 0 && y === 0 && z === 0)
    ) {
      return fail(
        kernelError(
          code,
          `${operation} rejected the direction [${String(x)}, ${String(y)}, ${String(z)}]: it must be a non-zero finite vector.`,
        ),
      );
    }
    return ok(direction);
  };

  /**
   * The wire round trip inside the adapter: the command layer never
   * throws, so the only failures here are the refined wire errors. The
   * op's message rules (where the family needs them) refine the
   * wrapper's battery answers before the fallback applies, and the
   * op's failure code (where the family carries one — the blend/edit
   * `kernel/*-failed` codes) recodes the remaining wire failures.
   */
  const sendCommand = <C extends SpringrepCommand>(
    fallbackInputCode: KernelErrorCode,
    command: C,
    rules: readonly WireMessageRule[] = [],
    failureCode: KernelErrorCode = KERNEL_ERROR_CODES.unsupportedOperation,
  ): KernelResult<SpringrepResultOf<C>> => {
    const response = runSpringrepCommand(runtime, command);
    if (response.ok) {
      return ok(response.result);
    }
    return fail(
      refineWireError(fallbackInputCode, response, rules, failureCode),
    );
  };

  const solidFrom = (
    produced: KernelResult<SpringrepSolidProduced>,
    sheet = false,
  ): KernelResult<KernelSolid> =>
    produced.ok
      ? ok(wrapSolid(produced.value.solid, sheet))
      : fail(produced.error);

  /**
   * The sheet variant of a swept profile op: copies the swept solid's
   * segment-named walls into an open sheet (`sheet.fromFaces`), consumes
   * the intermediate solid, and wraps the result as a SHEET body. The
   * wrapper's profile ops decline a `sheet: true` request themselves
   * (they build closed solids only) — this composition is how the
   * adapter serves the contract's sheet variants exactly.
   */
  const sheetFromSweptSides = (
    produced: SpringrepSolidProduced,
    operation: string,
    fallbackInputCode: KernelErrorCode,
  ): KernelResult<KernelSolid> => {
    const topology = sendCommand(fallbackInputCode, {
      op: "solid.topology",
      args: { solid: produced.solid },
    });
    if (!topology.ok) {
      // The intermediate solid never survives a failed composition: the
      // minted arena id is disposed before every failure return.
      disposeSolid(produced.solid);
      return fail(topology.error);
    }
    const sides = topology.value.faces
      .filter((face) => face.names.some((name) => SWEPT_SIDE_NAME.test(name)))
      .map((face) => face.ordinal);
    if (sides.length === 0) {
      disposeSolid(produced.solid);
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.unsupportedOperation,
          `${operation} built a swept solid with no segment-named side faces — the sheet composition could not identify the walls.`,
        ),
      );
    }
    const sheet = sendCommand(fallbackInputCode, {
      op: "sheet.fromFaces",
      args: { solid: produced.solid, faces: sides },
    });
    // The intermediate solid is consumed either way: the sheet copies its
    // faces, and nothing else references the id.
    disposeSolid(produced.solid);
    if (!sheet.ok) return fail(sheet.error);
    return ok(wrapSolid(sheet.value.solid, true));
  };

  /**
   * One `createSheet` composition step: copies the named face of a freshly
   * built primitive into a sheet body and consumes the primitive. The
   * wanted names are the wrapper's own (`<feature>.start` on a box's
   * sketch-plane face, `<feature>.side` on a swept primitive's wall,
   * `<feature>.skin` on a sphere, `<feature>.tube` on a torus).
   */
  const sheetFromPrimitiveFace = (
    produced: SpringrepSolidProduced,
    wantedFaceName: string,
  ): KernelResult<number> => {
    const topology = sendCommand(COMPOSITION_FALLBACK, {
      op: "solid.topology",
      args: { solid: produced.solid },
    });
    if (!topology.ok) {
      // The intermediate primitive never survives a failed composition:
      // the minted arena id is disposed before every failure return.
      disposeSolid(produced.solid);
      return fail(topology.error);
    }
    const face = topology.value.faces.find((entry) =>
      entry.names.includes(wantedFaceName),
    );
    if (face === undefined) {
      disposeSolid(produced.solid);
      return fail(
        kernelError(
          KERNEL_ERROR_CODES.unsupportedOperation,
          `createSheet could not find the face named "${wantedFaceName}" in the freshly built primitive's topology snapshot — the wrapper's primitive surfaces changed under the sheet composition.`,
        ),
      );
    }
    const sheet = sendCommand(COMPOSITION_FALLBACK, {
      op: "sheet.fromFaces",
      args: { solid: produced.solid, faces: [face.ordinal] },
    });
    disposeSolid(produced.solid);
    if (!sheet.ok) return fail(sheet.error);
    return ok(sheet.value.solid);
  };

  /**
   * Applies a profile placement (`p ↦ R·p + t`) to a freshly minted body
   * id via `solid.transform` and consumes the unplaced copy. The wrapper
   * primitives build in the world frame, so the sheet compositions build
   * their patch in the local frame and place the RESULT — the same
   * placement-after-build order every profile op uses.
   */
  const placeBody = (
    body: number,
    placement: SpringrepPlacementArgs,
  ): KernelResult<number> => {
    const placed = sendCommand(COMPOSITION_FALLBACK, {
      op: "solid.transform",
      args: {
        solid: body,
        x: placement.translation.x,
        y: placement.translation.y,
        z: placement.translation.z,
        rotation: placement.rotation,
      },
    });
    disposeSolid(body);
    if (!placed.ok) return fail(placed.error);
    return ok(placed.value.solid);
  };

  /**
   * Runs one whole kernel operation inside the no-throw boundary:
   * validator failures pass through, and any thrown exception —
   * cad-core's `valueIn` rejecting non-finite magnitudes above all — is
   * normalized into the structured failure the operation's inputs map
   * to. Raw exceptions never escape a kernel operation.
   */
  const run = <T>(
    operation: string,
    code: KernelErrorCode,
    body: () => KernelResult<T>,
  ): KernelResult<T> => {
    try {
      return body();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return fail(
        kernelError(
          code,
          `${operation} failed inside the SpringRep kernel boundary: ${detail}`,
        ),
      );
    }
  };

  return {
    id: SPRINGREP_KERNEL_ID,
    capabilities: SPRINGREP_KERNEL_CAPABILITIES,

    createBox(input: BoxInput): KernelResult<KernelSolid> {
      return run("createBox", KERNEL_ERROR_CODES.invalidLength, () => {
        const width = positiveLength(input.width, "width", "createBox");
        if (!width.ok) return fail(width.error);
        const depth = positiveLength(input.depth, "depth", "createBox");
        if (!depth.ok) return fail(depth.error);
        const height = positiveLength(input.height, "height", "createBox");
        if (!height.ok) return fail(height.error);
        return solidFrom(
          sendCommand(KERNEL_ERROR_CODES.invalidLength, {
            op: "primitive.box",
            args: {
              width: width.value,
              depth: depth.value,
              height: height.value,
              featureId: input.featureId,
            },
          }),
        );
      });
    },

    createSphere(input: SphereInput): KernelResult<KernelSolid> {
      return run("createSphere", KERNEL_ERROR_CODES.invalidLength, () => {
        const radius = positiveLength(input.radius, "radius", "createSphere");
        if (!radius.ok) return fail(radius.error);
        return solidFrom(
          sendCommand(KERNEL_ERROR_CODES.invalidLength, {
            op: "primitive.sphere",
            args: { radius: radius.value, featureId: input.featureId },
          }),
        );
      });
    },

    createCylinder(input: CylinderInput): KernelResult<KernelSolid> {
      return run("createCylinder", KERNEL_ERROR_CODES.invalidLength, () => {
        const radius = positiveLength(input.radius, "radius", "createCylinder");
        if (!radius.ok) return fail(radius.error);
        const height = positiveLength(input.height, "height", "createCylinder");
        if (!height.ok) return fail(height.error);
        return solidFrom(
          sendCommand(KERNEL_ERROR_CODES.invalidLength, {
            op: "primitive.cylinder",
            args: {
              radius: radius.value,
              height: height.value,
              featureId: input.featureId,
            },
          }),
        );
      });
    },

    createCone(input: ConeInput): KernelResult<KernelSolid> {
      return run("createCone", KERNEL_ERROR_CODES.invalidLength, () => {
        const bottomRadius = positiveLength(
          input.bottomRadius,
          "bottomRadius",
          "createCone",
        );
        if (!bottomRadius.ok) return fail(bottomRadius.error);
        const topRadius = nonNegativeLength(
          input.topRadius,
          "topRadius",
          "createCone",
        );
        if (!topRadius.ok) return fail(topRadius.error);
        const height = positiveLength(input.height, "height", "createCone");
        if (!height.ok) return fail(height.error);
        return solidFrom(
          sendCommand(KERNEL_ERROR_CODES.invalidLength, {
            op: "primitive.cone",
            args: {
              bottomRadius: bottomRadius.value,
              topRadius: topRadius.value,
              height: height.value,
              featureId: input.featureId,
            },
          }),
        );
      });
    },

    createSheet(input: SheetSurfaceInput): KernelResult<KernelSolid> {
      return run("createSheet", KERNEL_ERROR_CODES.invalidLength, () => {
        const placement = placementOf(input.placement, "createSheet");
        if (!placement.ok) return fail(placement.error);
        // The five analytic patches compose from the wrapper's primitives
        // at their FULL parametric extents — the primitive's own face IS
        // the untrimmed patch, exactly. A bounded patch (a partial sweep,
        // a polar band, a limited plane is NOT one — the plane's box face
        // translates to any bounds) is a DIFFERENT surface region with no
        // composition, so it declines honestly rather than approximate.
        if (input.kind === "plane") {
          const bounds: readonly (readonly [string, LengthValue])[] = [
            ["uMin", input.uMin],
            ["uMax", input.uMax],
            ["vMin", input.vMin],
            ["vMax", input.vMax],
          ];
          const canonical: [number, number, number, number] = [0, 0, 0, 0];
          for (const [index, [name, value]] of bounds.entries()) {
            let mm: number;
            try {
              mm = valueIn(value, "mm");
            } catch {
              return fail(
                kernelError(
                  KERNEL_ERROR_CODES.invalidLength,
                  `createSheet rejected the plane patch ${name}: its magnitude is not a finite number.`,
                ),
              );
            }
            canonical[index] = mm;
          }
          const [uMin, uMax, vMin, vMax] = canonical;
          if (uMin >= uMax || vMin >= vMax) {
            return fail(
              kernelError(
                KERNEL_ERROR_CODES.invalidLength,
                `createSheet rejected the plane patch bounds u ∈ [${String(uMin)}, ${String(uMax)}], v ∈ [${String(vMin)}, ${String(vMax)}]: u and v must be strictly ordered.`,
              ),
            );
          }
          // The box's sketch-plane face (`start`, local z = 0) is the
          // unit patch [0, w] × [0, d]; the box itself is discarded.
          const box = sendCommand(COMPOSITION_FALLBACK, {
            op: "primitive.box",
            args: {
              width: uMax - uMin,
              depth: vMax - vMin,
              height: 1,
              featureId: "createSheet.plane",
            },
          });
          if (!box.ok) return fail(box.error);
          const patch = sheetFromPrimitiveFace(
            box.value,
            "createSheet.plane.start",
          );
          if (!patch.ok) return fail(patch.error);
          // Seat the patch at its (uMin, vMin) corner in the local frame
          // (any finite bounds are legal — the patch may sit anywhere in
          // the plane), then apply the placement.
          const seated = sendCommand(COMPOSITION_FALLBACK, {
            op: "solid.transform",
            args: { solid: patch.value, x: uMin, y: vMin, z: 0 },
          });
          if (!seated.ok) {
            disposeSolid(patch.value);
            return fail(seated.error);
          }
          disposeSolid(patch.value);
          const placed = placeBody(seated.value.solid, placement.value);
          if (!placed.ok) return fail(placed.error);
          return ok(wrapSolid(placed.value, true));
        }
        if (input.kind === "cylinder" || input.kind === "cone") {
          const radius =
            input.kind === "cylinder"
              ? positiveLength(input.radius, "radius", "createSheet")
              : positiveLength(
                  input.bottomRadius,
                  "bottomRadius",
                  "createSheet",
                );
          if (!radius.ok) return fail(radius.error);
          const height = positiveLength(input.height, "height", "createSheet");
          if (!height.ok) return fail(height.error);
          const uSweep = sweepAngleIn(input.uSweep, "createSheet");
          if (!uSweep.ok) return fail(uSweep.error);
          if (uSweep.value !== Math.PI * 2) {
            return fail(
              partialPatchRejection(
                `createSheet declined the ${input.kind} patch sweeping ${String(uSweep.value)} rad`,
              ),
            );
          }
          const primitive =
            input.kind === "cylinder"
              ? sendCommand(COMPOSITION_FALLBACK, {
                  op: "primitive.cylinder",
                  args: {
                    radius: radius.value,
                    height: height.value,
                    featureId: "createSheet.cylinder",
                  },
                })
              : (() => {
                  const topRadius = nonNegativeLength(
                    input.topRadius,
                    "topRadius",
                    "createSheet",
                  );
                  if (!topRadius.ok) return fail(topRadius.error);
                  return sendCommand(COMPOSITION_FALLBACK, {
                    op: "primitive.cone",
                    args: {
                      bottomRadius: radius.value,
                      topRadius: topRadius.value,
                      height: height.value,
                      featureId: "createSheet.cone",
                    },
                  });
                })();
          if (!primitive.ok) return fail(primitive.error);
          const patch = sheetFromPrimitiveFace(
            primitive.value,
            `createSheet.${input.kind}.side`,
          );
          if (!patch.ok) return fail(patch.error);
          const placed = placeBody(patch.value, placement.value);
          if (!placed.ok) return fail(placed.error);
          return ok(wrapSolid(placed.value, true));
        }
        if (input.kind === "sphere") {
          const radius = positiveLength(input.radius, "radius", "createSheet");
          if (!radius.ok) return fail(radius.error);
          const polar: readonly (readonly [string, AngleValue])[] = [
            ["vMin", input.vMin],
            ["vMax", input.vMax],
          ];
          const angles: [number, number] = [0, 0];
          for (const [index, [name, value]] of polar.entries()) {
            let rad: number;
            try {
              rad = valueIn(value, "rad");
            } catch {
              return fail(
                kernelError(
                  KERNEL_ERROR_CODES.invalidRotation,
                  `createSheet rejected the sphere patch ${name}: its magnitude is not a finite number.`,
                ),
              );
            }
            if (!(rad >= 0) || rad > Math.PI) {
              return fail(
                kernelError(
                  KERNEL_ERROR_CODES.invalidLength,
                  `createSheet rejected the sphere patch ${name} ${String(rad)} rad: the polar angle is measured downward from the local +z and lives in [0, π].`,
                ),
              );
            }
            angles[index] = rad;
          }
          if (angles[0] >= angles[1]) {
            return fail(
              kernelError(
                KERNEL_ERROR_CODES.invalidLength,
                `createSheet rejected the sphere patch bounds v ∈ [${String(angles[0])}, ${String(angles[1])}]: v must be strictly ordered.`,
              ),
            );
          }
          const uSweep = sweepAngleIn(input.uSweep, "createSheet");
          if (!uSweep.ok) return fail(uSweep.error);
          if (
            uSweep.value !== Math.PI * 2 ||
            angles[0] !== 0 ||
            angles[1] !== Math.PI
          ) {
            return fail(
              partialPatchRejection(
                `createSheet declined the sphere patch u ∈ [0, ${String(uSweep.value)}], v ∈ [${String(angles[0])}, ${String(angles[1])}]`,
              ),
            );
          }
          const sphere = sendCommand(COMPOSITION_FALLBACK, {
            op: "primitive.sphere",
            args: { radius: radius.value, featureId: "createSheet.sphere" },
          });
          if (!sphere.ok) return fail(sphere.error);
          const patch = sheetFromPrimitiveFace(
            sphere.value,
            "createSheet.sphere.skin",
          );
          if (!patch.ok) return fail(patch.error);
          const placed = placeBody(patch.value, placement.value);
          if (!placed.ok) return fail(placed.error);
          return ok(wrapSolid(placed.value, true));
        }
        // The torus: a RING torus (minor < major), both sweeps full.
        const majorRadius = positiveLength(
          input.majorRadius,
          "majorRadius",
          "createSheet",
        );
        if (!majorRadius.ok) return fail(majorRadius.error);
        const minorRadius = positiveLength(
          input.minorRadius,
          "minorRadius",
          "createSheet",
        );
        if (!minorRadius.ok) return fail(minorRadius.error);
        if (minorRadius.value >= majorRadius.value) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidLength,
              `createSheet rejected the torus patch radii ${String(minorRadius.value)} / ${String(majorRadius.value)} mm: it must be a RING torus (minorRadius < majorRadius) — a spindle or self-intersecting torus is declined.`,
            ),
          );
        }
        const uSweep = sweepAngleIn(input.uSweep, "createSheet");
        if (!uSweep.ok) return fail(uSweep.error);
        const vSweep = sweepAngleIn(input.vSweep, "createSheet");
        if (!vSweep.ok) return fail(vSweep.error);
        if (uSweep.value !== Math.PI * 2 || vSweep.value !== Math.PI * 2) {
          return fail(
            partialPatchRejection(
              `createSheet declined the torus patch sweeping u ${String(uSweep.value)} rad × v ${String(vSweep.value)} rad`,
            ),
          );
        }
        const torus = sendCommand(COMPOSITION_FALLBACK, {
          op: "primitive.torus",
          args: {
            majorRadius: majorRadius.value,
            minorRadius: minorRadius.value,
            featureId: "createSheet.torus",
          },
        });
        if (!torus.ok) return fail(torus.error);
        const patch = sheetFromPrimitiveFace(
          torus.value,
          "createSheet.torus.tube",
        );
        if (!patch.ok) return fail(patch.error);
        const placed = placeBody(patch.value, placement.value);
        if (!placed.ok) return fail(placed.error);
        return ok(wrapSolid(placed.value, true));
      });
    },
    trimSheet(input: SheetTrimInput): KernelResult<KernelSolid> {
      void input;
      return fail(
        declined(
          "trimSheet",
          "the surfaceOps capability is false; the surface-operation family lands with the surface-ops sub-phase of the SpringRep integration.",
        ),
      );
    },
    untrimSheet(input: SheetUntrimInput): KernelResult<KernelSolid> {
      void input;
      return fail(
        declined(
          "untrimSheet",
          "the surfaceOps capability is false; the surface-operation family lands with the surface-ops sub-phase of the SpringRep integration.",
        ),
      );
    },
    extendSheet(input: SheetExtendInput): KernelResult<KernelSolid> {
      void input;
      return fail(
        declined(
          "extendSheet",
          "the surfaceOps capability is false; the surface-operation family lands with the surface-ops sub-phase of the SpringRep integration.",
        ),
      );
    },
    knit(input: SheetKnitInput): KernelResult<KernelSolid> {
      void input;
      return fail(
        declined(
          "knit",
          "the surfaceOps capability is false; the surface-operation family lands with the surface-ops sub-phase of the SpringRep integration.",
        ),
      );
    },
    unstitch(input: SheetUnstitchInput): KernelResult<KernelSolid> {
      void input;
      return fail(
        declined(
          "unstitch",
          "the surfaceOps capability is false; the surface-operation family lands with the surface-ops sub-phase of the SpringRep integration.",
        ),
      );
    },
    fillPatch(input: SheetFillPatchInput): KernelResult<KernelSolid> {
      void input;
      return fail(
        declined(
          "fillPatch",
          "the surfaceOps capability is false; the surface-operation family lands with the surface-ops sub-phase of the SpringRep integration.",
        ),
      );
    },
    offsetSheet(input: SheetOffsetInput): KernelResult<KernelSolid> {
      void input;
      return fail(
        declined(
          "offsetSheet",
          "the surfaceOps capability is false; the surface-operation family lands with the surface-ops sub-phase of the SpringRep integration.",
        ),
      );
    },
    thickenSheet(input: SheetThickenInput): KernelResult<KernelSolid> {
      void input;
      return fail(
        declined(
          "thickenSheet",
          "the surfaceOps capability is false; the surface-operation family lands with the surface-ops sub-phase of the SpringRep integration.",
        ),
      );
    },
    replaceFaceWithSheet(
      input: SheetReplaceFaceInput,
    ): KernelResult<KernelSolid> {
      void input;
      return fail(
        declined(
          "replaceFaceWithSheet",
          "the surfaceOps capability is false; the surface-operation family lands with the surface-ops sub-phase of the SpringRep integration.",
        ),
      );
    },
    deleteFaceKeepSurface(
      input: DeleteFaceKeepInput,
    ): KernelResult<DeleteFaceKeepResult> {
      void input;
      return fail(
        declined(
          "deleteFaceKeepSurface",
          "the surfaceOps capability is false; the surface-operation family lands with the surface-ops sub-phase of the SpringRep integration.",
        ),
      );
    },

    extrude(input: ProfileExtrudeInput): KernelResult<KernelSolid> {
      return run("extrude", KERNEL_ERROR_CODES.invalidProfile, () => {
        const height = positiveLength(input.height, "height", "extrude");
        if (!height.ok) return fail(height.error);
        // The Phase 41 draft taper: SpringRep carries no extrude draft, so
        // a NON-ZERO taper declines honestly rather than silently answer
        // with the wrong plain prism (a zero — or absent — taper IS the
        // plain prism, the contract's own default). The sheet + taper
        // combination never reaches the sweep: the taper rule fires first.
        if (input.taper !== undefined) {
          let taperRad: number;
          try {
            taperRad = valueIn(input.taper, "rad");
          } catch {
            return fail(
              kernelError(
                KERNEL_ERROR_CODES.invalidTaper,
                "extrude rejected the taper: its magnitude is not a finite number.",
              ),
            );
          }
          if (taperRad !== 0) {
            return fail(
              kernelError(
                KERNEL_ERROR_CODES.unsupportedOperation,
                `extrude declined the taper ${String(taperRad)} rad: SpringRep carries no extrude draft — a non-zero taper would silently build the wrong plain prism (extrudeTaper stays false until a draft composition exists).`,
              ),
            );
          }
        }
        const placement = placementOf(input.placement, "extrude");
        if (!placement.ok) return fail(placement.error);
        const loop = profileSegmentsOf(input.loop, "extrude");
        if (!loop.ok) return fail(loop.error);
        const built = sendCommand(KERNEL_ERROR_CODES.invalidProfile, {
          op: "sweep.extrude",
          args: {
            loop: loop.value,
            height: height.value,
            direction: input.direction,
            placement: placement.value,
            featureId: input.featureId,
          },
        });
        if (!built.ok) return fail(built.error);
        if (input.sheet !== true) return solidFrom(built);
        return sheetFromSweptSides(
          built.value,
          "extrude",
          KERNEL_ERROR_CODES.invalidProfile,
        );
      });
    },

    revolve(input: ProfileRevolveInput): KernelResult<KernelSolid> {
      return run("revolve", KERNEL_ERROR_CODES.invalidProfile, () => {
        // The 26.2 battery: sweep-angle domain (angle-class codes for
        // non-finite magnitudes), the in-plane axis (a finite point, a
        // non-zero finite direction the wrapper normalizes), the
        // placement, then the profile. The axis-crossing rejection comes
        // from the wrapper's own rule (REVOLVE_WIRE_RULES refines it).
        let sweep: number;
        try {
          sweep = valueIn(input.angle, "rad");
        } catch {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidRotation,
              "revolve rejected the sweep angle: its magnitude is not a finite number.",
            ),
          );
        }
        if (!(sweep > 0) || sweep > Math.PI * 2) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidSweepAngle,
              `revolve rejected sweep angle ${String(sweep)} rad: the domain is (0, 2π] — zero sweeps no material, beyond a full turn double-covers it.`,
            ),
          );
        }
        const [pointX, pointY] = input.axis.point;
        if (!Number.isFinite(pointX) || !Number.isFinite(pointY)) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidLength,
              `revolve rejected the axis point [${String(pointX)}, ${String(pointY)}]: its components must be finite.`,
            ),
          );
        }
        const [dirX, dirY] = input.axis.direction;
        if (
          !Number.isFinite(dirX) ||
          !Number.isFinite(dirY) ||
          (dirX === 0 && dirY === 0)
        ) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidRotation,
              `revolve rejected an axis along [${String(dirX)}, ${String(dirY)}]: the direction must be a non-zero finite vector.`,
            ),
          );
        }
        const placement = placementOf(input.placement, "revolve");
        if (!placement.ok) return fail(placement.error);
        const loop = profileSegmentsOf(input.loop, "revolve");
        if (!loop.ok) return fail(loop.error);
        const built = sendCommand(
          KERNEL_ERROR_CODES.invalidProfile,
          {
            op: "sweep.revolve",
            args: {
              loop: loop.value,
              axis: { point: [pointX, pointY], direction: [dirX, dirY] },
              angle: sweep,
              placement: placement.value,
              featureId: input.featureId,
            },
          },
          REVOLVE_WIRE_RULES,
        );
        if (!built.ok) return fail(built.error);
        if (input.sheet !== true) return solidFrom(built);
        // The full turn names no caps (the closed solid of revolution);
        // a partial turn's start/end meridian caps are excluded by the
        // segment-name rule — either way the walls are exactly the sheet.
        return sheetFromSweptSides(
          built.value,
          "revolve",
          KERNEL_ERROR_CODES.invalidProfile,
        );
      });
    },

    sweep(input: ProfileSweepInput): KernelResult<KernelSolid> {
      return run("sweep", KERNEL_ERROR_CODES.invalidProfile, () => {
        const placement = placementOf(input.placement, "sweep");
        if (!placement.ok) return fail(placement.error);
        const loop = profileSegmentsOf(input.loop, "sweep");
        if (!loop.ok) return fail(loop.error);
        const path = pathSegmentsOf(input.path, "sweep");
        if (!path.ok) return fail(path.error);
        // The wrapper runs the contract's path battery (start at the
        // origin, initial tangent +z, continuity, G1, the chord
        // self-intersection) and SpringRep's per-leg bend rule before any
        // geometry — SWEEP_PATH_WIRE_RULES maps each to its contract code.
        const built = sendCommand(
          KERNEL_ERROR_CODES.invalidProfile,
          {
            op: "sweep.path",
            args: {
              loop: loop.value,
              path: path.value,
              placement: placement.value,
              featureId: input.featureId,
            },
          },
          SWEEP_PATH_WIRE_RULES,
        );
        if (!built.ok) return fail(built.error);
        if (input.sheet !== true) return solidFrom(built);
        // A closed ring caps at nothing; an open chain's start/end caps
        // are excluded by the segment-name rule.
        return sheetFromSweptSides(
          built.value,
          "sweep",
          KERNEL_ERROR_CODES.invalidProfile,
        );
      });
    },

    wire(input: WireCurveInput): KernelResult<KernelWire> {
      // Pure shared math (Phase 47): canonicalize, validate, and walk the
      // deterministic stations — identical in every kernel by
      // construction, no engine participates, so this adapter simply
      // answers the shared evaluation (the Manifold adapter's precedent).
      const evaluated = evaluateWire(input);
      if (!evaluated.ok) {
        return fail(
          kernelError(KERNEL_ERROR_CODES.invalidProfile, evaluated.message),
        );
      }
      return ok(evaluated.wire);
    },

    sweepWire(input: ProfileSweepWireInput): KernelResult<KernelSolid> {
      return run("sweepWire", KERNEL_ERROR_CODES.invalidProfile, () => {
        // The spine is the contract's shared-math evaluation — the same
        // payload the `wire` op answers, no engine derivation (the
        // wrapper stores the station polyline behind a wire.create handle
        // for the sweep and re-runs the generalized battery itself).
        const evaluated = evaluateWire(input.spine);
        if (!evaluated.ok) {
          return fail(
            kernelError(KERNEL_ERROR_CODES.invalidProfile, evaluated.message),
          );
        }
        const polyline = evaluated.wire.polyline;
        const placement = placementOf(input.placement, "sweepWire");
        if (!placement.ok) return fail(placement.error);
        const loop = profileSegmentsOf(input.loop, "sweepWire");
        if (!loop.ok) return fail(loop.error);
        const stored = sendCommand(KERNEL_ERROR_CODES.invalidProfile, {
          op: "wire.create",
          args: { points: polyline },
        });
        if (!stored.ok) return fail(stored.error);
        const swept = sendCommand(
          KERNEL_ERROR_CODES.invalidProfile,
          {
            op: "sweep.sweepWire",
            args: {
              wire: stored.value.wire,
              loop: loop.value,
              placement: placement.value,
            },
          },
          SWEEP_WIRE_SPINE_RULES,
        );
        // The stored spine is consumed either way (the wire handle space
        // is separate from the solids'; dispose never fails).
        void runSpringrepCommand(runtime, {
          op: "wire.dispose",
          args: { wire: stored.value.wire },
        });
        if (!swept.ok) return fail(swept.error);
        return solidFrom(swept);
      });
    },

    intersectionCurve(input: IntersectionCurveInput): KernelResult<KernelWire> {
      void input;
      return fail(
        declined(
          "intersectionCurve",
          "the intersectionCurve capability is false; it lands with a later sub-phase of the SpringRep integration.",
        ),
      );
    },

    helixSweep(input: HelixSweepInput): KernelResult<KernelSolid> {
      return run("helixSweep", KERNEL_ERROR_CODES.invalidHelix, () => {
        // The Phase 40 battery before any wire traffic: the placement,
        // then the spine — a strictly positive radius (the length class,
        // the shared validator's ruling), a non-negative pitch
        // (handedness carries the direction), a strictly positive turn
        // count under the shared magnitude cap (allocation grows linearly
        // in turns), the start angle (a spine field: its non-finite
        // magnitude is the spine battery's own invalid-helix) — with the
        // contract's codes (spine degeneracy → invalid-helix, radius
        // dimensions → invalid-length). The shared battery
        // (`helixSweepProblem` below) then rules the axis reach
        // pre-wire; the wrapper's own screw rules (coil overlap, the
        // touching-axis reach SpringRep refuses) surface through
        // HELIX_WIRE_RULES.
        const placement = placementOf(input.placement, "helixSweep");
        if (!placement.ok) return fail(placement.error);
        let radiusMm: number;
        try {
          radiusMm = valueIn(input.spine.radius, "mm");
        } catch {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidLength,
              "helixSweep rejected the spine: its radius magnitude is not a finite number.",
            ),
          );
        }
        // The shared validator's ruling (helix-geometry.ts): a non-positive
        // radius is the length class (a dimension refusal, like any other
        // size), not spine degeneracy — the invalid-helix code stays for
        // the spine-shape refusals below.
        if (!(radiusMm > 0)) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidLength,
              `helixSweep rejected the spine radius ${String(radiusMm)} mm: it must be strictly positive.`,
            ),
          );
        }
        let pitchMm: number;
        try {
          pitchMm = valueIn(input.spine.pitch, "mm");
        } catch {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidHelix,
              "helixSweep rejected the spine: its pitch magnitude is not a finite number.",
            ),
          );
        }
        if (!(pitchMm >= 0)) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidHelix,
              `helixSweep rejected the spine pitch ${String(pitchMm)} mm: it must be non-negative — handedness carries the direction.`,
            ),
          );
        }
        if (!Number.isFinite(input.spine.turns) || input.spine.turns <= 0) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidHelix,
              `helixSweep rejected the spine turns ${String(input.spine.turns)}: they must be a finite, strictly positive count (fractional turns are legal).`,
            ),
          );
        }
        // The magnitude cap mirrors the wrapper battery's MAX_HELIX_TURNS
        // (`native/src/commands/sweeps.rs`): node and column allocation
        // grows linearly in turns, and a seven-digit count saturates to a
        // ~34 GB collect on the wasm32 target.
        if (input.spine.turns > SPRINGREP_MAX_HELIX_TURNS) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidHelix,
              `helixSweep rejected the spine turns ${String(input.spine.turns)}: they exceed the cap ${String(SPRINGREP_MAX_HELIX_TURNS)} (allocation grows linearly in turns; the wrapper battery refuses the same count).`,
            ),
          );
        }
        // The shared validator's ruling: the start angle is a spine field,
        // so a non-finite magnitude is the spine battery's own code, not
        // the rotation class (no placement is involved yet).
        let startAngle: number;
        try {
          startAngle = valueIn(input.spine.startAngle, "rad");
        } catch {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidHelix,
              "helixSweep rejected the spine start angle: its magnitude is not a finite number.",
            ),
          );
        }
        let taperMm = 0;
        if (input.spine.taper !== undefined) {
          try {
            taperMm = valueIn(input.spine.taper, "mm");
          } catch {
            return fail(
              kernelError(
                KERNEL_ERROR_CODES.invalidHelix,
                "helixSweep rejected the spine taper: its magnitude is not a finite number.",
              ),
            );
          }
        }
        // Honesty boundary: SpringRep's screw sweep is a PURE screw motion
        // (rise + handedness, no radius growth) — a taper other than 0
        // declines rather than sweep a different solid.
        if (taperMm !== 0) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.unsupportedOperation,
              `helixSweep declined the tapered spine (${String(taperMm)} mm total radius change): SpringRep's screw sweep is a pure screw motion with no radius growth, so a taper would sweep a different solid.`,
            ),
          );
        }
        if (pitchMm === 0 && taperMm === 0) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidHelix,
              "helixSweep rejected a zero-pitch, zero-taper spine: it is a circle, not a helix — revolve or sweep it instead.",
            ),
          );
        }
        // The shared battery pre-wire, exactly as the OCCT and fake
        // adapters run it: the meridian loop's axis rule (material on one
        // side only — a loop entirely beyond the axis is the same
        // crossing class) is refused HERE, before any wire traffic, with
        // the battery's own structured code. Touching stays legal to this
        // check (≥ −1e-9) and is then refused by the engine — the
        // registered `axisTouchingBuilds: false` outcome is unchanged.
        const spine: CanonicalHelixSpine = {
          radiusMm,
          pitchMm,
          turns: input.spine.turns,
          handedness: input.spine.handedness,
          startAngleRad: startAngle,
          taperMm,
        };
        // The adapter's profile magnitude battery (`profileSegmentsOf` —
        // the ellipse-family radii and aspect-ratio ceiling among them)
        // rules BEFORE the shared battery: `helixSweepProblem` tessellates
        // the loop, and an extreme aspect ratio's unbounded chord divisions
        // would hang the host thread before the structured refusal could
        // answer — the very wasm32 saturation
        // {@link SPRINGREP_PROFILE_MAX_ASPECT_RATIO} exists to pre-wire.
        const loop = profileSegmentsOf(input.loop, "helixSweep");
        if (!loop.ok) return fail(loop.error);
        const problem = helixSweepProblem(input.loop, spine);
        if (problem !== null) {
          return fail(
            kernelError(problem.code, `helixSweep ${problem.message}.`),
          );
        }
        const built = sendCommand(
          KERNEL_ERROR_CODES.invalidProfile,
          {
            op: "sweep.helix",
            args: {
              loop: loop.value,
              spine: {
                radius: radiusMm,
                pitch: pitchMm,
                turns: input.spine.turns,
                handedness: input.spine.handedness,
                startAngle,
              },
              placement: placement.value,
            },
          },
          HELIX_WIRE_RULES,
        );
        if (!built.ok) return fail(built.error);
        return solidFrom(built);
      });
    },

    loft(input: ProfileLoftInput): KernelResult<KernelSolid> {
      return run("loft", KERNEL_ERROR_CODES.invalidProfile, () => {
        if (input.sections.length < 2) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidOperands,
              `loft rejected ${String(input.sections.length)} section(s): at least 2 are required.`,
            ),
          );
        }
        const placement = placementOf(input.placement, "loft");
        if (!placement.ok) return fail(placement.error);
        const sections: {
          readonly loop: readonly SpringrepSegmentArgs[];
          readonly z: number;
        }[] = [];
        for (const section of input.sections) {
          let z: number;
          try {
            z = valueIn(section.z, "mm");
          } catch {
            return fail(
              kernelError(
                KERNEL_ERROR_CODES.invalidLength,
                "loft rejected a section station: its magnitude is not a finite number.",
              ),
            );
          }
          const loop = profileSegmentsOf(section.loop, "loft");
          if (!loop.ok) return fail(loop.error);
          sections.push({ loop: loop.value, z });
        }
        // The contract's loft IS the ruled vertex morph — the wrapper's
        // `ruled` defaults to true and this adapter never sends its
        // smooth-skinning extension. The collection battery (member
        // loops, station order, vertex correspondence) runs wrapper-side;
        // LOFT_WIRE_RULES maps each class to its contract code.
        const built = sendCommand(
          KERNEL_ERROR_CODES.invalidProfile,
          {
            op: "loft.solid",
            args: {
              sections,
              placement: placement.value,
              featureId: input.featureId,
            },
          },
          LOFT_WIRE_RULES,
        );
        if (!built.ok) return fail(built.error);
        if (input.sheet !== true) return solidFrom(built);
        // The loft's walls carry their segment's name alongside the
        // wrapper's `side` marker; the first/last section's caps are
        // `start`/`end` — the segment-named faces are exactly the open
        // ruled wall.
        return sheetFromSweptSides(
          built.value,
          "loft",
          KERNEL_ERROR_CODES.invalidProfile,
        );
      });
    },

    fillet(input: FilletInput): KernelResult<KernelSolid> {
      // The 2c blends: snapshot-ordinal edge addresses resolved
      // wrapper-side over the same walk `solid.topology` enumerates. The
      // adapter's battery (handle, radius, list shape) answers the
      // contract's SPECIFIC codes before any wire traffic; wire failures
      // refine through FILLET_WIRE_RULES (the stale-edge signature) with
      // every other SpringRep blend refusal landing on
      // `kernel/fillet-failed` — the family's code for "the algorithm
      // failed after validation passed" ("a blend that takes a whole
      // face", the not-yet-built blend variants, the numeric failures).
      return run("fillet", KERNEL_ERROR_CODES.filletFailed, () => {
        const targetId = closedSolidIdOf(input.target, "fillet");
        if (!targetId.ok) return fail(targetId.error);
        const radius = positiveLength(input.radius, "radius", "fillet");
        if (!radius.ok) return fail(radius.error);
        const edges = ordinalList(input.edges, "edge", "fillet");
        if (!edges.ok) return fail(edges.error);
        return solidFrom(
          sendCommand(
            KERNEL_ERROR_CODES.filletFailed,
            {
              op: "blend.fillet",
              args: {
                solid: targetId.value,
                edges: edges.value,
                radius: radius.value,
                featureId: input.featureId,
              },
            },
            FILLET_WIRE_RULES,
            KERNEL_ERROR_CODES.filletFailed,
          ),
        );
      });
    },

    chamfer(input: ChamferInput): KernelResult<KernelSolid> {
      // The fillet path's battery, verbatim, with the symmetric distance
      // in the radius's place (the 45° bevel cutting `distance` along
      // BOTH adjacent faces) and the chamfer's own stale-edge/failure
      // codes.
      return run("chamfer", KERNEL_ERROR_CODES.chamferFailed, () => {
        const targetId = closedSolidIdOf(input.target, "chamfer");
        if (!targetId.ok) return fail(targetId.error);
        const distance = positiveLength(input.distance, "distance", "chamfer");
        if (!distance.ok) return fail(distance.error);
        const edges = ordinalList(input.edges, "edge", "chamfer");
        if (!edges.ok) return fail(edges.error);
        return solidFrom(
          sendCommand(
            KERNEL_ERROR_CODES.chamferFailed,
            {
              op: "blend.chamfer",
              args: {
                solid: targetId.value,
                edges: edges.value,
                distance: distance.value,
                featureId: input.featureId,
              },
            },
            CHAMFER_WIRE_RULES,
            KERNEL_ERROR_CODES.chamferFailed,
          ),
        );
      });
    },

    shell(input: ShellInput): KernelResult<KernelSolid> {
      // The 2c edits: the OPEN hollow. The listed faces are the
      // openings; the walls grow inward to uniform thickness (the
      // wrapper's inward offset — the OCCT probe's
      // `MakeThickSolidByJoin` route). An empty face list is the
      // contract's `kernel/invalid-operands` (the closed hollow is
      // thicken's operation); a too-thick shell is SpringRep's own
      // structured failure refined to `kernel/shell-failed`.
      return run("shell", KERNEL_ERROR_CODES.shellFailed, () => {
        const targetId = closedSolidIdOf(input.target, "shell");
        if (!targetId.ok) return fail(targetId.error);
        const thickness = positiveLength(input.thickness, "thickness", "shell");
        if (!thickness.ok) return fail(thickness.error);
        const faces = ordinalList(input.faces, "face", "shell");
        if (!faces.ok) return fail(faces.error);
        return solidFrom(
          sendCommand(
            KERNEL_ERROR_CODES.shellFailed,
            {
              op: "edit.shell",
              args: {
                solid: targetId.value,
                faces: faces.value,
                thickness: thickness.value,
                featureId: input.featureId,
              },
            },
            SHELL_WIRE_RULES,
            KERNEL_ERROR_CODES.shellFailed,
          ),
        );
      });
    },

    thicken(input: ThickenInput): KernelResult<KernelSolid> {
      // The CLOSED hollow (no openings): the wrapper runs the same
      // inward offset with an empty open list — the cavity it builds as
      // one exact difference — and carries the contract's post-condition
      // itself: a zero-volume or unchanged-volume result answers
      // `kernel/invalid-result`, which the failure code below refines to
      // `kernel/thicken-failed`.
      return run("thicken", KERNEL_ERROR_CODES.thickenFailed, () => {
        const targetId = closedSolidIdOf(input.target, "thicken");
        if (!targetId.ok) return fail(targetId.error);
        const thickness = positiveLength(
          input.thickness,
          "thickness",
          "thicken",
        );
        if (!thickness.ok) return fail(thickness.error);
        return solidFrom(
          sendCommand(
            KERNEL_ERROR_CODES.thickenFailed,
            {
              op: "solid.thicken",
              args: {
                solid: targetId.value,
                thickness: thickness.value,
                featureId: input.featureId,
              },
            },
            [],
            KERNEL_ERROR_CODES.thickenFailed,
          ),
        );
      });
    },

    moveFace(input: MoveFaceInput): KernelResult<KernelSolid> {
      // The 2c local-face family: the swept-prism move. The adapter
      // validates the handle, the ordinal shape, the direction (the axis
      // discipline: non-zero finite → `kernel/invalid-rotation`) and the
      // signed distance (finite → `kernel/invalid-length`; ZERO is legal
      // input the wrapper refuses as the no-op). The wrapper resolves
      // the ordinal (a stale reference refines to
      // `kernel/faceop-face-unknown`), refuses a zero or
      // face-perpendicular displacement with `kernel/faceop-failed`
      // directly, and declines the oblique sheared prism and the
      // curved-face move on `kernel/unsupported` — surfaced verbatim as
      // `kernel/unsupported-operation` (the per-shape honesty: the
      // localFaceOps flag stays true, OCCT's deleteFace precedent).
      return run("moveFace", KERNEL_ERROR_CODES.faceOpFailed, () => {
        const targetId = closedSolidIdOf(input.target, "moveFace");
        if (!targetId.ok) return fail(targetId.error);
        const face = faceOrdinalOf(input.face, "moveFace");
        if (!face.ok) return fail(face.error);
        const direction = directionOf(
          input.direction,
          "moveFace",
          KERNEL_ERROR_CODES.invalidRotation,
        );
        if (!direction.ok) return fail(direction.error);
        let distance: number;
        try {
          distance = valueIn(input.distance, "mm");
        } catch {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidLength,
              "moveFace rejected the distance: its magnitude is not a finite number.",
            ),
          );
        }
        return solidFrom(
          sendCommand(
            KERNEL_ERROR_CODES.faceOpFailed,
            {
              op: "edit.moveFace",
              args: {
                solid: targetId.value,
                face: face.value,
                direction: direction.value,
                distance,
              },
            },
            FACE_OP_WIRE_RULES,
          ),
        );
      });
    },

    replaceFace(input: ReplaceFaceInput): KernelResult<KernelSolid> {
      // The datum-plane re-close (2c): the adapter validates the handle,
      // the ordinal shape, the plane origin (finite →
      // `kernel/invalid-length`) and normal (non-zero finite →
      // `kernel/invalid-rotation`, the direction discipline); the
      // wrapper runs its two regimes — a PARALLEL plane as the station
      // move through the moveFace machinery, an OBLIQUE plane as the
      // shrink-only half-space cut guarded on the replaced face's
      // region — and its no-op/refusal codes pass through the generic
      // mapping (`kernel/faceop-failed` directly, the curved-face
      // declines verbatim unsupported).
      return run("replaceFace", KERNEL_ERROR_CODES.faceOpFailed, () => {
        const targetId = closedSolidIdOf(input.target, "replaceFace");
        if (!targetId.ok) return fail(targetId.error);
        const face = faceOrdinalOf(input.face, "replaceFace");
        if (!face.ok) return fail(face.error);
        const origin: [number, number, number] = [0, 0, 0];
        const components: readonly (readonly [string, LengthValue])[] = [
          ["x", input.plane.origin.x],
          ["y", input.plane.origin.y],
          ["z", input.plane.origin.z],
        ];
        for (const [index, [component, value]] of components.entries()) {
          let mm: number;
          try {
            mm = valueIn(value, "mm");
          } catch {
            return fail(
              kernelError(
                KERNEL_ERROR_CODES.invalidLength,
                `replaceFace rejected the plane origin.${component}: its magnitude is not a finite number.`,
              ),
            );
          }
          origin[index] = mm;
        }
        const normal = directionOf(
          input.plane.normal,
          "replaceFace",
          KERNEL_ERROR_CODES.invalidRotation,
        );
        if (!normal.ok) return fail(normal.error);
        return solidFrom(
          sendCommand(
            KERNEL_ERROR_CODES.faceOpFailed,
            {
              op: "edit.replaceFace",
              args: {
                solid: targetId.value,
                face: face.value,
                plane: { origin, normal: normal.value },
              },
            },
            FACE_OP_WIRE_RULES,
          ),
        );
      });
    },

    deleteFace(input: DeleteFaceInput): KernelResult<KernelSolid> {
      // The contract's UNIVERSAL DECLINE (the OCCT discipline): the
      // ownership and ordinal checks run FIRST — a stale reference
      // surfaces as `kernel/faceop-face-unknown` even on a declined
      // call — and then the wrapper's own universal refusal surfaces
      // verbatim (`kernel/unsupported` → `kernel/unsupported-operation`,
      // the decline the contract pins on every kernel).
      return run("deleteFace", KERNEL_ERROR_CODES.faceOpFailed, () => {
        const targetId = solidIdOf(input.target, "deleteFace");
        if (!targetId.ok) return fail(targetId.error);
        const face = faceOrdinalOf(input.face, "deleteFace");
        if (!face.ok) return fail(face.error);
        const topology = sendCommand(KERNEL_ERROR_CODES.faceOpFailed, {
          op: "solid.topology",
          args: { solid: targetId.value },
        });
        if (!topology.ok) return fail(topology.error);
        if (
          !topology.value.faces.some((entry) => entry.ordinal === face.value)
        ) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.faceOpFaceUnknown,
              `deleteFace rejected face ordinal ${String(face.value)}: it addresses no face of the target's current topology snapshot (a stale reference resolved against an older regeneration, or an out-of-range ordinal).`,
            ),
          );
        }
        return solidFrom(
          sendCommand(
            KERNEL_ERROR_CODES.faceOpFailed,
            {
              op: "edit.deleteFace",
              args: {
                solid: targetId.value,
                face: face.value,
                heal: input.heal,
              },
            },
            FACE_OP_WIRE_RULES,
          ),
        );
      });
    },

    union(operands: readonly KernelSolid[]): KernelResult<KernelSolid> {
      return run("union", KERNEL_ERROR_CODES.invalidOperands, () => {
        if (operands.length < 2) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidOperands,
              `union rejected ${String(operands.length)} operand(s): at least 2 are required.`,
            ),
          );
        }
        // Booleans consume CLOSED SOLIDS only — a sheet operand declines
        // structurally (the closedSolidOf gate names the reason; the
        // wrapper itself would silently union the open shell).
        const ids: number[] = [];
        for (const operand of operands) {
          const id = closedSolidIdOf(operand, "union");
          if (!id.ok) return fail(id.error);
          ids.push(id.value);
        }
        return solidFrom(
          sendCommand(KERNEL_ERROR_CODES.invalidOperands, {
            op: "boolean.union",
            args: { operands: ids },
          }),
        );
      });
    },

    subtract(
      target: KernelSolid,
      tools: readonly KernelSolid[],
    ): KernelResult<KernelSolid> {
      return run("subtract", KERNEL_ERROR_CODES.invalidOperands, () => {
        const targetId = closedSolidIdOf(target, "subtract");
        if (!targetId.ok) return fail(targetId.error);
        if (tools.length < 1) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidOperands,
              "subtract rejected 0 tool(s): at least 1 is required.",
            ),
          );
        }
        const toolIds: number[] = [];
        for (const tool of tools) {
          const id = closedSolidIdOf(tool, "subtract");
          if (!id.ok) return fail(id.error);
          toolIds.push(id.value);
        }
        return solidFrom(
          sendCommand(KERNEL_ERROR_CODES.invalidOperands, {
            op: "boolean.difference",
            args: { target: targetId.value, tools: toolIds },
          }),
        );
      });
    },

    intersect(operands: readonly KernelSolid[]): KernelResult<KernelSolid> {
      return run("intersect", KERNEL_ERROR_CODES.invalidOperands, () => {
        if (operands.length < 2) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidOperands,
              `intersect rejected ${String(operands.length)} operand(s): at least 2 are required.`,
            ),
          );
        }
        const ids: number[] = [];
        for (const operand of operands) {
          const id = closedSolidIdOf(operand, "intersect");
          if (!id.ok) return fail(id.error);
          ids.push(id.value);
        }
        return solidFrom(
          sendCommand(KERNEL_ERROR_CODES.invalidOperands, {
            op: "boolean.intersection",
            args: { operands: ids },
          }),
        );
      });
    },

    transform(
      solid: KernelSolid,
      input: TransformInput,
    ): KernelResult<KernelSolid> {
      return run("transform", KERNEL_ERROR_CODES.invalidLength, () => {
        const payload = tag.unwrap(solid);
        if (payload === undefined || payload.id === null) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.solidNotOwned,
              "transform rejected a solid handle that this kernel instance did not create (or has already disposed).",
            ),
          );
        }
        // valueIn rejects non-finite magnitudes (normalized above); every
        // finite length, of any sign, is a legal translation component.
        const x = valueIn(input.x, "mm");
        const y = valueIn(input.y, "mm");
        const z = valueIn(input.z, "mm");
        // The optional axis-angle rotation: validated the placement way —
        // a finite angle (a non-finite magnitude surfaces here, not as a
        // boundary throw, so it keeps its rotation-class code), a
        // non-zero finite axis. The wrapper normalizes the axis.
        let rotation: SpringrepRotationArgs | undefined;
        if (input.rotation !== undefined) {
          let angleRad: number;
          try {
            angleRad = valueIn(input.rotation.angle, "rad");
          } catch {
            return fail(
              kernelError(
                KERNEL_ERROR_CODES.invalidRotation,
                "transform rejected the rotation: its angle magnitude is not a finite number.",
              ),
            );
          }
          const [ax, ay, az] = input.rotation.axis;
          if (
            !Number.isFinite(angleRad) ||
            !Number.isFinite(ax) ||
            !Number.isFinite(ay) ||
            !Number.isFinite(az) ||
            (ax === 0 && ay === 0 && az === 0)
          ) {
            return fail(
              kernelError(
                KERNEL_ERROR_CODES.invalidRotation,
                `transform rejected a rotation about [${String(ax)}, ${String(ay)}, ${String(az)}] by ${String(angleRad)} rad: the axis must be a non-zero finite vector and the angle a finite magnitude.`,
              ),
            );
          }
          rotation = { axis: [ax, ay, az], angle: angleRad };
        }
        // The optional uniform scale about the world origin (the
        // contract's Phase 41 semantics: non-positive or non-finite
        // rejects; exactly 1 or absent is the identity scale).
        if (
          input.scale !== undefined &&
          (!(input.scale > 0) || !Number.isFinite(input.scale))
        ) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidLength,
              `transform rejected the scale factor ${String(input.scale)}: it must be a finite, strictly positive number.`,
            ),
          );
        }
        // The transform preserves the body kind — a sheet operand (the
        // payload resolution above allows one) must stay a sheet, or the
        // measure/boolean gates would answer about the wrong body.
        return solidFrom(
          sendCommand(KERNEL_ERROR_CODES.invalidLength, {
            op: "solid.transform",
            args: {
              solid: payload.id,
              x,
              y,
              z,
              rotation,
              scale: input.scale,
            },
          }),
          payload.sheet,
        );
      });
    },

    mirror(solid: KernelSolid, input: MirrorInput): KernelResult<KernelSolid> {
      return run("mirror", KERNEL_ERROR_CODES.invalidLength, () => {
        const payload = tag.unwrap(solid);
        if (payload === undefined || payload.id === null) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.solidNotOwned,
              "mirror rejected a solid handle that this kernel instance did not create (or has already disposed).",
            ),
          );
        }
        // Every finite offset is a legal plane position (zero and
        // negative included); valueIn's non-finite rejection normalizes
        // into the shared invalid-length failure above.
        const offset = valueIn(input.offset, "mm");
        // The mirror preserves the body kind like the transform: the
        // result keeps the operand's sheet flag.
        return solidFrom(
          sendCommand(KERNEL_ERROR_CODES.invalidLength, {
            op: "solid.mirror",
            args: { solid: payload.id, axis: input.axis, offset },
          }),
          payload.sheet,
        );
      });
    },

    section(input: SectionInput): KernelResult<SectionResult> {
      // The 2c section: the wrapper's half-space cut — one engine boolean
      // yields the kept solid AND the cross-section face's exact
      // area/centroid. The adapter validates the handle, the plane
      // origin (finite → `kernel/invalid-length`) and normal (non-zero
      // finite → `kernel/invalid-length`, the contract's section
      // taxonomy); a plane that misses or grazes answers the wrapper's
      // `kernel/section-empty`, which passes through directly.
      return run("section", KERNEL_ERROR_CODES.invalidLength, () => {
        const targetId = closedSolidIdOf(input.target, "section");
        if (!targetId.ok) return fail(targetId.error);
        const origin: [number, number, number] = [0, 0, 0];
        const components: readonly (readonly [string, LengthValue])[] = [
          ["x", input.origin[0]],
          ["y", input.origin[1]],
          ["z", input.origin[2]],
        ];
        for (const [index, [component, value]] of components.entries()) {
          let mm: number;
          try {
            mm = valueIn(value, "mm");
          } catch {
            return fail(
              kernelError(
                KERNEL_ERROR_CODES.invalidLength,
                `section rejected the plane origin.${component}: its magnitude is not a finite number.`,
              ),
            );
          }
          origin[index] = mm;
        }
        const normal = directionOf(
          input.normal,
          "section",
          KERNEL_ERROR_CODES.invalidLength,
        );
        if (!normal.ok) return fail(normal.error);
        const built = sendCommand(KERNEL_ERROR_CODES.invalidLength, {
          op: "section",
          args: {
            target: targetId.value,
            origin,
            normal: normal.value,
            keepSide: input.keepSide,
          },
        });
        if (!built.ok) return fail(built.error);
        return ok({
          solid: wrapSolid(built.value.solid),
          section: {
            areaMm2: built.value.section.areaMm2,
            centroidMm: built.value.section.centroidMm,
          },
        });
      });
    },

    drawingView(input: DrawingViewInput): KernelResult<DrawingViewGeometry> {
      // The 2e drawing view: the wrapper's exact hidden-line projection
      // (`draw.hiddenLines`) reshaped into the contract's
      // {@link DrawingViewGeometry}. The direction battery runs HERE with
      // the OCCT adapter's codes and parallel threshold BEFORE any wire
      // traffic (the wrapper re-runs it under its own input-class code);
      // `up` is ALWAYS sent — the contract makes the hint mandatory, and
      // the wrapper's absent-up derivation is an extension this adapter
      // never uses; the sheet target declines through the closed-solid
      // gate. The wrapper answers chains in view-plane model millimetres
      // over the contract's published `viewBasis` derivation plus the
      // `{min2, max2}` bounds (null for the strokeless empty solid), and
      // the reshape below is purely structural — the fidelity marker
      // `fidelity: "hlr-exact"` is the adapter's contract-level job, the
      // wrapper's result carries no fidelity field.
      return run("drawingView", KERNEL_ERROR_CODES.invalidOperands, () => {
        const eyeLength = Math.sqrt(
          input.eye[0] ** 2 + input.eye[1] ** 2 + input.eye[2] ** 2,
        );
        if (!(eyeLength > 0)) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidOperands,
              "drawingView rejected a zero-length eye direction.",
            ),
          );
        }
        const eyeUnit: readonly [number, number, number] = [
          input.eye[0] / eyeLength,
          input.eye[1] / eyeLength,
          input.eye[2] / eyeLength,
        ];
        const upLength = Math.sqrt(
          input.up[0] ** 2 + input.up[1] ** 2 + input.up[2] ** 2,
        );
        if (!(upLength > 0)) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidOperands,
              "drawingView rejected a zero-length up hint.",
            ),
          );
        }
        const eyeDotUp =
          eyeUnit[0] * input.up[0] +
          eyeUnit[1] * input.up[1] +
          eyeUnit[2] * input.up[2];
        if (Math.abs(eyeDotUp) / upLength > 1 - 1e-9) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidOperands,
              "drawingView rejected an up hint parallel to the eye direction (no view plane).",
            ),
          );
        }
        const targetId = closedSolidIdOf(input.target, "drawingView");
        if (!targetId.ok) return fail(targetId.error);
        const drawn = sendCommand(KERNEL_ERROR_CODES.invalidOperands, {
          op: "draw.hiddenLines",
          args: {
            solid: targetId.value,
            eye: [input.eye[0], input.eye[1], input.eye[2]],
            up: [input.up[0], input.up[1], input.up[2]],
          },
        });
        if (!drawn.ok) return fail(drawn.error);
        const wireBounds = drawn.value.bounds;
        return ok({
          fidelity: "hlr-exact",
          visible: drawn.value.visible,
          hidden: drawn.value.hidden,
          bounds:
            wireBounds === null
              ? null
              : {
                  minU: wireBounds.min2[0],
                  maxU: wireBounds.max2[0],
                  minV: wireBounds.min2[1],
                  maxV: wireBounds.max2[1],
                },
        });
      });
    },

    importStep(
      bytes: Uint8Array,
    ): ParseResult<ImportedStepModel, StepImportError> {
      // The 2e STEP import: the OCCT twin's method shape over the
      // wrapper's `step.read`. The byte gates and the wire-verdict
      // classification are `./springrep-step`'s (its module doc carries
      // the taxonomy); no feature is passed, so a foreign file's faces
      // are named after the wrapper's deterministic default (`step.read`
      // as the feature) and an own-file round trip keeps every name. The
      // wrapper's `unioned` umbrella body is disposed when it is not
      // itself one of the imported pieces: its contract is that the
      // union IS the single piece when one survived (the union and the
      // piece share the handle) and a FRESH handle otherwise — keeping
      // the fresh one would leak an unused arena id, disposing the
      // shared one would kill the imported solid.
      try {
        const classified = classifyStepBytes(bytes);
        if (!classified.ok) return fail(classified.error);
        // The raw wire round trip (not the refining sendCommand): the
        // import taxonomy classifies the WRAPPER's own verdict codes, so
        // the response goes through `./springrep-step`'s mapper verbatim.
        const read = runSpringrepCommand(runtime, {
          op: "step.read",
          args: { text: classified.value },
        });
        if (!read.ok) {
          return fail(stepImportErrorFromWire(read, bytes));
        }
        const solids = read.result.solids.map((entry): ImportedStepSolid => ({
          solid: wrapSolid(entry.solid),
          origin: "imported-step",
        }));
        if (
          !read.result.solids.some(
            (entry) => entry.solid === read.result.unioned,
          )
        ) {
          disposeSolid(read.result.unioned);
        }
        return ok({ solids });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return fail({
          code: STEP_IMPORT_ERROR_CODES.kernelFailure,
          message: `STEP import failed inside the SpringRep boundary: ${detail}`,
          input: bytes,
        });
      }
    },

    exportStep(
      solids: readonly KernelSolid[],
      options?: StepExportOptions,
    ): ParseResult<Uint8Array, StepExportError | KernelError> {
      // The 2e STEP export: the OCCT twin's method shape over the
      // wrapper's `step.write`. The empty-list gate and the settings
      // battery are `./springrep-step`'s; ownership resolves first (the
      // universal `kernel/solid-not-owned` KernelError). The wrapper
      // refuses a SHEET operand with SpringRep's own structured refusal —
      // surfaced verbatim as the kernel-level `kernel/unsupported-operation`
      // half of the result union, never re-coded into the export taxonomy
      // (the message is SpringRep's, "… is a sheet …"). The fixed writer
      // emits no clock and no process-global counter, so the text it
      // answers encodes to deterministic bytes with nothing to
      // neutralize.
      try {
        if (solids.length === 0) {
          return fail({
            code: STEP_EXPORT_ERROR_CODES.empty,
            message:
              "The export received zero solids; there is no geometry to export.",
            input: null,
          });
        }
        const validated = parseStepExportOptions(options);
        if (!validated.ok) return fail(validated.error);
        const ids: number[] = [];
        for (const solid of solids) {
          const id = solidIdOf(solid, "exportStep");
          if (!id.ok) return fail(id.error);
          ids.push(id.value);
        }
        const written = runSpringrepCommand(runtime, {
          op: "step.write",
          args: { solids: ids, name: SPRINGREP_STEP_PART_NAME },
        });
        if (!written.ok) {
          // The wire failure is kernel-level, not a step-export taxonomy
          // verdict, so it stays a KernelError: the ownership net
          // (unreachable after the loop above), a SHEET operand's
          // SpringRep refusal ("… is a sheet …" under the wrapper's
          // `kernel/unsupported`), any engine failure — each surfaces
          // through the adapter's refinement with the wrapper's message
          // verbatim.
          return fail(
            refineWireError(KERNEL_ERROR_CODES.invalidOperands, written),
          );
        }
        return ok(new TextEncoder().encode(written.result.text));
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return fail({
          code: STEP_EXPORT_ERROR_CODES.kernelFailure,
          message: `STEP export failed inside the SpringRep boundary: ${detail}`,
          input: null,
        });
      }
    },

    topologySnapshot(
      solid: KernelSolid,
      options: SpringrepTopologySnapshotOptions,
    ): KernelResult<TopologySnapshot> {
      // The 2d extension: the wrapper's `solid.topology` enumeration plus
      // the body's centre of mass, assembled into the kernel-neutral
      // snapshot by `./springrep-topology` (the schema conventions and the
      // two documented omissions live in its module doc). The adapter's
      // battery runs the ownership/sheet/regeneration checks with the
      // contract's SPECIFIC codes before any wire traffic; the assembler
      // itself is total, so the only failures are the structured ones.
      return run("topologySnapshot", KERNEL_ERROR_CODES.invalidOperands, () => {
        const payload = tag.unwrap(solid);
        if (payload === undefined || payload.id === null) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.solidNotOwned,
              "topologySnapshot rejected a solid handle that this kernel instance did not create (or has already disposed).",
            ),
          );
        }
        if (payload.sheet) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.unsupportedOperation,
              "topologySnapshot declined a sheet body: the snapshot's dual-anchored geometry needs the body's centre of mass, and an open shell carries no mass for measure.massProperties to report (measure its area and bounds instead).",
            ),
          );
        }
        if (
          !Number.isInteger(options.regeneration) ||
          options.regeneration < 0
        ) {
          return fail(
            kernelError(
              KERNEL_ERROR_CODES.invalidOperands,
              `topologySnapshot rejected regeneration ${String(options.regeneration)}: it must be a non-negative integer (the generation the snapshot stands at).`,
            ),
          );
        }
        const topology = sendCommand(KERNEL_ERROR_CODES.solidNotOwned, {
          op: "solid.topology",
          args: { solid: payload.id },
        });
        if (!topology.ok) return fail(topology.error);
        const mass = sendCommand(KERNEL_ERROR_CODES.solidNotOwned, {
          op: "measure.massProperties",
          args: { solid: payload.id },
        });
        if (!mass.ok) return fail(mass.error);
        return ok(
          springrepSnapshot(topology.value, mass.value.centre, {
            bodyId: options.bodyId,
            regeneration: options.regeneration,
          }),
        );
      });
    },

    bounds(solid: KernelSolid): KernelResult<KernelBounds> {
      const id = solidIdOf(solid, "bounds");
      if (!id.ok) return fail(id.error);
      const measured = sendCommand(KERNEL_ERROR_CODES.solidNotOwned, {
        op: "measure.bounds",
        args: { solid: id.value },
      });
      if (!measured.ok) return fail(measured.error);
      return ok({ min: measured.value.min, max: measured.value.max });
    },

    volume(solid: KernelSolid): KernelResult<number> {
      const payload = tag.unwrap(solid);
      if (payload === undefined || payload.id === null) {
        return fail(
          kernelError(
            KERNEL_ERROR_CODES.solidNotOwned,
            "volume rejected a solid handle that this kernel instance did not create (or has already disposed).",
          ),
        );
      }
      // Phase 48 sheet discipline: an open shell bounds no material — the
      // wrapper's measure would answer a divergence-form number for one
      // (probed: `-0`), so the measurement declines structurally instead.
      if (payload.sheet) {
        return fail(
          kernelError(
            KERNEL_ERROR_CODES.unsupportedOperation,
            "volume declined a sheet body: an open shell bounds no material — measure its area, or thicken it into a solid first.",
          ),
        );
      }
      const measured = sendCommand(KERNEL_ERROR_CODES.solidNotOwned, {
        op: "measure.volume",
        args: { solid: payload.id },
      });
      if (!measured.ok) return fail(measured.error);
      return ok(measured.value.value);
    },

    area(solid: KernelSolid): KernelResult<number> {
      const id = solidIdOf(solid, "area");
      if (!id.ok) return fail(id.error);
      const measured = sendCommand(KERNEL_ERROR_CODES.solidNotOwned, {
        op: "measure.area",
        args: { solid: id.value },
      });
      if (!measured.ok) return fail(measured.error);
      return ok(measured.value.value);
    },

    tessellate(solid: KernelSolid): KernelResult<Tessellation> {
      const id = solidIdOf(solid, "tessellate");
      if (!id.ok) return fail(id.error);
      const mesh = sendCommand(KERNEL_ERROR_CODES.solidNotOwned, {
        op: "solid.tessellate",
        args: {
          solid: id.value,
          linear: SPRINGREP_TESSELLATE_LINEAR_MM,
          angular: SPRINGREP_TESSELLATE_ANGULAR_RAD,
        },
      });
      if (!mesh.ok) return fail(mesh.error);
      return ok({
        positions: mesh.value.positions,
        indices: mesh.value.indices,
      });
    },

    dispose(solid: KernelSolid): void {
      const payload = tag.unwrap(solid);
      if (payload === undefined || payload.id === null) return;
      // The wrapper's solid.dispose never fails (an unknown handle
      // answers ok all the same) and its result carries nothing to
      // consume — the locally-nulled payload is what keeps this
      // handle's later reads honest (`kernel/solid-not-owned`).
      void runSpringrepCommand(runtime, {
        op: "solid.dispose",
        args: { solid: payload.id },
      });
      payload.id = null;
    },
  };
}

/**
 * Creates a fresh SpringRep kernel over the NODE runtime artifacts
 * (loading and instantiating the wasm on first call). The canonical
 * Node/vitest entry; a browser caller pins the committed web artifacts
 * with its bundler's `?url` import and composes
 * `springrepKernelFromRuntime(await springrepRuntimeFromWebUrl(wasmUrl))`.
 */
export async function createSpringrepKernel(): Promise<SpringrepKernel> {
  const runtime = await createSpringrepNodeRuntime();
  return springrepKernelFromRuntime(runtime);
}
