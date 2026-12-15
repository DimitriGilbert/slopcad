/**
 * The typed command layer over the `springrep-wasm` JSON protocol — the
 * TypeScript mirror of `native/README.md`'s op inventory ("Command
 * protocol"): one discriminated command union (one variant per op, args
 * typed), one result type per op, the wire error shape, and the
 * JSON round-trip helpers. Canonical units over the wire everywhere —
 * lengths in millimetres, angles in radians, dimensionless vectors as
 * finite arrays — the contract's `LengthValue`/`AngleValue` canonicalize
 * in the kernel adapter before a command is built, never here.
 *
 * ## Response parsing (the validated boundary)
 *
 * {@link runSpringrepCommand} is the synchronous core: it serializes one
 * command, calls the runtime's `execute` seam, and validates the answer
 * with `unknown` + guards — the response envelope (`ok` / `result` /
 * `error{code,message}`), every error code against the wire code family,
 * and every op's result payload against its shape (the same shapes
 * `native/README.md` pins, validated per field). It NEVER throws for
 * kernel-level failures — the wrapper answers those on the wire — and it
 * never throws for transport-level anomalies either: an unparseable
 * answer, a shape-violating payload, or a throw out of the WASM seam all
 * surface as the structured `kernel/numerical` wire-error shape (the
 * wrapper's own unexpected-internal-state code), with the detail carried
 * verbatim. The boundary is therefore total for everything short of a
 * trap: on wasm32 `panic = "abort"` lowers to an unreachable instruction
 * the host CATCHES as a `WebAssembly.RuntimeError`, which the catch above
 * answers as the structured `kernel/numerical` transport failure — but
 * because the wrapper's `dispatch` runs inside the arena's
 * `with_borrow_mut`, the trap leaves the `RefCell` borrow flag set, and
 * every subsequent command on the memoized runtime fails identically with
 * `kernel/numerical` until the runtime is discarded: the message text
 * carries the RuntimeError's signature, but no programmatic signal or
 * recovery exists ({@link springrepVersion}, whose build-pinned constant
 * has no error shape to answer with, still throws a descriptive `Error`
 * on a corrupted instance).
 *
 * {@link executeSpringrepCommand} is the async form — the same round trip
 * resolved into a `Promise`. The kernel contract's methods are
 * synchronous (they answer `KernelResult` directly), so the kernel closes
 * over the sync core; the async form is the transport-facing API that
 * stays stable if the runtime is later proxied through a worker.
 *
 * ## Ops this layer types but Phase 2a's kernel does not call
 *
 * The command union mirrors the wrapper's WHOLE dispatch table (the
 * adapter's honesty discipline: the wire vocabulary exists completely,
 * while `SPRINGREP_KERNEL_CAPABILITIES` declares only what the kernel
 * implements — the sweep/blend/edit/sheet/STEP families are typed here
 * now and consumed by their landing sub-phases).
 */

import {
  SPRINGREP_RUNTIME_BRAND,
  type SpringrepRuntime,
} from "./springrep-runtime";

// ---------------------------------------------------------------------------
// The wire error shape
// ---------------------------------------------------------------------------

/**
 * The stable error codes the wrapper puts on the wire (`native/src/
 * error.rs`, `codes`). The adapter refines these into the contract's
 * specific codes per op — the refinement lives in the kernel module.
 */
export const SPRINGREP_WIRE_CODES = [
  "kernel/invalid-request",
  "kernel/invalid-input",
  "kernel/unsupported",
  "kernel/numerical",
  "kernel/invalid-result",
  "kernel/canceled",
  "kernel/faceop-failed",
  "kernel/section-empty",
  "kernel/bounds-empty",
  "kernel/step-empty",
  "kernel/arena-exhausted",
] as const;

/** One of the wrapper's stable `kernel/*` wire codes. */
export type SpringrepWireCode = (typeof SPRINGREP_WIRE_CODES)[number];

/**
 * The failure half of the wire protocol: the envelope's `ok: false` plus
 * the error object's code and verbatim detail, flattened into one shape so
 * the response union discriminates on `ok` directly.
 */
export interface SpringrepWireError {
  readonly ok: false;
  readonly code: SpringrepWireCode;
  readonly message: string;
}

// ---------------------------------------------------------------------------
// Shared argument vocabulary (canonical mm / rad)
// ---------------------------------------------------------------------------

/** A 2D point or vector over the wire. */
export type SpringrepVec2 = readonly [number, number];

/** A 3D point or vector over the wire. */
export type SpringrepVec3 = readonly [number, number, number];

/** The wire form of the contract's `RotationInput`: axis + radians. */
export interface SpringrepRotationArgs {
  readonly axis: SpringrepVec3;
  readonly angle: number;
}

/** The wire form of the contract's `TranslationInput`, in millimetres. */
export interface SpringrepTranslationArgs {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * The wire form of the contract's `ProfilePlacementInput`: the rotation
 * about the world origin applies FIRST, then the translation.
 */
export interface SpringrepPlacementArgs {
  readonly rotation: SpringrepRotationArgs;
  readonly translation: SpringrepTranslationArgs;
}

/** The optional producing-feature name every named op accepts. */
export interface SpringrepFeatureArgs {
  readonly featureId?: string;
}

/** One closed profile boundary segment (the contract's segment shapes). */
export type SpringrepSegmentArgs =
  | {
      readonly kind: "line";
      readonly start: SpringrepVec2;
      readonly end: SpringrepVec2;
    }
  | {
      readonly kind: "arc";
      readonly center: SpringrepVec2;
      readonly radius: number;
      readonly startAngle: number;
      readonly endAngle: number;
    }
  | {
      readonly kind: "circle";
      readonly center: SpringrepVec2;
      readonly radius: number;
    }
  | {
      readonly kind: "ellipse";
      readonly center: SpringrepVec2;
      readonly radiusX: number;
      readonly radiusY: number;
      readonly rotation: number;
    }
  | {
      readonly kind: "ellipticalArc";
      readonly center: SpringrepVec2;
      readonly radiusX: number;
      readonly radiusY: number;
      readonly rotation: number;
      readonly startAngle: number;
      readonly endAngle: number;
    }
  | {
      readonly kind: "spline";
      readonly flavor: "control" | "interpolated";
      readonly points: readonly SpringrepVec2[];
    };

/**
 * The profile carrier of every profile op: `loop` (one closed loop) or
 * `loops` (FIRST loop outer, the rest holes). Exactly one of the two keys
 * — the wrapper answers `kernel/invalid-request` when neither or both are
 * present.
 */
export interface SpringrepProfileCarrierArgs {
  readonly loop?: readonly SpringrepSegmentArgs[];
  readonly loops?: readonly (readonly SpringrepSegmentArgs[])[];
}

/**
 * One segment of the planar-XZ `sweep.path` chain (the contract's
 * `SweepPathSegmentInput`): 2D `(x, z)` millimetres, arcs carrying the
 * SIGNED sweep `endAngle − startAngle`.
 */
export type SpringrepPathSegmentArgs =
  | {
      readonly kind: "line";
      readonly start: SpringrepVec2;
      readonly end: SpringrepVec2;
    }
  | {
      readonly kind: "arc";
      readonly center: SpringrepVec2;
      readonly radius: number;
      readonly startAngle: number;
      readonly endAngle: number;
    };

/** The analytic helix spine of `sweep.helix` (the contract's shapes). */
export interface SpringrepHelixSpineArgs {
  readonly radius: number;
  readonly pitch: number;
  readonly turns: number;
  readonly handedness: 1 | -1;
  readonly startAngle: number;
  readonly taper?: number;
}

// ---------------------------------------------------------------------------
// Result payload shapes
// ---------------------------------------------------------------------------

/** The uniform answer of every solid-producing op (handle + face count). */
export interface SpringrepSolidProduced {
  readonly solid: number;
  readonly faces: number;
}

/** The single-number answer of `measure.volume` and `measure.area`. */
export interface SpringrepScalar {
  readonly value: number;
}

/** An axis-aligned bounds pair in millimetres. */
export interface SpringrepBounds {
  readonly min: SpringrepVec3;
  readonly max: SpringrepVec3;
}

/** `measure.massProperties`: unit-density volume, centre, centre inertia. */
export interface SpringrepMassProperties {
  readonly volume: number;
  readonly centre: SpringrepVec3;
  /** Row-major 3×3, carried about the centre (see `native/README.md`). */
  readonly inertia: readonly (readonly [number, number, number])[];
}

/** One projected drawing chain: sheet-plane `(u, v)` millimetres. */
export type SpringrepChain = readonly SpringrepVec2[];

/** `draw.hiddenLines`: visible and hidden chains plus the sheet bounds. */
export interface SpringrepHiddenLines {
  readonly visible: readonly SpringrepChain[];
  readonly hidden: readonly SpringrepChain[];
  /** `null` when the drawing has no strokes (the empty solid). */
  readonly bounds: {
    readonly min2: SpringrepVec2;
    readonly max2: SpringrepVec2;
  } | null;
}

/** `solid.tessellate`: flat position and triangle-index arrays. */
export interface SpringrepTessellation {
  readonly positions: readonly number[];
  readonly indices: readonly number[];
}

/** `solid.faceCount`: the stored solid's face count. */
export interface SpringrepFaceCount {
  readonly faces: number;
}

/** The empty result of `solid.dispose` / `wire.dispose`. */
export type SpringrepUnitResult = Record<string, never>;

/** One face of the `solid.topology` snapshot. */
export interface SpringrepTopologyFace {
  readonly ordinal: number;
  readonly names: readonly string[];
  readonly area: number;
  readonly centroid: SpringrepVec3;
}

/** One edge of the `solid.topology` snapshot. */
export interface SpringrepTopologyEdge {
  readonly ordinal: number;
  readonly length: number;
  /** The using faces in coedge order (a seam repeats, a pole lists one). */
  readonly faces: readonly number[];
  /**
   * The sorted, deduplicated ordinals of the edge's end vertices (one at a
   * closed circular edge) — the adjacency the identity layer derives vertex
   * names and edge tie-break keys from.
   */
  readonly vertices: readonly number[];
}

/** One vertex of the `solid.topology` snapshot. */
export interface SpringrepTopologyVertex {
  readonly ordinal: number;
  readonly position: SpringrepVec3;
}

/** `solid.topology`: the whole snapshot enumeration. */
export interface SpringrepTopology {
  readonly faces: readonly SpringrepTopologyFace[];
  readonly edges: readonly SpringrepTopologyEdge[];
  readonly vertices: readonly SpringrepTopologyVertex[];
}

/** The cross-section face's measurements the `section` op adds. */
export interface SpringrepSectionMeasure {
  readonly areaMm2: number;
  readonly centroidMm: SpringrepVec3;
}

/** `section`: the uniform solid-producing shape plus the section measure. */
export interface SpringrepSectionProduced {
  readonly solid: number;
  readonly faces: number;
  readonly section: SpringrepSectionMeasure;
}

/** `wire.create`: the stored polyline answer (the contract's `KernelWire`). */
export interface SpringrepWireCreated {
  readonly wire: number;
  readonly polyline: readonly SpringrepVec3[];
  readonly chains: readonly (readonly SpringrepVec3[])[];
  readonly length: number;
  readonly bounds: SpringrepBounds;
}

/** `step.write`: the STEP file text. */
export interface SpringrepStepWritten {
  readonly text: string;
}

/** One placed solid of a `step.read` answer. */
export interface SpringrepStepReadSolid {
  readonly solid: number;
  readonly faces: number;
  readonly healed: boolean;
}

/** `step.read`: the placed solids, the verbatim rejections, the union. */
export interface SpringrepStepRead {
  readonly solids: readonly SpringrepStepReadSolid[];
  readonly rejected: readonly string[];
  readonly unioned: number;
}

/** The `version()` export's build report. */
export interface SpringrepVersionReport {
  readonly springrep: string;
  readonly wrapper: string;
}

// ---------------------------------------------------------------------------
// The command table — the wrapper's whole dispatch, op by op
// ---------------------------------------------------------------------------

/**
 * The op table: one entry per wire op, its typed args and its result
 * payload. `SpringrepCommand` is the discriminated union over it.
 */
export interface SpringrepCommandMap {
  "primitive.box": {
    readonly args: SpringrepFeatureArgs & {
      readonly width: number;
      readonly depth: number;
      readonly height: number;
    };
    readonly result: SpringrepSolidProduced;
  };
  "primitive.cylinder": {
    readonly args: SpringrepFeatureArgs & {
      readonly radius: number;
      readonly height: number;
    };
    readonly result: SpringrepSolidProduced;
  };
  "primitive.cone": {
    readonly args: SpringrepFeatureArgs & {
      readonly bottomRadius: number;
      readonly topRadius: number;
      readonly height: number;
    };
    readonly result: SpringrepSolidProduced;
  };
  "primitive.sphere": {
    readonly args: SpringrepFeatureArgs & { readonly radius: number };
    readonly result: SpringrepSolidProduced;
  };
  "primitive.ellipsoid": {
    readonly args: SpringrepFeatureArgs & {
      readonly radiusX: number;
      readonly radiusY: number;
      readonly radiusZ: number;
    };
    readonly result: SpringrepSolidProduced;
  };
  "primitive.torus": {
    readonly args: SpringrepFeatureArgs & {
      readonly majorRadius: number;
      readonly minorRadius: number;
    };
    readonly result: SpringrepSolidProduced;
  };
  "solid.transform": {
    readonly args: {
      readonly solid: number;
      readonly x: number;
      readonly y: number;
      readonly z: number;
      readonly rotation?: SpringrepRotationArgs;
      readonly scale?: number;
    };
    readonly result: SpringrepSolidProduced;
  };
  "solid.mirror": {
    readonly args: {
      readonly solid: number;
      readonly axis: "x" | "y" | "z";
      readonly offset: number;
    };
    readonly result: SpringrepSolidProduced;
  };
  "boolean.union": {
    readonly args: { readonly operands: readonly number[] };
    readonly result: SpringrepSolidProduced;
  };
  "boolean.difference": {
    readonly args: {
      readonly target: number;
      readonly tools: readonly number[];
    };
    readonly result: SpringrepSolidProduced;
  };
  "boolean.intersection": {
    readonly args: { readonly operands: readonly number[] };
    readonly result: SpringrepSolidProduced;
  };
  "measure.volume": {
    readonly args: { readonly solid: number };
    readonly result: SpringrepScalar;
  };
  "measure.area": {
    readonly args: { readonly solid: number };
    readonly result: SpringrepScalar;
  };
  "measure.bounds": {
    readonly args: { readonly solid: number };
    readonly result: SpringrepBounds;
  };
  "measure.massProperties": {
    readonly args: { readonly solid: number };
    readonly result: SpringrepMassProperties;
  };
  "draw.hiddenLines": {
    readonly args: {
      readonly solid: number;
      readonly eye: SpringrepVec3;
      /**
       * The adapter ALWAYS sends the contract's mandatory `up` hint;
       * leaving it absent is the wrapper's own deterministic-derivation
       * extension and is never used by this adapter.
       */
      readonly up?: SpringrepVec3;
      readonly tolerance?: number;
    };
    readonly result: SpringrepHiddenLines;
  };
  "solid.tessellate": {
    readonly args: {
      readonly solid: number;
      readonly linear: number;
      readonly angular: number;
    };
    readonly result: SpringrepTessellation;
  };
  "solid.faceCount": {
    readonly args: { readonly solid: number };
    readonly result: SpringrepFaceCount;
  };
  "solid.dispose": {
    readonly args: { readonly solid: number };
    readonly result: SpringrepUnitResult;
  };
  "sweep.extrude": {
    readonly args: SpringrepFeatureArgs &
      SpringrepProfileCarrierArgs & {
        readonly height: number;
        readonly direction: 1 | -1;
        readonly placement: SpringrepPlacementArgs;
        readonly sheet?: boolean;
        readonly taper?: number;
      };
    readonly result: SpringrepSolidProduced;
  };
  "sweep.revolve": {
    readonly args: SpringrepFeatureArgs &
      SpringrepProfileCarrierArgs & {
        readonly axis: {
          readonly point: SpringrepVec2;
          readonly direction: SpringrepVec2;
        };
        readonly angle: number;
        readonly placement: SpringrepPlacementArgs;
        readonly sheet?: boolean;
      };
    readonly result: SpringrepSolidProduced;
  };
  "sweep.path": {
    readonly args: SpringrepFeatureArgs &
      SpringrepProfileCarrierArgs & {
        readonly path: readonly SpringrepPathSegmentArgs[];
        readonly placement: SpringrepPlacementArgs;
        readonly sheet?: boolean;
      };
    readonly result: SpringrepSolidProduced;
  };
  "sweep.helix": {
    readonly args: SpringrepFeatureArgs &
      SpringrepProfileCarrierArgs & {
        readonly spine: SpringrepHelixSpineArgs;
        readonly placement: SpringrepPlacementArgs;
      };
    readonly result: SpringrepSolidProduced;
  };
  "sweep.sweepWire": {
    readonly args: SpringrepFeatureArgs &
      SpringrepProfileCarrierArgs & {
        readonly wire: number;
        readonly placement: SpringrepPlacementArgs;
      };
    readonly result: SpringrepSolidProduced;
  };
  "loft.solid": {
    readonly args: SpringrepFeatureArgs & {
      readonly sections: readonly {
        readonly loop: readonly SpringrepSegmentArgs[];
        readonly z: number;
      }[];
      readonly placement: SpringrepPlacementArgs;
      readonly ruled?: boolean;
      readonly sheet?: boolean;
    };
    readonly result: SpringrepSolidProduced;
  };
  "solid.topology": {
    readonly args: { readonly solid: number };
    readonly result: SpringrepTopology;
  };
  "blend.fillet": {
    readonly args: SpringrepFeatureArgs & {
      readonly solid: number;
      readonly edges: readonly number[];
      readonly radius: number;
    };
    readonly result: SpringrepSolidProduced;
  };
  "blend.chamfer": {
    readonly args: SpringrepFeatureArgs & {
      readonly solid: number;
      readonly edges: readonly number[];
      readonly distance: number;
    };
    readonly result: SpringrepSolidProduced;
  };
  "edit.shell": {
    readonly args: SpringrepFeatureArgs & {
      readonly solid: number;
      readonly faces: readonly number[];
      readonly thickness: number;
    };
    readonly result: SpringrepSolidProduced;
  };
  "solid.thicken": {
    readonly args: SpringrepFeatureArgs & {
      readonly solid: number;
      readonly thickness: number;
    };
    readonly result: SpringrepSolidProduced;
  };
  "edit.moveFace": {
    readonly args: {
      readonly solid: number;
      readonly face: number;
      readonly direction: SpringrepVec3;
      readonly distance: number;
    };
    readonly result: SpringrepSolidProduced;
  };
  "edit.replaceFace": {
    readonly args: {
      readonly solid: number;
      readonly face: number;
      readonly plane: {
        readonly origin: SpringrepVec3;
        readonly normal: SpringrepVec3;
      };
    };
    readonly result: SpringrepSolidProduced;
  };
  /**
   * The wrapper's universal decline: the wrapper ignores the arguments
   * entirely (the refusal precedes argument interpretation), so this
   * shape is the adapter-side restatement of the contract's input.
   */
  "edit.deleteFace": {
    readonly args: {
      readonly solid: number;
      readonly face: number;
      readonly heal: boolean;
    };
    readonly result: SpringrepSolidProduced;
  };
  section: {
    readonly args: {
      readonly target: number;
      readonly origin: SpringrepVec3;
      readonly normal: SpringrepVec3;
      readonly keepSide: 1 | -1;
    };
    readonly result: SpringrepSectionProduced;
  };
  "sheet.fromFaces": {
    readonly args: {
      readonly solid: number;
      readonly faces: readonly number[];
    };
    readonly result: SpringrepSolidProduced;
  };
  "sheet.thicken": {
    readonly args: SpringrepFeatureArgs & {
      readonly sheet: number;
      readonly front: number;
      readonly back: number;
      readonly corners?: "sharp" | "rounded";
    };
    readonly result: SpringrepSolidProduced;
  };
  "sheet.flipped": {
    readonly args: { readonly sheet: number };
    readonly result: SpringrepSolidProduced;
  };
  "wire.create": {
    readonly args: { readonly points: readonly SpringrepVec3[] };
    readonly result: SpringrepWireCreated;
  };
  "wire.dispose": {
    readonly args: { readonly wire: number };
    readonly result: SpringrepUnitResult;
  };
  "step.write": {
    readonly args: {
      readonly solids: readonly number[];
      readonly name: string;
      /** Null and absent are the same (the write names no new feature). */
      readonly featureId?: string | null;
    };
    readonly result: SpringrepStepWritten;
  };
  "step.read": {
    readonly args: SpringrepFeatureArgs & { readonly text: string };
    readonly result: SpringrepStepRead;
  };
}

/** One wire op's name. */
export type SpringrepOp = keyof SpringrepCommandMap;

/** One whole command over the wire: an op name plus its typed args. */
export type SpringrepCommand = {
  readonly [O in SpringrepOp]: {
    readonly op: O;
    readonly args: SpringrepCommandMap[O]["args"];
  };
}[SpringrepOp];

/** The typed result payload a command's op answers. */
export type SpringrepResultOf<C extends SpringrepCommand> =
  SpringrepCommandMap[C["op"]]["result"];

/** The success half of the wire protocol. */
export interface SpringrepOk<Result> {
  readonly ok: true;
  readonly result: Result;
}

/** The validated response of one command round trip. */
export type SpringrepResponse<C extends SpringrepCommand> =
  SpringrepOk<SpringrepResultOf<C>> | SpringrepWireError;

// ---------------------------------------------------------------------------
// The validated parse boundary
// ---------------------------------------------------------------------------

/** Narrows a JSON value to a plain object record. */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isVec2(value: unknown): value is SpringrepVec2 {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((component) => finiteNumber(component))
  );
}

function isVec3(value: unknown): value is SpringrepVec3 {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((component) => finiteNumber(component))
  );
}

function isNumberList(value: unknown): value is readonly number[] {
  return Array.isArray(value) && value.every((entry) => finiteNumber(entry));
}

function isIndexList(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        typeof entry === "number" &&
        Number.isInteger(entry) &&
        entry >= 0 &&
        entry <= Number.MAX_SAFE_INTEGER,
    )
  );
}

/** An arena id or count: a non-negative safe integer. */
function isUintId(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}

function isStringList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}

function isSpringrepSolidProduced(
  value: unknown,
): value is SpringrepSolidProduced {
  const record = asRecord(value);
  return (
    record !== null && isUintId(record["solid"]) && isUintId(record["faces"])
  );
}

function isSpringrepScalar(value: unknown): value is SpringrepScalar {
  const record = asRecord(value);
  return record !== null && finiteNumber(record["value"]);
}

function isSpringrepBounds(value: unknown): value is SpringrepBounds {
  const record = asRecord(value);
  return record !== null && isVec3(record["min"]) && isVec3(record["max"]);
}

function isInertiaRows(
  value: unknown,
): value is readonly (readonly [number, number, number])[] {
  return Array.isArray(value) && value.length === 3 && value.every(isVec3);
}

function isSpringrepMassProperties(
  value: unknown,
): value is SpringrepMassProperties {
  const record = asRecord(value);
  return (
    record !== null &&
    finiteNumber(record["volume"]) &&
    isVec3(record["centre"]) &&
    isInertiaRows(record["inertia"])
  );
}

function isChainSet(value: unknown): value is readonly SpringrepChain[] {
  return (
    Array.isArray(value) &&
    value.every((chain) => Array.isArray(chain) && chain.every(isVec2))
  );
}

function isSheetRect2(
  value: unknown,
): value is { readonly min2: SpringrepVec2; readonly max2: SpringrepVec2 } {
  const record = asRecord(value);
  return record !== null && isVec2(record["min2"]) && isVec2(record["max2"]);
}

function isSpringrepHiddenLines(value: unknown): value is SpringrepHiddenLines {
  const record = asRecord(value);
  return (
    record !== null &&
    isChainSet(record["visible"]) &&
    isChainSet(record["hidden"]) &&
    (record["bounds"] === null || isSheetRect2(record["bounds"]))
  );
}

function isSpringrepTessellation(
  value: unknown,
): value is SpringrepTessellation {
  const record = asRecord(value);
  return (
    record !== null &&
    isNumberList(record["positions"]) &&
    isIndexList(record["indices"])
  );
}

function isSpringrepFaceCount(value: unknown): value is SpringrepFaceCount {
  const record = asRecord(value);
  return record !== null && isUintId(record["faces"]);
}

function isSpringrepUnitResult(value: unknown): value is SpringrepUnitResult {
  return asRecord(value) !== null;
}

function isSpringrepTopologyFace(
  value: unknown,
): value is SpringrepTopologyFace {
  const record = asRecord(value);
  return (
    record !== null &&
    isUintId(record["ordinal"]) &&
    isStringList(record["names"]) &&
    finiteNumber(record["area"]) &&
    isVec3(record["centroid"])
  );
}

function isSpringrepTopologyEdge(
  value: unknown,
): value is SpringrepTopologyEdge {
  const record = asRecord(value);
  return (
    record !== null &&
    isUintId(record["ordinal"]) &&
    finiteNumber(record["length"]) &&
    isIndexList(record["faces"]) &&
    isIndexList(record["vertices"])
  );
}

function isSpringrepTopologyVertex(
  value: unknown,
): value is SpringrepTopologyVertex {
  const record = asRecord(value);
  return (
    record !== null && isUintId(record["ordinal"]) && isVec3(record["position"])
  );
}

function isSpringrepTopology(value: unknown): value is SpringrepTopology {
  const record = asRecord(value);
  return (
    record !== null &&
    Array.isArray(record["faces"]) &&
    record["faces"].every(isSpringrepTopologyFace) &&
    Array.isArray(record["edges"]) &&
    record["edges"].every(isSpringrepTopologyEdge) &&
    Array.isArray(record["vertices"]) &&
    record["vertices"].every(isSpringrepTopologyVertex)
  );
}

function isSpringrepSectionProduced(
  value: unknown,
): value is SpringrepSectionProduced {
  const record = asRecord(value);
  if (
    record === null ||
    !isUintId(record["solid"]) ||
    !isUintId(record["faces"])
  ) {
    return false;
  }
  const measure = asRecord(record["section"]);
  return (
    measure !== null &&
    finiteNumber(measure["areaMm2"]) &&
    isVec3(measure["centroidMm"])
  );
}

function isSpringrepWireCreated(value: unknown): value is SpringrepWireCreated {
  const record = asRecord(value);
  if (record === null) {
    return false;
  }
  const chains = record["chains"];
  const chainsOk =
    Array.isArray(chains) &&
    chains.every((chain) => Array.isArray(chain) && chain.every(isVec3));
  return (
    isUintId(record["wire"]) &&
    Array.isArray(record["polyline"]) &&
    record["polyline"].every(isVec3) &&
    chainsOk &&
    finiteNumber(record["length"]) &&
    isSpringrepBounds(record["bounds"])
  );
}

function isSpringrepStepWritten(value: unknown): value is SpringrepStepWritten {
  const record = asRecord(value);
  return record !== null && typeof record["text"] === "string";
}

function isSpringrepStepReadSolid(
  value: unknown,
): value is SpringrepStepReadSolid {
  const record = asRecord(value);
  return (
    record !== null &&
    isUintId(record["solid"]) &&
    isUintId(record["faces"]) &&
    typeof record["healed"] === "boolean"
  );
}

function isSpringrepStepRead(value: unknown): value is SpringrepStepRead {
  const record = asRecord(value);
  return (
    record !== null &&
    Array.isArray(record["solids"]) &&
    record["solids"].every(isSpringrepStepReadSolid) &&
    isStringList(record["rejected"]) &&
    isUintId(record["unioned"])
  );
}

/**
 * Per-op result validators, keyed by the dispatch table. Every op's
 * answer is validated against the shape `native/README.md` pins.
 */
const RESULT_VALIDATORS: { [O in SpringrepOp]: (value: unknown) => boolean } = {
  "primitive.box": isSpringrepSolidProduced,
  "primitive.cylinder": isSpringrepSolidProduced,
  "primitive.cone": isSpringrepSolidProduced,
  "primitive.sphere": isSpringrepSolidProduced,
  "primitive.ellipsoid": isSpringrepSolidProduced,
  "primitive.torus": isSpringrepSolidProduced,
  "solid.transform": isSpringrepSolidProduced,
  "solid.mirror": isSpringrepSolidProduced,
  "boolean.union": isSpringrepSolidProduced,
  "boolean.difference": isSpringrepSolidProduced,
  "boolean.intersection": isSpringrepSolidProduced,
  "measure.volume": isSpringrepScalar,
  "measure.area": isSpringrepScalar,
  "measure.bounds": isSpringrepBounds,
  "measure.massProperties": isSpringrepMassProperties,
  "draw.hiddenLines": isSpringrepHiddenLines,
  "solid.tessellate": isSpringrepTessellation,
  "solid.faceCount": isSpringrepFaceCount,
  "solid.dispose": isSpringrepUnitResult,
  "sweep.extrude": isSpringrepSolidProduced,
  "sweep.revolve": isSpringrepSolidProduced,
  "sweep.path": isSpringrepSolidProduced,
  "sweep.helix": isSpringrepSolidProduced,
  "sweep.sweepWire": isSpringrepSolidProduced,
  "loft.solid": isSpringrepSolidProduced,
  "solid.topology": isSpringrepTopology,
  "blend.fillet": isSpringrepSolidProduced,
  "blend.chamfer": isSpringrepSolidProduced,
  "edit.shell": isSpringrepSolidProduced,
  "solid.thicken": isSpringrepSolidProduced,
  "edit.moveFace": isSpringrepSolidProduced,
  "edit.replaceFace": isSpringrepSolidProduced,
  "edit.deleteFace": isSpringrepSolidProduced,
  section: isSpringrepSectionProduced,
  "sheet.fromFaces": isSpringrepSolidProduced,
  "sheet.thicken": isSpringrepSolidProduced,
  "sheet.flipped": isSpringrepSolidProduced,
  "wire.create": isSpringrepWireCreated,
  "wire.dispose": isSpringrepUnitResult,
  "step.write": isSpringrepStepWritten,
  "step.read": isSpringrepStepRead,
};

/**
 * Builds the structured transport-failure answer — the `kernel/numerical`
 * wire-error shape the module doc documents for anomalies the wire's own
 * failure channel cannot express.
 */
function transportFailure(detail: string, error?: unknown): SpringrepWireError {
  const cause = error === undefined ? "" : ` (${describeError(error)})`;
  return {
    ok: false,
    code: "kernel/numerical",
    message: `the springrep wasm answered outside its JSON protocol: ${detail}${cause}`,
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The synchronous command round trip (see the module doc). */
export function runSpringrepCommand<C extends SpringrepCommand>(
  runtime: SpringrepRuntime,
  command: C,
): SpringrepResponse<C> {
  let raw: unknown;
  try {
    const text = runtime[SPRINGREP_RUNTIME_BRAND].execute(
      JSON.stringify({ op: command.op, args: command.args }),
    );
    raw = JSON.parse(text) as unknown;
  } catch (error) {
    return transportFailure(
      `the ${command.op} round trip failed to produce a parseable JSON response`,
      error,
    );
  }
  const envelope = asRecord(raw);
  if (envelope === null) {
    return transportFailure(
      `the ${command.op} response is not a JSON object`,
      raw,
    );
  }
  const okFlag = envelope["ok"];
  if (okFlag === true) {
    const result = envelope["result"];
    if (result === undefined) {
      return transportFailure(
        `the ${command.op} response carries no result beside ok: true`,
      );
    }
    const validator: (value: unknown) => boolean =
      RESULT_VALIDATORS[command.op];
    if (!validator(result)) {
      return transportFailure(
        `the ${command.op} result violates the wire shape native/README.md pins`,
      );
    }
    // The payload just cleared its op's shape validator; the one cast
    // connects the validated value to the command table's result type.
    return {
      ok: true,
      result: result as SpringrepResultOf<C>,
    };
  }
  if (okFlag === false) {
    const errorRecord = asRecord(envelope["error"]);
    const code = errorRecord?.["code"];
    const message = errorRecord?.["message"];
    if (
      typeof code === "string" &&
      (SPRINGREP_WIRE_CODES as readonly string[]).includes(code) &&
      typeof message === "string"
    ) {
      return {
        ok: false,
        code: code as SpringrepWireCode,
        message,
      };
    }
    return transportFailure(
      `the ${command.op} error response violates the wire shape`,
      envelope["error"],
    );
  }
  return transportFailure(
    `the ${command.op} response carries no boolean ok flag`,
  );
}

/**
 * The async command round trip — the transport-facing form (see the
 * module doc for why both forms exist). Not `async` itself: the current
 * seam is synchronous, and the resolved-Promise form stays the stable
 * signature if the runtime is later proxied through a worker.
 */
export function executeSpringrepCommand<C extends SpringrepCommand>(
  runtime: SpringrepRuntime,
  command: C,
): Promise<SpringrepResponse<C>> {
  return Promise.resolve(runSpringrepCommand(runtime, command));
}

/**
 * Reads the runtime's build-version report (`version()` — the resolved
 * SpringRep crate version plus the wrapper crate's). The only call in
 * this module allowed to throw: the version constant has no error shape
 * to answer with, so a corrupted instance surfaces as a descriptive
 * `Error` (the boundary the module doc documents).
 */
export function springrepVersion(
  runtime: SpringrepRuntime,
): SpringrepVersionReport {
  const raw: unknown = JSON.parse(
    runtime[SPRINGREP_RUNTIME_BRAND].version(),
  ) as unknown;
  const record = asRecord(raw);
  const springrep = record?.["springrep"];
  const wrapper = record?.["wrapper"];
  if (
    record === null ||
    typeof springrep !== "string" ||
    springrep.length === 0 ||
    typeof wrapper !== "string" ||
    wrapper.length === 0
  ) {
    throw new Error(
      "the springrep wasm version() answer violates its wire shape ({springrep, wrapper})",
    );
  }
  return { springrep, wrapper };
}
