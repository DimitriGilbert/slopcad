/**
 * The SpringRep sweep-family suite (Phase 2b): the sweep/loft/helix/
 * sweepWire/sheet adapter ops through the KERNEL methods, over the real
 * committed wasm. SpringRep's geometry is exact B-rep, so every fixture
 * pins the analytic value at the exact tolerance — the straight prism,
 * the Pappus revolution, the planar path sweep's Cavalieri/Pappus
 * decomposition, the screw solid's `V = 2π·turns·A·(R̄ + ū)`, the
 * Cavalieri wire sweep, and the ruled loft's prism/frustum — the helix
 * too is pinned at the exact band (the native suite holds the same screw
 * class at 1e-7 relative; the Hermite fit's deficit is orders below).
 * The structured
 * refusals pin the contract's per-op codes: the path battery's tier
 * (`kernel/invalid-path` → `kernel/path-self-intersecting` →
 * `kernel/sweep-self-intersecting`), the revolve battery
 * (`kernel/invalid-sweep-angle`, `kernel/profile-axis-crossing`), the
 * helix battery (`kernel/invalid-helix`,
 * `kernel/helix-turn-overlap`), the loft collection battery
 * (`kernel/loft-unordered-stations`,
 * `kernel/loft-incompatible-profiles`), and the sheet discipline
 * (`volume` and the solid-consuming ops decline a sheet operand;
 * measure/transform/tessellate/dispose answer it).
 */

import { angle, length, type SerializedCurve } from "@slopcad/cad-core";
import {
  type GeometryKernel,
  type ProfileExtrudeInput,
  type ProfilePlacementInput,
  assertAreaClose,
  assertBoundsEqual,
  assertTessellationValid,
  assertVolumeClose,
  evaluateWire,
  expectKernelFailure,
  unwrapKernelResult,
} from "@slopcad/cad-kernel";
import {
  EXACT_BOUNDS_TOLERANCE,
  EXACT_VOLUME_TOLERANCE,
} from "@slopcad/cad-kernel/contract-suite";
import { describe, expect, it } from "vitest";

import {
  type SpringrepCommand,
  type SpringrepRuntime,
  createSpringrepKernel,
  createSpringrepNodeRuntime,
  executeSpringrepCommand,
  springrepKernelFromRuntime,
} from "./index";
import { SPRINGREP_RUNTIME_BRAND } from "./springrep-runtime";

/** The identity profile placement (the fixtures' world frame). */
const IDENTITY_PLACEMENT: ProfilePlacementInput = {
  rotation: { axis: [0, 0, 1], angle: angle(0) },
  translation: { x: length(0), y: length(0), z: length(0) },
};

/** The 10×4 rectangle from the origin (min corner at the local origin). */
const RECT_LOOP: ProfileExtrudeInput["loop"] = [
  { kind: "line", start: [0, 0], end: [10, 0] },
  { kind: "line", start: [10, 0], end: [10, 4] },
  { kind: "line", start: [10, 4], end: [0, 4] },
  { kind: "line", start: [0, 4], end: [0, 0] },
];

/** The unit circle seated at local (3, 0) — a 1 mm-offset round profile. */
const CIRCLE_AT_3: ProfileExtrudeInput["loop"] = [
  { kind: "circle", center: [3, 0], radius: 1 },
];

/**
 * The contract suite's helix fixture: the meridian rectangle with radial
 * extent [0, 2] (u from the spine's start point) and axial height 1.5.
 */
const MERIDIAN_LOOP: ProfileExtrudeInput["loop"] = [
  { kind: "line", start: [0, -0.75], end: [2, -0.75] },
  { kind: "line", start: [2, -0.75], end: [2, 0.75] },
  { kind: "line", start: [2, 0.75], end: [0, 0.75] },
  { kind: "line", start: [0, 0.75], end: [0, -0.75] },
];

/** The straight +z spine of the wire sweeps: local origin to local (0,0,10). */
const STRAIGHT_SPINE: SerializedCurve = {
  kind: "interpolated-spline",
  points: [
    [0, 0, 0],
    [0, 0, 10],
  ],
};

/** A fresh kernel over the shared node runtime (the wasm loads once). */
async function nodeKernel(): Promise<GeometryKernel> {
  return createSpringrepKernel();
}

describe("springrep sweep family (phase 2b)", () => {
  it("extrudes the analytic prism exactly, both directions, placed", async () => {
    const kernel = await nodeKernel();
    const prism = unwrapKernelResult(
      kernel.extrude({
        loop: RECT_LOOP,
        height: length(5),
        direction: 1,
        placement: IDENTITY_PLACEMENT,
      }),
      "plain extrude",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(prism), "extrude volume"),
      200,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(prism)), {
      min: [0, 0, 0],
      max: [10, 4, 5],
    });
    // The opposite direction spans local z ∈ [−height, 0].
    const flipped = unwrapKernelResult(
      kernel.extrude({
        loop: RECT_LOOP,
        height: length(5),
        direction: -1,
        placement: IDENTITY_PLACEMENT,
      }),
      "flipped extrude",
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(flipped)), {
      min: [0, 0, -5],
      max: [10, 4, 0],
    });
    // The placement maps the swept solid: a quarter turn about the world
    // z axis first ((x, y) ↦ (−y, x): x ∈ [−4, 0], y ∈ [0, 10]), then the
    // translation.
    const placed = unwrapKernelResult(
      kernel.extrude({
        loop: RECT_LOOP,
        height: length(5),
        direction: 1,
        placement: {
          rotation: { axis: [0, 0, 1], angle: angle(Math.PI / 2) },
          translation: { x: length(1), y: length(2), z: length(3) },
        },
      }),
      "placed extrude",
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(placed)), {
      min: [-3, 2, 3],
      max: [1, 12, 8],
    });
  });

  it("refuses a degenerate height and declines a non-zero draft honestly", async () => {
    const kernel = await nodeKernel();
    expectKernelFailure(
      kernel.extrude({
        loop: RECT_LOOP,
        height: length(0),
        direction: 1,
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/invalid-length",
      "extrude with a zero height",
    );
    // SpringRep carries no extrude draft: a non-zero taper declines
    // rather than silently build the wrong plain prism.
    expectKernelFailure(
      kernel.extrude({
        loop: RECT_LOOP,
        height: length(5),
        direction: 1,
        placement: IDENTITY_PLACEMENT,
        taper: angle(0.1),
      }),
      "kernel/unsupported-operation",
      "extrude with a non-zero draft taper",
    );
    // A zero taper IS the plain prism — the same exact solid.
    const zeroTaper = unwrapKernelResult(
      kernel.extrude({
        loop: RECT_LOOP,
        height: length(5),
        direction: 1,
        placement: IDENTITY_PLACEMENT,
        taper: angle(0),
      }),
      "zero-taper extrude",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(zeroTaper), "zero-taper volume"),
      200,
      EXACT_VOLUME_TOLERANCE,
    );
  });

  it("extrudes the wrapper's holed loops carrier exactly (command layer)", async () => {
    // The contract's kernel surface carries ONE loop per profile op, so
    // `kernel.extrude` cannot express a hole; the wrapper's `loops`
    // carrier (first loop outer, the rest holes) is the hole vocabulary
    // the same sweep.extrude route parses. This pins that carrier's
    // analytics — the prism minus the hole prism, exactly.
    const runtime = await createSpringrepNodeRuntime();
    const command: SpringrepCommand = {
      op: "sweep.extrude",
      args: {
        loops: [
          [
            { kind: "line", start: [0, 0], end: [20, 0] },
            { kind: "line", start: [20, 0], end: [20, 10] },
            { kind: "line", start: [20, 10], end: [0, 10] },
            { kind: "line", start: [0, 10], end: [0, 0] },
          ],
          [{ kind: "circle", center: [10, 5], radius: 2 }],
        ],
        height: 4,
        direction: 1,
        placement: {
          rotation: { axis: [0, 0, 1], angle: 0 },
          translation: { x: 0, y: 0, z: 0 },
        },
      },
    };
    const built = await executeSpringrepCommand(runtime, command);
    if (!built.ok) {
      throw new Error(`holed carrier failed: ${built.message}`);
    }
    const measured = await executeSpringrepCommand(runtime, {
      op: "measure.volume",
      args: { solid: built.result.solid },
    });
    if (!measured.ok) {
      throw new Error(`holed carrier measure failed: ${measured.message}`);
    }
    assertVolumeClose(
      measured.result.value,
      20 * 10 * 4 - Math.PI * 4 * 4,
      EXACT_VOLUME_TOLERANCE,
    );
  });

  it("revolves the exact Pappus solid of revolution", async () => {
    const kernel = await nodeKernel();
    // The rectangle [10..14] × [0..6] revolved the full turn about the
    // local y axis: V = 2π·d̄·A = 2π·12·24 = 576π, the ring around y.
    const loop: ProfileExtrudeInput["loop"] = [
      { kind: "line", start: [10, 0], end: [14, 0] },
      { kind: "line", start: [14, 0], end: [14, 6] },
      { kind: "line", start: [14, 6], end: [10, 6] },
      { kind: "line", start: [10, 6], end: [10, 0] },
    ];
    const ring = unwrapKernelResult(
      kernel.revolve({
        loop,
        axis: { point: [0, 0], direction: [0, 1] },
        angle: angle(Math.PI * 2),
        placement: IDENTITY_PLACEMENT,
      }),
      "full revolve",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(ring), "revolve volume"),
      2 * Math.PI * 12 * 24,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(ring)), {
      min: [-14, 0, -14],
      max: [14, 6, 14],
    });
  });

  it("rejects the revolve battery with the contract's codes", async () => {
    const kernel = await nodeKernel();
    const loop: ProfileExtrudeInput["loop"] = [
      { kind: "line", start: [10, 0], end: [14, 0] },
      { kind: "line", start: [14, 0], end: [14, 6] },
      { kind: "line", start: [14, 6], end: [10, 6] },
      { kind: "line", start: [10, 6], end: [10, 0] },
    ];
    expectKernelFailure(
      kernel.revolve({
        loop,
        axis: { point: [0, 0], direction: [0, 1] },
        angle: angle(0),
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/invalid-sweep-angle",
      "revolve with a zero sweep angle",
    );
    expectKernelFailure(
      kernel.revolve({
        loop,
        axis: { point: [0, 0], direction: [0, 0] },
        angle: angle(Math.PI),
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/invalid-rotation",
      "revolve with a degenerate axis direction",
    );
    // A profile straddling the axis line carries material strictly on
    // both sides — the shared crossing rejection, before any geometry.
    const straddling: ProfileExtrudeInput["loop"] = [
      { kind: "line", start: [-2, 0], end: [2, 0] },
      { kind: "line", start: [2, 0], end: [2, 6] },
      { kind: "line", start: [2, 6], end: [-2, 6] },
      { kind: "line", start: [-2, 6], end: [-2, 0] },
    ];
    expectKernelFailure(
      kernel.revolve({
        loop: straddling,
        axis: { point: [0, 0], direction: [0, 1] },
        angle: angle(Math.PI),
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/profile-axis-crossing",
      "revolve with a crossing profile",
    );
  });

  it("sweeps a straight path into the exact prism and an arc by Pappus", async () => {
    const kernel = await nodeKernel();
    // Straight leg = Cavalieri: the circle at (3, 0) carried 5 mm along
    // the local +z prisms V = A·L = 5π, seated at x ∈ [2, 4].
    const straight = unwrapKernelResult(
      kernel.sweep({
        loop: CIRCLE_AT_3,
        path: [{ kind: "line", start: [0, 0], end: [0, 5] }],
        placement: IDENTITY_PLACEMENT,
      }),
      "straight path sweep",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(straight), "straight sweep volume"),
      Math.PI * 5,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(straight)), {
      min: [2, -1, 0],
      max: [4, 1, 5],
    });
    // Arc leg = Pappus: the same profile then a π/2 bend about the axis
    // through (−5, 5) (the tube bends toward −x) — the profile centroid
    // rides 8 mm from that axis, so V = A·L + θ·d̄·A = 5π + 4π².
    const bent = unwrapKernelResult(
      kernel.sweep({
        loop: CIRCLE_AT_3,
        path: [
          { kind: "line", start: [0, 0], end: [0, 5] },
          {
            kind: "arc",
            center: [-5, 5],
            radius: 5,
            startAngle: angle(0),
            endAngle: angle(Math.PI / 2),
          },
        ],
        placement: IDENTITY_PLACEMENT,
      }),
      "arc path sweep",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(bent), "arc sweep volume"),
      Math.PI * 5 + (Math.PI / 2) * 8 * Math.PI,
      EXACT_VOLUME_TOLERANCE,
    );
  });

  it("rejects the sweep path battery with the contract's tiered codes", async () => {
    const kernel = await nodeKernel();
    // A 5 mm gap at a joint — the continuity rule (the chain must connect;
    // a G1 kink refuses through the same tier).
    expectKernelFailure(
      kernel.sweep({
        loop: RECT_LOOP,
        path: [
          { kind: "line", start: [0, 0], end: [0, 5] },
          { kind: "line", start: [5, 5], end: [5, 10] },
        ],
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/invalid-path",
      "sweep with a gapped path",
    );
    // The perpendicular-attachment rule: the first tangent must be +z.
    expectKernelFailure(
      kernel.sweep({
        loop: RECT_LOOP,
        path: [{ kind: "line", start: [0, 0], end: [3, 5] }],
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/invalid-path",
      "sweep with an oblique start tangent",
    );
    // A G1-CLEAN chain whose chord polyline crosses itself: up 4, a
    // three-quarter CCW bend about (−2, 4), then back across the first
    // leg at (0, 2) — the crossing tier, not the kink tier.
    expectKernelFailure(
      kernel.sweep({
        loop: CIRCLE_AT_3,
        path: [
          { kind: "line", start: [0, 0], end: [0, 4] },
          {
            kind: "arc",
            center: [-2, 4],
            radius: 2,
            startAngle: angle(0),
            endAngle: angle((3 * Math.PI) / 2),
          },
          { kind: "line", start: [-2, 2], end: [3, 2] },
        ],
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/path-self-intersecting",
      "sweep with a self-crossing path",
    );
    // The tight-radius bend: the profile carries material strictly on
    // both sides of the arc leg's centre axis — the swept solid would
    // pinch through the bend.
    expectKernelFailure(
      kernel.sweep({
        loop: [{ kind: "circle", center: [0, 0], radius: 3 }],
        path: [
          { kind: "line", start: [0, 0], end: [0, 2] },
          {
            kind: "arc",
            center: [-1, 2],
            radius: 1,
            startAngle: angle(0),
            endAngle: angle(Math.PI),
          },
        ],
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/sweep-self-intersecting",
      "sweep pinching through a tight bend",
    );
  });

  it("helix-sweeps the suite's fixture at the exact band", async () => {
    const kernel = await nodeKernel();
    // The contract suite's fixture: radius 10, pitch 4, 3 turns, the
    // meridian rectangle A = 3 mm² centred 1 mm off the spine — the
    // screw volume V = 2π·turns·A·(R̄ + ū) = 198π, pinned at the EXACT
    // tolerance (the native suite holds the same screw class at 1e-7
    // relative and the Hermite fit's deficit is orders below that; the
    // untapered bounds read straight off the spine).
    const solid = unwrapKernelResult(
      kernel.helixSweep({
        loop: MERIDIAN_LOOP,
        spine: {
          radius: length(10),
          pitch: length(4),
          turns: 3,
          handedness: 1,
          startAngle: angle(0),
        },
        placement: IDENTITY_PLACEMENT,
      }),
      "suite helix",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(solid), "helix volume"),
      2 * Math.PI * 3 * 3 * 11,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(
      unwrapKernelResult(kernel.bounds(solid)),
      { min: [-12, -12, -0.75], max: [12, 12, 12.75] },
      EXACT_BOUNDS_TOLERANCE,
    );
    const soup = unwrapKernelResult(kernel.tessellate(solid), "helix soup");
    assertTessellationValid(soup, {
      bounds: { min: [-12, -12, -0.75], max: [12, 12, 12.75] },
    });
    const again = unwrapKernelResult(kernel.tessellate(solid), "again");
    expect(again).toEqual(soup);
  });

  it("carries handedness and declines taper, overlap, and circles per the contract", async () => {
    const kernel = await nodeKernel();
    const base = {
      loop: MERIDIAN_LOOP,
      spine: {
        radius: length(10),
        pitch: length(4),
        turns: 3,
        handedness: 1 as const,
        startAngle: angle(0),
      },
      placement: IDENTITY_PLACEMENT,
    };
    const right = unwrapKernelResult(kernel.helixSweep(base), "right-handed");
    const left = unwrapKernelResult(
      kernel.helixSweep({
        ...base,
        spine: { ...base.spine, handedness: -1 },
      }),
      "left-handed",
    );
    // Handedness flips the winding direction, never the volume.
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(left), "left volume"),
      unwrapKernelResult(kernel.volume(right), "right volume"),
      EXACT_VOLUME_TOLERANCE,
    );
    // SpringRep's screw sweep is a pure screw motion: a tapered spine
    // declines rather than sweep a different solid.
    expectKernelFailure(
      kernel.helixSweep({
        ...base,
        spine: { ...base.spine, taper: length(2) },
      }),
      "kernel/unsupported-operation",
      "tapered helix spine",
    );
    // Zero pitch and zero taper is a circle, not a helix.
    expectKernelFailure(
      kernel.helixSweep({
        ...base,
        spine: { ...base.spine, pitch: length(0) },
      }),
      "kernel/invalid-helix",
      "flat-circle spine",
    );
    expectKernelFailure(
      kernel.helixSweep({
        ...base,
        spine: { ...base.spine, turns: 0 },
      }),
      "kernel/invalid-helix",
      "zero-turn spine",
    );
    // Overlapping coils: the profile's axial extent (6 mm) exceeds the
    // pitch (4 mm) with more than one turn.
    const tallLoop: ProfileExtrudeInput["loop"] = [
      { kind: "line", start: [0, -3], end: [2, -3] },
      { kind: "line", start: [2, -3], end: [2, 3] },
      { kind: "line", start: [2, 3], end: [0, 3] },
      { kind: "line", start: [0, 3], end: [0, -3] },
    ];
    expectKernelFailure(
      kernel.helixSweep({
        loop: tallLoop,
        spine: {
          radius: length(10),
          pitch: length(4),
          turns: 2,
          handedness: 1,
          startAngle: angle(0),
        },
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/helix-turn-overlap",
      "overlapping screw coils",
    );
    // The MEET boundary — the equality fixture: the profile's axial extent
    // EXACTLY equals the pitch (v ∈ [−2, 2] against pitch 4). The engine
    // refuses meet-or-overlap ("a screw sweep's coils meet"), while the
    // fake kernel builds it (its rule needs extent strictly beyond the
    // pitch) — this pin holds the declared divergence at the boundary
    // itself, not just past it.
    const meetingLoop: ProfileExtrudeInput["loop"] = [
      { kind: "line", start: [0, -2], end: [2, -2] },
      { kind: "line", start: [2, -2], end: [2, 2] },
      { kind: "line", start: [2, 2], end: [0, 2] },
      { kind: "line", start: [0, 2], end: [0, -2] },
    ];
    expectKernelFailure(
      kernel.helixSweep({
        loop: meetingLoop,
        spine: {
          radius: length(10),
          pitch: length(4),
          turns: 2,
          handedness: 1,
          startAngle: angle(0),
        },
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/helix-turn-overlap",
      "coils exactly meeting",
    );
    // The transported profile reaching the axis (u < −R): the crossing
    // rule, generalized to the meridian transport.
    const reachingLoop: ProfileExtrudeInput["loop"] = [
      { kind: "line", start: [-12, 0], end: [2, 0] },
      { kind: "line", start: [2, 0], end: [2, 1] },
      { kind: "line", start: [2, 1], end: [-12, 1] },
      { kind: "line", start: [-12, 1], end: [-12, 0] },
    ];
    expectKernelFailure(
      kernel.helixSweep({
        loop: reachingLoop,
        spine: {
          radius: length(10),
          pitch: length(4),
          turns: 2,
          handedness: 1,
          startAngle: angle(0),
        },
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/profile-axis-crossing",
      "helix profile reaching the axis",
    );
    // The crossing fixture's FULLY-BEYOND subclass: the meridian loop's
    // radial extent sits entirely past the axis (u ∈ [−14, −12] against
    // the spine's radius 10). The shared battery (`helixSweepProblem`,
    // run pre-wire exactly as the OCCT and fake adapters run it) refuses
    // it before any wire traffic — the same structured crossing code the
    // engine would answer, without minting a solid first.
    const beyondLoop: ProfileExtrudeInput["loop"] = [
      { kind: "line", start: [-14, -0.5], end: [-12, -0.5] },
      { kind: "line", start: [-12, -0.5], end: [-12, 0.5] },
      { kind: "line", start: [-12, 0.5], end: [-14, 0.5] },
      { kind: "line", start: [-14, 0.5], end: [-14, -0.5] },
    ];
    expectKernelFailure(
      kernel.helixSweep({
        loop: beyondLoop,
        spine: {
          radius: length(10),
          pitch: length(4),
          turns: 2,
          handedness: 1,
          startAngle: angle(0),
        },
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/profile-axis-crossing",
      "fully-beyond-axis meridian",
    );
  });

  it("refuses extreme ellipse radii and helix turn counts pre-wire", async () => {
    const kernel = await nodeKernel();
    // The adapter mirrors the wrapper battery's magnitude caps (the
    // wasm32 saturation arithmetic the Rust constants document), so the
    // extremes are refused by the adapter's own structured batteries and
    // never reach the wire. The helixSweep pins also fix the ORDERING:
    // the adapter's profile magnitude battery rules before the shared
    // `helixSweepProblem` — whose tessellation of a 1e+300 aspect ratio's
    // chord divisions would never terminate on the host thread.
    for (const [radiusX, radiusY] of [
      [1e300, 1],
      [1, 1e-300],
    ] as const) {
      const loop: ProfileExtrudeInput["loop"] = [
        {
          kind: "ellipse",
          center: [0, 0],
          radiusX,
          radiusY,
          rotation: angle(0),
        },
      ];
      expectKernelFailure(
        kernel.extrude({
          loop,
          height: length(5),
          direction: 1,
          placement: IDENTITY_PLACEMENT,
        }),
        "kernel/invalid-profile",
        `ellipse aspect ratio ${String(radiusX)}/${String(radiusY)}`,
      );
      // The same class through helixSweep itself (not only extrude): the
      // structured refusal names the field, the value, and the ceiling —
      // and answers before any tessellation work can run.
      const helix = expectKernelFailure(
        kernel.helixSweep({
          loop,
          spine: {
            radius: length(10),
            pitch: length(4),
            turns: 2,
            handedness: 1,
            startAngle: angle(0),
          },
          placement: IDENTITY_PLACEMENT,
        }),
        "kernel/invalid-profile",
        `ellipse aspect ratio ${String(radiusX)}/${String(radiusY)}`,
      );
      expect(helix.message).toContain(
        `aspect ratio ${String(
          Math.max(radiusX / radiusY, radiusY / radiusX),
        )}`,
      );
      expect(helix.message).toContain("exceeds the ceiling 1000000");
    }
    expectKernelFailure(
      kernel.helixSweep({
        loop: MERIDIAN_LOOP,
        spine: {
          radius: length(10),
          pitch: length(4),
          turns: 1_000_000,
          handedness: 1,
          startAngle: angle(0),
        },
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/invalid-helix",
      "seven-digit turn count",
    );
  });

  it("sweep-wires a collinear spine into the Cavalieri prism", async () => {
    const kernel = await nodeKernel();
    // The collinear spine is the degenerate parallel transport — a pure
    // translation — so V = A·L = 40·10 exactly, the profile seated in
    // the identity frame (a +z spine keeps it).
    const prism = unwrapKernelResult(
      kernel.sweepWire({
        loop: RECT_LOOP,
        spine: STRAIGHT_SPINE,
        placement: IDENTITY_PLACEMENT,
      }),
      "collinear wire sweep",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(prism), "wire sweep volume"),
      400,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(prism)), {
      min: [0, 0, 0],
      max: [10, 4, 10],
    });
    // The planar-compatible subset: the same circle profile over the
    // straight spine sweeps the IDENTICAL solid to the planar sweep
    // (pinned against the kernel's own sweep answer).
    const wired = unwrapKernelResult(
      kernel.sweepWire({
        loop: CIRCLE_AT_3,
        spine: STRAIGHT_SPINE,
        placement: IDENTITY_PLACEMENT,
      }),
      "round wire sweep",
    );
    const planar = unwrapKernelResult(
      kernel.sweep({
        loop: CIRCLE_AT_3,
        path: [{ kind: "line", start: [0, 0], end: [0, 10] }],
        placement: IDENTITY_PLACEMENT,
      }),
      "round planar sweep",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(wired), "wired volume"),
      unwrapKernelResult(kernel.volume(planar), "planar volume"),
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(
      unwrapKernelResult(kernel.bounds(wired)),
      unwrapKernelResult(kernel.bounds(planar)),
    );
  });

  it("declines curved and kinked sweepWire spines with the contract's codes", async () => {
    const kernel = await nodeKernel();
    // A G1-CLEAN curved spine: gentle bend (chord turn ≈ 0.1 rad), so the
    // G1 battery passes and the COLLINEAR exactness boundary declines —
    // an interpolated spline would be a different spine, not the
    // contract's parallel transport.
    expectKernelFailure(
      kernel.sweepWire({
        loop: RECT_LOOP,
        spine: {
          kind: "interpolated-spline",
          points: [
            [0, 0, 0],
            [0, 0, 10],
            [1, 0, 20],
          ],
        },
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/unsupported-operation",
      "curved sweepWire spine",
    );
    // A kinked spine fails the G1 battery — the planar sweep's
    // tangent-continuity rule, generalized.
    expectKernelFailure(
      kernel.sweepWire({
        loop: RECT_LOOP,
        spine: {
          kind: "interpolated-spline",
          points: [
            [0, 0, 0],
            [0, 0, 5],
            [5, 0, 5],
            [5, 0, 10],
          ],
        },
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/invalid-path",
      "kinked sweepWire spine",
    );
  });

  it("answers the wire op with the shared deterministic evaluation", async () => {
    const kernel = await nodeKernel();
    const helixPayload: SerializedCurve = {
      kind: "helix",
      radius: length(6),
      pitch: length(4),
      turns: 2.5,
      handedness: 1,
      startAngle: angle(0),
    };
    const equationPayload: SerializedCurve = {
      kind: "equation",
      tMin: 0,
      tMax: 1,
      x: "10mm * t",
      y: "0mm",
      z: "10mm * (1 - t)",
    };
    // No engine participates in `wire` — the adapter answers the shared
    // evaluation byte-identically, like every kernel by construction.
    const helixEvaluated = evaluateWire(helixPayload);
    if (!helixEvaluated.ok) {
      throw new Error(
        `the helix payload failed the shared battery: ${helixEvaluated.message}`,
      );
    }
    expect(unwrapKernelResult(kernel.wire(helixPayload))).toEqual(
      helixEvaluated.wire,
    );
    const equationEvaluated = evaluateWire(equationPayload);
    if (!equationEvaluated.ok) {
      throw new Error(
        `the equation payload failed the shared battery: ${equationEvaluated.message}`,
      );
    }
    expect(unwrapKernelResult(kernel.wire(equationPayload))).toEqual(
      equationEvaluated.wire,
    );
  });

  it("lofts the ruled morph exactly — prism and conic frustum", async () => {
    const kernel = await nodeKernel();
    // A prismatic loft (identical sections) IS the extrusion: the 10×4
    // rectangle carried z ∈ [0, 10] holds 400 mm³.
    const prism = unwrapKernelResult(
      kernel.loft({
        sections: [
          { loop: RECT_LOOP, z: length(0) },
          { loop: RECT_LOOP, z: length(10) },
        ],
        placement: IDENTITY_PLACEMENT,
      }),
      "prism loft",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(prism), "prism loft volume"),
      10 * 4 * 10,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(prism)), {
      min: [0, 0, 0],
      max: [10, 4, 10],
    });
    // Concentric circles give the exact conic frustum
    // V = π·h·(R² + Rr + r²)/3.
    const frustum = unwrapKernelResult(
      kernel.loft({
        sections: [
          {
            loop: [{ kind: "circle", center: [0, 0], radius: 6 }],
            z: length(0),
          },
          {
            loop: [{ kind: "circle", center: [0, 0], radius: 3 }],
            z: length(9),
          },
        ],
        placement: IDENTITY_PLACEMENT,
      }),
      "frustum loft",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(frustum), "frustum loft volume"),
      (Math.PI * 9 * (36 + 18 + 9)) / 3,
      EXACT_VOLUME_TOLERANCE,
    );
  });

  it("rejects the loft collection battery with the contract's codes", async () => {
    const kernel = await nodeKernel();
    expectKernelFailure(
      kernel.loft({
        sections: [{ loop: RECT_LOOP, z: length(0) }],
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/invalid-operands",
      "loft with a single section",
    );
    // The section order IS the loft direction — equal stations span zero
    // height and fold-backs loft self-overlapping solids.
    expectKernelFailure(
      kernel.loft({
        sections: [
          { loop: RECT_LOOP, z: length(5) },
          { loop: RECT_LOOP, z: length(5) },
        ],
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/loft-unordered-stations",
      "loft with equal stations",
    );
    expectKernelFailure(
      kernel.loft({
        sections: [
          { loop: RECT_LOOP, z: length(5) },
          { loop: RECT_LOOP, z: length(0) },
        ],
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/loft-unordered-stations",
      "loft with folding stations",
    );
    // The vertex-count correspondence rule: a circle chords to 63
    // vertices at the shared deflection, the rectangle to 4.
    expectKernelFailure(
      kernel.loft({
        sections: [
          {
            loop: [{ kind: "circle", center: [0, 0], radius: 3 }],
            z: length(0),
          },
          { loop: RECT_LOOP, z: length(5) },
        ],
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/loft-incompatible-profiles",
      "loft with incompatible sections",
    );
    // A member loop failing the shared profile battery names its section.
    expectKernelFailure(
      kernel.loft({
        sections: [
          { loop: RECT_LOOP, z: length(0) },
          {
            loop: [{ kind: "line", start: [0, 0], end: [1, 1] }],
            z: length(5),
          },
        ],
        placement: IDENTITY_PLACEMENT,
      }),
      "kernel/invalid-profile",
      "loft with a degenerate member loop",
    );
  });

  it("builds the extrude sheet variant and enforces the sheet discipline", async () => {
    const kernel = await nodeKernel();
    // The sheet extrude: the swept LATERAL WALLS only, no caps — area
    // 2·(10 + 4)·5 = 140, bounds of the full prism, volume refusing.
    const wall = unwrapKernelResult(
      kernel.extrude({
        loop: RECT_LOOP,
        height: length(5),
        direction: 1,
        placement: IDENTITY_PLACEMENT,
        sheet: true,
      }),
      "sheet extrude",
    );
    assertAreaClose(
      unwrapKernelResult(kernel.area(wall), "sheet area"),
      2 * (10 + 4) * 5,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(wall)), {
      min: [0, 0, 0],
      max: [10, 4, 5],
    });
    expectKernelFailure(
      kernel.volume(wall),
      "kernel/unsupported-operation",
      "volume of a sheet",
    );
    assertTessellationValid(unwrapKernelResult(kernel.tessellate(wall)), {
      bounds: { min: [0, 0, 0], max: [10, 4, 5] },
    });
    // Solid-consuming operations decline a sheet operand structurally.
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(10),
        depth: length(4),
        height: length(2),
      }),
      "box",
    );
    expectKernelFailure(
      kernel.union([wall, box]),
      "kernel/unsupported-operation",
      "union with a sheet operand",
    );
    expectKernelFailure(
      kernel.subtract(wall, [box]),
      "kernel/unsupported-operation",
      "subtract with a sheet target",
    );
    expectKernelFailure(
      kernel.intersect([wall, box]),
      "kernel/unsupported-operation",
      "intersect with a sheet operand",
    );
    // Sheets transform (and keep every measure), mirror, and dispose.
    const moved = unwrapKernelResult(
      kernel.transform(wall, { x: length(1), y: length(0), z: length(0) }),
      "sheet transform",
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(moved)), {
      min: [1, 0, 0],
      max: [11, 4, 5],
    });
    assertAreaClose(
      unwrapKernelResult(kernel.area(moved), "moved sheet area"),
      140,
      EXACT_VOLUME_TOLERANCE,
    );
    // The transformed result KEEPS the sheet kind: volume still declines
    // through the sheet gate and a boolean still refuses the operand —
    // the moved handle must not smuggle a closed-solid payload.
    expectKernelFailure(
      kernel.volume(moved),
      "kernel/unsupported-operation",
      "volume of a transformed sheet",
    );
    expectKernelFailure(
      kernel.union([moved, box]),
      "kernel/unsupported-operation",
      "union with a transformed sheet operand",
    );
    const mirrored = unwrapKernelResult(
      kernel.mirror(moved, { axis: "x", offset: length(0) }),
      "sheet mirror",
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(mirrored)), {
      min: [-11, 0, 0],
      max: [-1, 4, 5],
    });
    expectKernelFailure(
      kernel.volume(mirrored),
      "kernel/unsupported-operation",
      "volume of a mirrored sheet",
    );
    kernel.dispose(moved);
    expectKernelFailure(
      kernel.area(moved),
      "kernel/solid-not-owned",
      "area of a disposed sheet",
    );
  });

  it("builds the revolve, path, and loft sheet variants with cap-free walls", async () => {
    const kernel = await nodeKernel();
    // The full-turn revolve names no caps — its four walls (two annuli
    // and two cylinders) are the whole sheet: 2·π·(14² − 10²) +
    // 2π·6·(14 + 10) = 480π.
    const ringLoop: ProfileExtrudeInput["loop"] = [
      { kind: "line", start: [10, 0], end: [14, 0] },
      { kind: "line", start: [14, 0], end: [14, 6] },
      { kind: "line", start: [14, 6], end: [10, 6] },
      { kind: "line", start: [10, 6], end: [10, 0] },
    ];
    const ringWall = unwrapKernelResult(
      kernel.revolve({
        loop: ringLoop,
        axis: { point: [0, 0], direction: [0, 1] },
        angle: angle(Math.PI * 2),
        placement: IDENTITY_PLACEMENT,
        sheet: true,
      }),
      "revolve sheet",
    );
    assertAreaClose(
      unwrapKernelResult(kernel.area(ringWall), "revolve sheet area"),
      2 * Math.PI * (14 * 14 - 10 * 10) + 2 * Math.PI * 6 * 24,
      EXACT_VOLUME_TOLERANCE,
    );
    expectKernelFailure(
      kernel.volume(ringWall),
      "kernel/unsupported-operation",
      "volume of a revolve sheet",
    );
    // The path sweep's sheet: the open swept wall, the end caps absent —
    // 140 mm² like the extrude sheet over the same profile and length.
    const pathWall = unwrapKernelResult(
      kernel.sweep({
        loop: RECT_LOOP,
        path: [{ kind: "line", start: [0, 0], end: [0, 5] }],
        placement: IDENTITY_PLACEMENT,
        sheet: true,
      }),
      "path sweep sheet",
    );
    assertAreaClose(
      unwrapKernelResult(kernel.area(pathWall), "path sheet area"),
      2 * (10 + 4) * 5,
      EXACT_VOLUME_TOLERANCE,
    );
    // The loft's sheet: the open ruled wall between the two stations'
    // loops, no caps — 2·(10·10 + 4·10) = 280.
    const loftWall = unwrapKernelResult(
      kernel.loft({
        sections: [
          { loop: RECT_LOOP, z: length(0) },
          { loop: RECT_LOOP, z: length(10) },
        ],
        placement: IDENTITY_PLACEMENT,
        sheet: true,
      }),
      "loft sheet",
    );
    assertAreaClose(
      unwrapKernelResult(kernel.area(loftWall), "loft sheet area"),
      2 * (10 * 10 + 4 * 10),
      EXACT_VOLUME_TOLERANCE,
    );
    expectKernelFailure(
      kernel.volume(loftWall),
      "kernel/unsupported-operation",
      "volume of a loft sheet",
    );
  });

  it("disposes the intermediate primitive when createSheet's patch composition fails", async () => {
    // A wrapped runtime whose `solid.topology` answers an EMPTY snapshot:
    // the freshly built box's `createSheet.plane.start` face cannot be
    // found, so the composition fails on its wanted-face-not-found path
    // AFTER the primitive was minted. The failure must be structured, and
    // the minted arena id must not survive it — the probe re-addresses
    // the captured id through the real seam and expects the arena's
    // unknown-id refusal.
    const real = await createSpringrepNodeRuntime();
    const realGlue = real[SPRINGREP_RUNTIME_BRAND];
    let primitiveId: number | null = null;
    const wrapped: SpringrepRuntime = {
      [SPRINGREP_RUNTIME_BRAND]: {
        execute(command: string): string {
          const request = JSON.parse(command) as { op?: unknown };
          if (request.op === "solid.topology") {
            return JSON.stringify({
              ok: true,
              result: { faces: [], edges: [], vertices: [] },
            });
          }
          const answer = realGlue.execute(command);
          if (request.op === "primitive.box" && primitiveId === null) {
            const envelope = JSON.parse(answer) as {
              ok?: boolean;
              result?: { solid?: unknown };
            };
            const solid = envelope.result?.solid;
            if (envelope.ok === true && typeof solid === "number") {
              primitiveId = solid;
            }
          }
          return answer;
        },
        version(): string {
          return realGlue.version();
        },
      },
    };
    const kernel = springrepKernelFromRuntime(wrapped);
    const error = expectKernelFailure(
      kernel.createSheet({
        kind: "plane",
        placement: IDENTITY_PLACEMENT,
        uMin: length(-1),
        uMax: length(1),
        vMin: length(-1),
        vMax: length(1),
      }),
      "kernel/unsupported-operation",
      "createSheet with an unfindable patch face",
    );
    expect(error.message).toContain("could not find the face named");
    expect(primitiveId).not.toBeNull();
    const probe = JSON.parse(
      realGlue.execute(
        JSON.stringify({
          op: "measure.volume",
          args: { solid: primitiveId },
        }),
      ),
    ) as { ok?: boolean; error?: { message?: unknown } };
    expect(probe.ok).toBe(false);
    expect(probe.error?.message).toContain("unknown solid id");
  });

  it("createSheet composes the five analytic patches exactly", async () => {
    const kernel = await nodeKernel();
    // The plane patch: any finite bounds, seated at (uMin, vMin) in the
    // local z = 0 plane.
    const plane = unwrapKernelResult(
      kernel.createSheet({
        kind: "plane",
        placement: IDENTITY_PLACEMENT,
        uMin: length(-5),
        uMax: length(5),
        vMin: length(-2),
        vMax: length(2),
      }),
      "plane patch",
    );
    assertAreaClose(
      unwrapKernelResult(kernel.area(plane), "plane area"),
      40,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(plane)), {
      min: [-5, -2, 0],
      max: [5, 2, 0],
    });
    // The cylinder's full lateral face: 2π·r·h.
    const cylinder = unwrapKernelResult(
      kernel.createSheet({
        kind: "cylinder",
        placement: IDENTITY_PLACEMENT,
        radius: length(5),
        height: length(8),
        uSweep: angle(Math.PI * 2),
      }),
      "cylinder patch",
    );
    assertAreaClose(
      unwrapKernelResult(kernel.area(cylinder), "cylinder area"),
      2 * Math.PI * 5 * 8,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(cylinder)), {
      min: [-5, -5, 0],
      max: [5, 5, 8],
    });
    // The cone's lateral face: π·(r₁ + r₂)·slant, exact.
    const slant = Math.hypot(5 - 2, 8);
    const cone = unwrapKernelResult(
      kernel.createSheet({
        kind: "cone",
        placement: IDENTITY_PLACEMENT,
        bottomRadius: length(5),
        topRadius: length(2),
        height: length(8),
        uSweep: angle(Math.PI * 2),
      }),
      "cone patch",
    );
    assertAreaClose(
      unwrapKernelResult(kernel.area(cone), "cone area"),
      Math.PI * (5 + 2) * slant,
      EXACT_VOLUME_TOLERANCE,
    );
    // The sphere's full skin: 4πr²; the torus's full tube: 4π²·R·r.
    const sphere = unwrapKernelResult(
      kernel.createSheet({
        kind: "sphere",
        placement: IDENTITY_PLACEMENT,
        radius: length(5),
        vMin: angle(0),
        vMax: angle(Math.PI),
        uSweep: angle(Math.PI * 2),
      }),
      "sphere patch",
    );
    assertAreaClose(
      unwrapKernelResult(kernel.area(sphere), "sphere area"),
      4 * Math.PI * 25,
      EXACT_VOLUME_TOLERANCE,
    );
    const torus = unwrapKernelResult(
      kernel.createSheet({
        kind: "torus",
        placement: IDENTITY_PLACEMENT,
        majorRadius: length(6),
        minorRadius: length(2),
        uSweep: angle(Math.PI * 2),
        vSweep: angle(Math.PI * 2),
      }),
      "torus patch",
    );
    assertAreaClose(
      unwrapKernelResult(kernel.area(torus), "torus area"),
      4 * Math.PI * Math.PI * 12,
      EXACT_VOLUME_TOLERANCE,
    );
    // Every sheet kind refuses volume and accepts placement.
    for (const sheet of [plane, cylinder, cone, sphere, torus]) {
      expectKernelFailure(
        kernel.volume(sheet),
        "kernel/unsupported-operation",
        "volume of a created sheet",
      );
    }
    const moved = unwrapKernelResult(
      kernel.transform(plane, { x: length(10), y: length(0), z: length(0) }),
      "sheet placement transform",
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(moved)), {
      min: [5, -2, 0],
      max: [15, 2, 0],
    });
  });

  it("declines bounded patches and degenerate sheet input honestly", async () => {
    const kernel = await nodeKernel();
    // A partial sweep is a DIFFERENT surface region — the composition
    // builds the full parametric extent exactly, so bounded patches
    // decline rather than approximate.
    expectKernelFailure(
      kernel.createSheet({
        kind: "cylinder",
        placement: IDENTITY_PLACEMENT,
        radius: length(5),
        height: length(8),
        uSweep: angle(Math.PI),
      }),
      "kernel/unsupported-operation",
      "partial cylinder patch",
    );
    expectKernelFailure(
      kernel.createSheet({
        kind: "sphere",
        placement: IDENTITY_PLACEMENT,
        radius: length(5),
        vMin: angle(0),
        vMax: angle(Math.PI / 2),
        uSweep: angle(Math.PI * 2),
      }),
      "kernel/unsupported-operation",
      "hemispherical patch",
    );
    expectKernelFailure(
      kernel.createSheet({
        kind: "torus",
        placement: IDENTITY_PLACEMENT,
        majorRadius: length(6),
        minorRadius: length(2),
        uSweep: angle(Math.PI * 2),
        vSweep: angle(Math.PI),
      }),
      "kernel/unsupported-operation",
      "partial torus patch",
    );
    // The structural battery: strictly ordered plane bounds, a RING
    // torus, and the sweep-angle domain.
    expectKernelFailure(
      kernel.createSheet({
        kind: "plane",
        placement: IDENTITY_PLACEMENT,
        uMin: length(5),
        uMax: length(-5),
        vMin: length(-2),
        vMax: length(2),
      }),
      "kernel/invalid-length",
      "inverted plane bounds",
    );
    expectKernelFailure(
      kernel.createSheet({
        kind: "torus",
        placement: IDENTITY_PLACEMENT,
        majorRadius: length(2),
        minorRadius: length(6),
        uSweep: angle(Math.PI * 2),
        vSweep: angle(Math.PI * 2),
      }),
      "kernel/invalid-length",
      "spindle torus patch",
    );
    expectKernelFailure(
      kernel.createSheet({
        kind: "cylinder",
        placement: IDENTITY_PLACEMENT,
        radius: length(5),
        height: length(8),
        uSweep: angle(0),
      }),
      "kernel/invalid-sweep-angle",
      "zero cylinder sweep",
    );
  });
});
