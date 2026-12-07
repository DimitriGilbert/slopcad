/**
 * The SpringRep wasm smoke suite (Phase 2a): the REAL committed
 * `native/artifacts/node` wasm, walked through the typed command layer and
 * the kernel adapter. The bracket plate-with-bore fixture pins the exact
 * pre-fillet analytics (`19200 − 1152π` mm³ — the fillet lands with the
 * blends sub-phase, where upstream's own `18276.001643` mm³ bracket value
 * becomes pinnable); the kernel-surface fixtures pin the primitive
 * placement conventions, the transform/mirror/boolean analytics, the
 * ownership and capability disciplines, and the structured refusal codes.
 *
 * The runtime is the memoized Node singleton; every test shares one
 * initialization (the ~7.9 MB wasm loads once).
 */

import { angle, length } from "@slopcad/cad-core";
import {
  type GeometryKernel,
  assertAreaClose,
  assertBoundsEqual,
  assertTessellationValid,
  assertVolumeClose,
  expectKernelFailure,
  unwrapKernelResult,
} from "@slopcad/cad-kernel";
import { EXACT_VOLUME_TOLERANCE } from "@slopcad/cad-kernel/contract-suite";
import { describe, expect, it } from "vitest";

import {
  type SpringrepCommand,
  type SpringrepPlacementArgs,
  type SpringrepResponse,
  type SpringrepResultOf,
  SPRINGREP_KERNEL_CAPABILITIES,
  SPRINGREP_KERNEL_ID,
  createSpringrepKernel,
  createSpringrepNodeRuntime,
  executeSpringrepCommand,
  springrepVersion,
} from "./index";

/** Unwraps a successful wire response, carrying failures into the test. */
function expectWireOk<C extends SpringrepCommand>(
  response: SpringrepResponse<C>,
): SpringrepResultOf<C> {
  if (!response.ok) {
    throw new Error(
      `wire command failed with ${response.code}: ${response.message}`,
    );
  }
  return response.result;
}

/** The identity profile placement over the wire (the bracket's world frame). */
const IDENTITY_PLACEMENT: SpringrepPlacementArgs = {
  rotation: { axis: [0, 0, 1], angle: 0 },
  translation: { x: 0, y: 0, z: 0 },
};

/** The bracket plate's 60×40 outline (min corner at the local origin). */
const PLATE_LOOP = [
  { kind: "line", start: [-30, -20], end: [30, -20] },
  { kind: "line", start: [30, -20], end: [30, 20] },
  { kind: "line", start: [30, 20], end: [-30, 20] },
  { kind: "line", start: [-30, 20], end: [-30, -20] },
] as const;

/** The Ø24 bore profile (the native suite's plate-with-bore fixture). */
const BORE_LOOP = [{ kind: "circle", center: [0, 0], radius: 12 }] as const;

/** A fresh kernel over the shared node runtime (the wasm loads once). */
async function nodeKernel(): Promise<GeometryKernel> {
  return createSpringrepKernel();
}

describe("springrep wasm smoke (node runtime)", () => {
  it("reports the pinned kernel versions", async () => {
    const runtime = await createSpringrepNodeRuntime();
    const report = springrepVersion(runtime);
    expect(report.springrep).toBe("2.2.1");
  });

  it("walks the bracket plate-with-bore sequence through the command layer", async () => {
    const runtime = await createSpringrepNodeRuntime();
    const plate = expectWireOk(
      await executeSpringrepCommand(runtime, {
        op: "sweep.extrude",
        args: {
          loop: PLATE_LOOP,
          height: 8,
          direction: 1,
          placement: IDENTITY_PLACEMENT,
        },
      }),
    );
    expect(plate.faces).toBe(6);
    // The bore: extruded from one millimetre below the sketch plane at the
    // plate's centre (the plate loop is centred on the origin), so it
    // pierces the plate with a millimetre of overhang each way.
    const bore = expectWireOk(
      await executeSpringrepCommand(runtime, {
        op: "sweep.extrude",
        args: {
          loop: BORE_LOOP,
          height: 10,
          direction: 1,
          placement: {
            rotation: { axis: [0, 0, 1], angle: 0 },
            translation: { x: 0, y: 0, z: -1 },
          },
        },
      }),
    );
    const cut = expectWireOk(
      await executeSpringrepCommand(runtime, {
        op: "boolean.difference",
        args: { target: plate.solid, tools: [bore.solid] },
      }),
    );
    // Six plate faces (top and bottom pierced, still one face each) plus
    // the bore's single cylindrical face — the native suite's own count.
    expect(cut.faces).toBe(7);
    const volume = expectWireOk(
      await executeSpringrepCommand(runtime, {
        op: "measure.volume",
        args: { solid: cut.solid },
      }),
    ).value;
    assertVolumeClose(
      volume,
      60 * 40 * 8 - Math.PI * 12 * 12 * 8,
      EXACT_VOLUME_TOLERANCE,
    );
    const area = expectWireOk(
      await executeSpringrepCommand(runtime, {
        op: "measure.area",
        args: { solid: cut.solid },
      }),
    ).value;
    assertAreaClose(
      area,
      2 * (60 * 40 - Math.PI * 12 * 12) +
        2 * (60 * 8 + 40 * 8) +
        Math.PI * 12 * 2 * 8,
      EXACT_VOLUME_TOLERANCE,
    );
  });

  it("measures the box primitive exactly through the kernel", async () => {
    const kernel = await nodeKernel();
    expect(kernel.id).toBe(SPRINGREP_KERNEL_ID);
    expect(kernel.capabilities).toBe(SPRINGREP_KERNEL_CAPABILITIES);
    expect(Object.isFrozen(kernel.capabilities)).toBe(true);
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(30),
        depth: length(20),
        height: length(10),
      }),
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(box)),
      6000,
      EXACT_VOLUME_TOLERANCE,
    );
    assertAreaClose(
      unwrapKernelResult(kernel.area(box)),
      2200,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(box)), {
      min: [0, 0, 0],
      max: [30, 20, 10],
    });
    assertTessellationValid(unwrapKernelResult(kernel.tessellate(box)), {
      bounds: { min: [0, 0, 0], max: [30, 20, 10] },
    });
  });

  it("moves bounds by translation and scales volumes exactly", async () => {
    const kernel = await nodeKernel();
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(30),
        depth: length(20),
        height: length(10),
      }),
    );
    const moved = unwrapKernelResult(
      kernel.transform(box, { x: length(10), y: length(5), z: length(-2) }),
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(moved)), {
      min: [10, 5, -2],
      max: [40, 25, 8],
    });
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(moved)),
      6000,
      EXACT_VOLUME_TOLERANCE,
    );
    // The source stays untouched (the contract's pure-function discipline).
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(box)), {
      min: [0, 0, 0],
      max: [30, 20, 10],
    });
    // A quarter turn about z through the world origin, then no translation:
    // the [0..30] × [0..20] footprint lands at [−20..0] × [0..30].
    const rotated = unwrapKernelResult(
      kernel.transform(box, {
        x: length(0),
        y: length(0),
        z: length(0),
        rotation: { axis: [0, 0, 1], angle: angle(Math.PI / 2) },
      }),
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(rotated)), {
      min: [-20, 0, 0],
      max: [0, 30, 10],
    });
    // The Phase 41 uniform scale: ×2 about the world origin scales bounds
    // by 2 and volume by 8 (the native suite's own fixture).
    const scaled = unwrapKernelResult(
      kernel.transform(box, {
        x: length(0),
        y: length(0),
        z: length(0),
        scale: 2,
      }),
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(scaled)), {
      min: [0, 0, 0],
      max: [60, 40, 20],
    });
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(scaled)),
      48000,
      EXACT_VOLUME_TOLERANCE,
    );
  });

  it("mirrors volume-equal with reflected bounds", async () => {
    const kernel = await nodeKernel();
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(30),
        depth: length(20),
        height: length(10),
      }),
    );
    const mirrored = unwrapKernelResult(
      kernel.mirror(box, { axis: "x", offset: length(0) }),
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(mirrored)),
      6000,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(mirrored)), {
      min: [-30, 0, 0],
      max: [0, 20, 10],
    });
  });

  it("answers the boolean analytics exactly", async () => {
    const kernel = await nodeKernel();
    const left = unwrapKernelResult(
      kernel.createBox({
        width: length(10),
        depth: length(10),
        height: length(10),
      }),
    );
    const right = unwrapKernelResult(
      kernel.transform(left, { x: length(20), y: length(0), z: length(0) }),
    );
    const joined = unwrapKernelResult(kernel.union([left, right]));
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(joined)),
      2000,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(joined)), {
      min: [0, 0, 0],
      max: [30, 10, 10],
    });
    // Disjoint intersection: the empty solid is a real handle — volume 0,
    // empty soup, and `bounds` refusing `kernel/bounds-empty`.
    const disjoint = unwrapKernelResult(kernel.intersect([left, right]));
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(disjoint)),
      0,
      EXACT_VOLUME_TOLERANCE,
    );
    assertTessellationValid(unwrapKernelResult(kernel.tessellate(disjoint)), {
      requireTriangles: false,
    });
    expectKernelFailure(
      kernel.bounds(disjoint),
      "kernel/bounds-empty",
      "bounds of the empty solid",
    );
    // The plate-with-bore through the KERNEL surface: box minus a moved
    // cylinder — the same analytics the command-layer fixture pins.
    const plate = unwrapKernelResult(
      kernel.createBox({
        width: length(60),
        depth: length(40),
        height: length(8),
      }),
    );
    const bore = unwrapKernelResult(
      kernel.createCylinder({ radius: length(12), height: length(10) }),
    );
    const seatedBore = unwrapKernelResult(
      kernel.transform(bore, {
        x: length(30),
        y: length(20),
        z: length(-1),
      }),
    );
    const cut = unwrapKernelResult(kernel.subtract(plate, [seatedBore]));
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(cut)),
      60 * 40 * 8 - Math.PI * 12 * 12 * 8,
      EXACT_VOLUME_TOLERANCE,
    );
    assertAreaClose(
      unwrapKernelResult(kernel.area(cut)),
      2 * (60 * 40 - Math.PI * 12 * 12) +
        2 * (60 * 8 + 40 * 8) +
        Math.PI * 12 * 2 * 8,
      EXACT_VOLUME_TOLERANCE,
    );
  });

  it("rejects disposed and foreign handles with kernel/solid-not-owned", async () => {
    const kernel = await nodeKernel();
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(10),
        depth: length(10),
        height: length(10),
      }),
    );
    kernel.dispose(box);
    expectKernelFailure(
      kernel.volume(box),
      "kernel/solid-not-owned",
      "volume of a disposed handle",
    );
    expectKernelFailure(
      kernel.bounds(box),
      "kernel/solid-not-owned",
      "bounds of a disposed handle",
    );
    // Disposal never fails and is idempotent.
    kernel.dispose(box);
    // Ownership is per kernel INSTANCE, even over the shared arena.
    const other = await nodeKernel();
    const live = unwrapKernelResult(
      kernel.createBox({
        width: length(10),
        depth: length(10),
        height: length(10),
      }),
    );
    expectKernelFailure(
      other.volume(live),
      "kernel/solid-not-owned",
      "volume through a foreign kernel instance",
    );
  });

  it("refuses malformed input with the contract's specific codes", async () => {
    const kernel = await nodeKernel();
    expectKernelFailure(
      kernel.createBox({
        width: length(-1),
        depth: length(10),
        height: length(10),
      }),
      "kernel/invalid-length",
      "createBox with a negative width",
    );
    expectKernelFailure(
      kernel.createCone({
        bottomRadius: length(5),
        topRadius: length(-1),
        height: length(10),
      }),
      "kernel/invalid-length",
      "createCone with a negative top radius",
    );
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(10),
        depth: length(10),
        height: length(10),
      }),
    );
    expectKernelFailure(
      kernel.union([box]),
      "kernel/invalid-operands",
      "union with one operand",
    );
    expectKernelFailure(
      kernel.subtract(box, []),
      "kernel/invalid-operands",
      "subtract with no tools",
    );
    expectKernelFailure(
      kernel.transform(box, {
        x: length(1),
        y: length(0),
        z: length(0),
        rotation: { axis: [0, 0, 0], angle: angle(1) },
      }),
      "kernel/invalid-rotation",
      "transform with a zero rotation axis",
    );
    expectKernelFailure(
      kernel.transform(box, {
        x: length(1),
        y: length(0),
        z: length(0),
        scale: 0,
      }),
      "kernel/invalid-length",
      "transform with a zero scale",
    );
  });

  it("declines not-yet-implemented ops with kernel/unsupported-operation", async () => {
    const kernel = await nodeKernel();
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(10),
        depth: length(10),
        height: length(10),
      }),
    );
    expectKernelFailure(
      kernel.intersectionCurve({
        kind: "solid-solid",
        target: box,
        tool: box,
      }),
      "kernel/unsupported-operation",
      "intersectionCurve (capability false until a later sub-phase)",
    );
    // The sweep family landed (2b), the blends/edits/section/local face
    // ops landed (2c), and the drawing view landed (2e): those calls no
    // longer decline — their suites pin the exact analytics instead. The
    // drawing view answers a REAL projection now (the exact top-view
    // bounds of the smoke box).
    const view = unwrapKernelResult(
      kernel.drawingView({ target: box, eye: [0, 0, 1], up: [0, 1, 0] }),
      "drawingView",
    );
    expect(view.fidelity).toBe("hlr-exact");
    expect(view.bounds?.minU).toBeCloseTo(0, 9);
    expect(view.bounds?.maxU).toBeCloseTo(10, 9);
    expect(view.bounds?.minV).toBeCloseTo(0, 9);
    expect(view.bounds?.maxV).toBeCloseTo(10, 9);
    expect(kernel.capabilities.sweep).toBe(true);
    expect(kernel.capabilities.loft).toBe(true);
    expect(kernel.capabilities.fillet).toBe(true);
  });
});
