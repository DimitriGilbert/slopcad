/**
 * The SpringRep blend/edit/section suite (Phase 2c): the fillet/chamfer
 * blends, the shell/thicken hollows, the local face operations, and the
 * section through the KERNEL methods, over the real committed wasm.
 * SpringRep's geometry is exact B-rep, so every fixture pins the analytic
 * value at the exact tolerance — the corner blend's removed prism
 * `r²(1−π/4)·L` (opposite pairs sum exactly), the chamfer's
 * `d²/2·L`, the open hollow's `(W−2t)(D−2t)(H−t)` cavity, the closed
 * hollow's `V − V_inset`, the moved face's prism delta `A·(n̂·d⃗)`, the
 * oblique replace's 45° wedge, and the section's half volume with its
 * exact cross-section measure. The structured refusals pin the contract's
 * per-op codes: the ordinal batteries (`kernel/invalid-operands`,
 * `kernel/invalid-length`), the stale-reference signatures
 * (`kernel/fillet-edge-unknown`, `kernel/chamfer-edge-unknown`,
 * `kernel/shell-face-unknown`, `kernel/faceop-face-unknown`), the
 * unfittable-blade refusals (`kernel/fillet-failed`,
 * `kernel/chamfer-failed`, `kernel/shell-failed`,
 * `kernel/thicken-failed`), the local-face honesty declines
 * (`kernel/unsupported-operation` verbatim for the oblique move and the
 * universal `deleteFace`), and the sheet discipline (every
 * solid-consuming op declines a sheet target structurally).
 */

import { angle, length } from "@slopcad/cad-core";
import {
  type GeometryKernel,
  type KernelSolid,
  type ProfilePlacementInput,
  assertBoundsEqual,
  assertVolumeClose,
  expectKernelFailure,
  unwrapKernelResult,
} from "@slopcad/cad-kernel";
import { EXACT_VOLUME_TOLERANCE } from "@slopcad/cad-kernel/contract-suite";
import { describe, expect, it } from "vitest";

import {
  type SpringrepRuntime,
  createSpringrepNodeRuntime,
  executeSpringrepCommand,
  runSpringrepCommand,
  springrepKernelFromRuntime,
} from "./index";

/** The identity profile placement (the fixtures' world frame). */
const IDENTITY_PLACEMENT: ProfilePlacementInput = {
  rotation: { axis: [0, 0, 1], angle: angle(0) },
  translation: { x: length(0), y: length(0), z: length(0) },
};

/**
 * The contract's fixture box: 30 × 20 × 10 from the min corner at the
 * origin — the blend/edit analytic anchors' shared extents.
 */
function box(
  kernel: GeometryKernel,
  width = 30,
  depth = 20,
  height = 10,
): KernelSolid {
  return unwrapKernelResult(
    kernel.createBox({
      width: length(width),
      depth: length(depth),
      height: length(height),
    }),
    "createBox fixture",
  );
}

/**
 * A kernel over the shared node runtime, with the runtime itself — the
 * wasm instance is cached per JavaScript context, so the kernel's arena
 * and a raw-command probe share one handle space.
 */
async function nodeKernel(): Promise<{
  kernel: GeometryKernel;
  runtime: SpringrepRuntime;
}> {
  const runtime = await createSpringrepNodeRuntime();
  return { kernel: springrepKernelFromRuntime(runtime), runtime };
}

/**
 * The fixture box's snapshot ordinals: the vertical edges (length =
 * height — exactly 4 on a box) and the top face (centroid z = height).
 *
 * Ordinals are resolved over a raw-command PROBE box (same
 * `primitive.box` op, same extents, disposed afterwards): the wrapper's
 * snapshot walk is deterministic per primitive op and dimensions — the
 * README's arena-is-the-walk discipline — so the probe's ordinals
 * address the kernel-built fixture's own snapshot. Every analytic volume
 * assertion below verifies the transfer (a wrong face or edge would
 * measure a different removed volume).
 */
async function boxOrdinals(
  runtime: SpringrepRuntime,
  width: number,
  depth: number,
  height: number,
): Promise<{ verticalEdges: readonly number[]; topFace: number }> {
  const built = await executeSpringrepCommand(runtime, {
    op: "primitive.box",
    args: { width, depth, height, featureId: "fixture.probe" },
  });
  if (!built.ok) {
    throw new Error(`the probe box failed to build: ${built.message}`);
  }
  const id = built.result.solid;
  const topology = await executeSpringrepCommand(runtime, {
    op: "solid.topology",
    args: { solid: id },
  });
  void runSpringrepCommand(runtime, {
    op: "solid.dispose",
    args: { solid: id },
  });
  if (!topology.ok) {
    throw new Error(`the probe topology failed: ${topology.message}`);
  }
  const verticalEdges = topology.result.edges
    .filter((edge) => Math.abs(edge.length - height) < 1e-9)
    .map((edge) => edge.ordinal);
  const topFace = topology.result.faces.find(
    (face) => Math.abs(face.centroid[2] - height) < 1e-9,
  )?.ordinal;
  if (verticalEdges.length !== 4 || topFace === undefined) {
    throw new Error(
      `the probe walk found ${String(verticalEdges.length)} vertical edges and top face ${String(topFace)}`,
    );
  }
  return { verticalEdges, topFace };
}

describe("springrep blends/edits/section family (phase 2c)", () => {
  it("fillets a corner edge to the analytic removed prism exactly", async () => {
    const { kernel, runtime } = await nodeKernel();
    const target = box(kernel);
    const { verticalEdges } = await boxOrdinals(runtime, 30, 20, 10);
    // One vertical edge, r = 3: the removed prism is r²(1−π/4)·L =
    // 9(1−π/4)·10 — the corner rounded over the edge's full 10 mm run.
    const rounded = unwrapKernelResult(
      kernel.fillet({
        target,
        edges: [verticalEdges[0] as number],
        radius: length(3),
      }),
      "fillet r=3 corner",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(rounded), "fillet volume"),
      6000 - 9 * (1 - Math.PI / 4) * 10,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(rounded)), {
      min: [0, 0, 0],
      max: [30, 20, 10],
    });
  });

  it("fillets an opposite vertical pair exactly (removed prisms sum)", async () => {
    const { kernel, runtime } = await nodeKernel();
    const target = box(kernel);
    const { verticalEdges } = await boxOrdinals(runtime, 30, 20, 10);
    // Two vertical edges, r = 2: the removed prisms are disjoint, so the
    // volumes sum exactly — 2 · 4(1−π/4)·10 off the 6000 box.
    const rounded = unwrapKernelResult(
      kernel.fillet({
        target,
        edges: [verticalEdges[0] as number, verticalEdges[2] as number],
        radius: length(2),
      }),
      "fillet opposite pair",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(rounded), "pair fillet volume"),
      6000 - 2 * 4 * (1 - Math.PI / 4) * 10,
      EXACT_VOLUME_TOLERANCE,
    );
  });

  it("refuses fillet batteries with the contract's codes", async () => {
    const { kernel, runtime } = await nodeKernel();
    const target = box(kernel);
    const { verticalEdges } = await boxOrdinals(runtime, 30, 20, 10);
    const edge = verticalEdges[0] as number;
    expectKernelFailure(
      kernel.fillet({ target, edges: [edge], radius: length(0) }),
      "kernel/invalid-length",
      "fillet with a zero radius",
    );
    expectKernelFailure(
      kernel.fillet({ target, edges: [edge], radius: length(-1) }),
      "kernel/invalid-length",
      "fillet with a negative radius",
    );
    expectKernelFailure(
      kernel.fillet({ target, edges: [], radius: length(2) }),
      "kernel/invalid-operands",
      "fillet with an empty edge list",
    );
    expectKernelFailure(
      kernel.fillet({ target, edges: [edge, edge], radius: length(2) }),
      "kernel/invalid-operands",
      "fillet with a duplicate edge ordinal",
    );
    const stale = expectKernelFailure(
      kernel.fillet({ target, edges: [999], radius: length(2) }),
      "kernel/fillet-edge-unknown",
      "fillet with an unknown edge ordinal",
    );
    // The stale-reference signature always names the offending ordinal.
    expect(stale.message).toContain("999");
    // r = 25 takes a whole 10 mm-tall face: SpringRep's structured
    // refusal, refined to the contract's fillet failure.
    expectKernelFailure(
      kernel.fillet({ target, edges: [edge], radius: length(25) }),
      "kernel/fillet-failed",
      "fillet with a whole-face radius",
    );
  });

  it("chamfers the analytic corner prism exactly", async () => {
    const { kernel, runtime } = await nodeKernel();
    const target = box(kernel);
    const { verticalEdges } = await boxOrdinals(runtime, 30, 20, 10);
    // The symmetric bevel d = 2 removes the corner prism d²/2·L =
    // 2·10 off the 6000 box.
    const beveled = unwrapKernelResult(
      kernel.chamfer({
        target,
        edges: [verticalEdges[0] as number],
        distance: length(2),
      }),
      "chamfer d=2 corner",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(beveled), "chamfer volume"),
      6000 - ((2 * 2) / 2) * 10,
      EXACT_VOLUME_TOLERANCE,
    );
    // The chamfer's own stale-edge signature (the fillet's, verbatim).
    expectKernelFailure(
      kernel.chamfer({ target, edges: [999], distance: length(2) }),
      "kernel/chamfer-edge-unknown",
      "chamfer with an unknown edge ordinal",
    );
    expectKernelFailure(
      kernel.chamfer({
        target,
        edges: [verticalEdges[0] as number],
        distance: length(0),
      }),
      "kernel/invalid-length",
      "chamfer with a zero distance",
    );
    expectKernelFailure(
      kernel.chamfer({ target, edges: [], distance: length(2) }),
      "kernel/invalid-operands",
      "chamfer with an empty edge list",
    );
  });

  it("shells the open hollow exactly at the analytic cavity", async () => {
    const { kernel, runtime } = await nodeKernel();
    const target = box(kernel);
    const { topFace } = await boxOrdinals(runtime, 30, 20, 10);
    // Opened at the top face, t = 2: the walls grown inward from every
    // kept face measure the analytic hollow
    // W·D·H − (W−2t)(D−2t)(H−t) = 6000 − 26·16·8 (the cavity itself is
    // 26·16·8 = 3328; the hollow is what the walls keep of the box).
    const hollow = unwrapKernelResult(
      kernel.shell({ target, faces: [topFace], thickness: length(2) }),
      "shell t=2 top",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(hollow), "shell volume"),
      6000 - 26 * 16 * 8,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(hollow)), {
      min: [0, 0, 0],
      max: [30, 20, 10],
    });
    // t = 3: 6000 − (30−6)(20−6)(10−3) = 6000 − 24·14·7.
    const thicker = unwrapKernelResult(
      kernel.shell({
        target: box(kernel),
        faces: [(await boxOrdinals(runtime, 30, 20, 10)).topFace],
        thickness: length(3),
      }),
      "shell t=3 top",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(thicker), "thick shell volume"),
      6000 - 24 * 14 * 7,
      EXACT_VOLUME_TOLERANCE,
    );
  });

  it("refuses shell batteries with the contract's codes", async () => {
    const { kernel, runtime } = await nodeKernel();
    const target = box(kernel);
    const { topFace } = await boxOrdinals(runtime, 30, 20, 10);
    expectKernelFailure(
      kernel.shell({ target, faces: [], thickness: length(2) }),
      "kernel/invalid-operands",
      "shell with an empty face list",
    );
    expectKernelFailure(
      kernel.shell({ target, faces: [topFace], thickness: length(0) }),
      "kernel/invalid-length",
      "shell with a zero thickness",
    );
    expectKernelFailure(
      kernel.shell({ target, faces: [topFace], thickness: length(-2) }),
      "kernel/invalid-length",
      "shell with a negative thickness",
    );
    expectKernelFailure(
      kernel.shell({ target, faces: [999], thickness: length(2) }),
      "kernel/shell-face-unknown",
      "shell with an unknown face ordinal",
    );
    // t = 12 drives the walls through each other before the opening is
    // reached: SpringRep's structured refusal, refined to the shell
    // failure.
    expectKernelFailure(
      kernel.shell({ target, faces: [topFace], thickness: length(12) }),
      "kernel/shell-failed",
      "shell with a through-each-other thickness",
    );
  });

  it("thickens the closed hollow exactly (V − V_inset)", async () => {
    const { kernel } = await nodeKernel();
    const target = box(kernel);
    // No openings, t = 2: the closed hollow measures
    // 6000 − (30−4)(20−4)(10−4) = 6000 − 26·16·6.
    const hollow = unwrapKernelResult(
      kernel.thicken({ target, thickness: length(2) }),
      "thicken t=2",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(hollow), "thicken volume"),
      6000 - 26 * 16 * 6,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(hollow)), {
      min: [0, 0, 0],
      max: [30, 20, 10],
    });
    expectKernelFailure(
      kernel.thicken({ target, thickness: length(0) }),
      "kernel/invalid-length",
      "thicken with a zero thickness",
    );
    // t = 5 is half the smallest extent: the walls meet and the cavity
    // degenerates — the wrapper's post-condition refined to the thicken
    // failure.
    expectKernelFailure(
      kernel.thicken({ target, thickness: length(5) }),
      "kernel/thicken-failed",
      "thicken with a meeting-wall thickness",
    );
  });

  it("moves a planar face by the exact swept prism, both directions", async () => {
    const { kernel, runtime } = await nodeKernel();
    const target = box(kernel);
    const { topFace } = await boxOrdinals(runtime, 30, 20, 10);
    // +2 along +z on the 600 mm² top face: the fuse adds exactly
    // A·|d| = 1200 mm³.
    const grown = unwrapKernelResult(
      kernel.moveFace({
        target,
        face: topFace,
        direction: [0, 0, 1],
        distance: length(2),
      }),
      "moveFace +2",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(grown), "grown volume"),
      7200,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(grown)), {
      min: [0, 0, 0],
      max: [30, 20, 12],
    });
    // −2: the cut takes the same prism off.
    const shrunk = unwrapKernelResult(
      kernel.moveFace({
        target: box(kernel),
        face: topFace,
        direction: [0, 0, 1],
        distance: length(-2),
      }),
      "moveFace −2",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(shrunk), "shrunk volume"),
      4800,
      EXACT_VOLUME_TOLERANCE,
    );
  });

  it("refuses moveFace honestly: no-op, oblique, and stale face", async () => {
    const { kernel, runtime } = await nodeKernel();
    const target = box(kernel);
    const { topFace } = await boxOrdinals(runtime, 30, 20, 10);
    // A displacement perpendicular to the face sweeps no prism: the
    // contract's result no-op refusal, emitted directly.
    expectKernelFailure(
      kernel.moveFace({
        target,
        face: topFace,
        direction: [1, 0, 0],
        distance: length(2),
      }),
      "kernel/faceop-failed",
      "perpendicular moveFace",
    );
    // An oblique (in-plane) displacement is a sheared prism SpringRep's
    // facade cannot build exactly: the per-shape honesty decline,
    // surfaced verbatim as the structured unsupported answer (the
    // localFaceOps flag stays true — OCCT's deleteFace precedent).
    const oblique = expectKernelFailure(
      kernel.moveFace({
        target,
        face: topFace,
        direction: [1, 0, 1],
        distance: length(2),
      }),
      "kernel/unsupported-operation",
      "oblique moveFace",
    );
    expect(oblique.message).toContain("oblique");
    // A well-formed ordinal that names nothing: the stale-reference
    // signature.
    expectKernelFailure(
      kernel.moveFace({
        target,
        face: 999,
        direction: [0, 0, 1],
        distance: length(2),
      }),
      "kernel/faceop-face-unknown",
      "moveFace with an unknown face ordinal",
    );
  });

  it("replaces a face at a parallel station and at the 45° oblique plane", async () => {
    const { kernel, runtime } = await nodeKernel();
    const { topFace } = await boxOrdinals(runtime, 30, 20, 10);
    // A parallel plane at z = 8 is the station move: the top face moves
    // down 2 mm, cutting the exact prism (4800 mm³).
    const station = unwrapKernelResult(
      kernel.replaceFace({
        target: box(kernel),
        face: topFace,
        plane: {
          origin: { x: length(0), y: length(0), z: length(8) },
          normal: [0, 0, 1],
        },
      }),
      "replaceFace parallel z=8",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(station), "station volume"),
      4800,
      EXACT_VOLUME_TOLERANCE,
    );
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(station)), {
      min: [0, 0, 0],
      max: [30, 20, 8],
    });
    // The OCCT-parity 45° fixture: the plane through (15, 10, 7) with
    // normal (0, −√2/2, +√2/2) — the removed wedge above it measures
    // 2400 mm³ of the 6000 box (30 · [30 + (130 − 80)]), so the
    // re-closed solid keeps 3600.
    const oblique = unwrapKernelResult(
      kernel.replaceFace({
        target: box(kernel),
        face: topFace,
        plane: {
          origin: { x: length(15), y: length(10), z: length(7) },
          normal: [0, -Math.SQRT1_2, Math.SQRT1_2],
        },
      }),
      "replaceFace oblique 45°",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(oblique), "oblique volume"),
      3600,
      EXACT_VOLUME_TOLERANCE,
    );
  });

  it("surfaces the wrapper's universal deleteFace decline verbatim", async () => {
    const { kernel, runtime } = await nodeKernel();
    const target = box(kernel);
    const { topFace } = await boxOrdinals(runtime, 30, 20, 10);
    // The contract pins the decline on every kernel; the wrapper's own
    // reasoning surfaces verbatim, both heal modes.
    const healed = expectKernelFailure(
      kernel.deleteFace({ target, face: topFace, heal: true }),
      "kernel/unsupported-operation",
      "deleteFace with heal",
    );
    expect(healed.message).toContain("universally declined");
    expectKernelFailure(
      kernel.deleteFace({ target: box(kernel), face: topFace, heal: false }),
      "kernel/unsupported-operation",
      "deleteFace without heal",
    );
    // The ordinal is still resolved first (the OCCT discipline): a stale
    // reference surfaces as the stale-reference code even on a declined
    // call.
    expectKernelFailure(
      kernel.deleteFace({ target: box(kernel), face: 999, heal: true }),
      "kernel/faceop-face-unknown",
      "deleteFace with an unknown face ordinal",
    );
  });

  it("sections the exact half and measures the cross-section face", async () => {
    const { kernel } = await nodeKernel();
    const target = box(kernel);
    // The plane z = 5 keeping the −normal side: the cut solid is the
    // exact half (3000 mm³), the cross-section face the full 600 mm²
    // rectangle centred at (15, 10, 5).
    const cut = unwrapKernelResult(
      kernel.section({
        target,
        origin: [length(0), length(0), length(5)],
        normal: [0, 0, 1],
        keepSide: -1,
      }),
      "section z=5",
    );
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(cut.solid), "section volume"),
      3000,
      EXACT_VOLUME_TOLERANCE,
    );
    assertVolumeClose(cut.section.areaMm2, 600, EXACT_VOLUME_TOLERANCE);
    expect(cut.section.centroidMm[0]).toBeCloseTo(15, 6);
    expect(cut.section.centroidMm[1]).toBeCloseTo(10, 6);
    expect(cut.section.centroidMm[2]).toBeCloseTo(5, 6);
    assertBoundsEqual(unwrapKernelResult(kernel.bounds(cut.solid)), {
      min: [0, 0, 0],
      max: [30, 20, 5],
    });
    // A plane above the box, keeping its own (empty) side: the kept side
    // holds nothing — the structured miss.
    expectKernelFailure(
      kernel.section({
        target: box(kernel),
        origin: [length(0), length(0), length(15)],
        normal: [0, 0, 1],
        keepSide: 1,
      }),
      "kernel/section-empty",
      "section past every material point",
    );
    // Keeping the opposite side of the same plane holds the whole solid:
    // no cut exists, the same structured miss.
    expectKernelFailure(
      kernel.section({
        target: box(kernel),
        origin: [length(0), length(0), length(15)],
        normal: [0, 0, 1],
        keepSide: -1,
      }),
      "kernel/section-empty",
      "section holding the whole solid",
    );
  });

  it("declines a sheet target on every solid-consuming 2c op", async () => {
    const { kernel } = await nodeKernel();
    const sheet = unwrapKernelResult(
      kernel.createSheet({
        kind: "plane",
        placement: IDENTITY_PLACEMENT,
        uMin: length(0),
        uMax: length(10),
        vMin: length(0),
        vMax: length(10),
      }),
      "createSheet plane fixture",
    );
    expectKernelFailure(
      kernel.fillet({ target: sheet, edges: [0], radius: length(2) }),
      "kernel/unsupported-operation",
      "fillet on a sheet",
    );
    expectKernelFailure(
      kernel.chamfer({ target: sheet, edges: [0], distance: length(2) }),
      "kernel/unsupported-operation",
      "chamfer on a sheet",
    );
    expectKernelFailure(
      kernel.shell({ target: sheet, faces: [0], thickness: length(2) }),
      "kernel/unsupported-operation",
      "shell on a sheet",
    );
    expectKernelFailure(
      kernel.thicken({ target: sheet, thickness: length(2) }),
      "kernel/unsupported-operation",
      "thicken on a sheet",
    );
    expectKernelFailure(
      kernel.moveFace({
        target: sheet,
        face: 0,
        direction: [0, 0, 1],
        distance: length(2),
      }),
      "kernel/unsupported-operation",
      "moveFace on a sheet",
    );
    expectKernelFailure(
      kernel.replaceFace({
        target: sheet,
        face: 0,
        plane: {
          origin: { x: length(0), y: length(0), z: length(8) },
          normal: [0, 0, 1],
        },
      }),
      "kernel/unsupported-operation",
      "replaceFace on a sheet",
    );
    expectKernelFailure(
      kernel.section({
        target: sheet,
        origin: [length(0), length(0), length(5)],
        normal: [0, 0, 1],
        keepSide: -1,
      }),
      "kernel/unsupported-operation",
      "section on a sheet",
    );
  });

  it("declares the 2c capabilities honestly", async () => {
    const { kernel } = await nodeKernel();
    expect(kernel.capabilities.fillet).toBe(true);
    expect(kernel.capabilities.chamfer).toBe(true);
    expect(kernel.capabilities.shell).toBe(true);
    expect(kernel.capabilities.thicken).toBe(true);
    expect(kernel.capabilities.section).toBe(true);
    expect(kernel.capabilities.localFaceOps).toBe(true);
    // The draft composition does not exist: the wrapper's sweep.extrude
    // declines a non-zero taper itself and carries no draft command.
    expect(kernel.capabilities.extrudeTaper).toBe(false);
  });
});
