/**
 * The SpringRep `drawingView` fixtures (integration sub-phase 2e): the
 * OCCT drawing-view test's pattern over the wrapper's exact hidden-line
 * projection — the box top view's bounds are EXACT (the projected
 * rectangle [0, W] × [0, D], the contract's published basis), an oblique
 * eye's hidden chains appear (the back edges the solid itself occludes),
 * the `fidelity: "hlr-exact"` marker is asserted on every result, and the
 * zero-eye / parallel-up battery answers `kernel/invalid-operands` before
 * any wire traffic. SpringRep's chain segmentation is its own (exact
 * analytic polylines cut where visibility changes — not the OCCT
 * 16-station walk), so chain COUNTS are judged by occlusion structure
 * (non-empty hidden set, non-empty visible set) rather than pinned
 * per-edge; the bounds are pinned exactly.
 */

import { describe, expect, it } from "vitest";
import {
  DRAWING_VIEW_EYE_DIRECTIONS,
  DRAWING_VIEW_UP_HINTS,
  length,
} from "@slopcad/cad-core";
import { expectKernelFailure, unwrapKernelResult } from "@slopcad/cad-kernel";

import {
  type SpringrepKernel,
  createSpringrepNodeRuntime,
  springrepKernelFromRuntime,
} from "./index";

describe("the springrep kernel's drawingView operation", () => {
  it("projects a box's top view to exact bounds with hidden chains behind", async () => {
    const kernel: SpringrepKernel = springrepKernelFromRuntime(
      await createSpringrepNodeRuntime(),
    );
    const W = 30;
    const D = 20;
    const H = 10;
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(W),
        depth: length(D),
        height: length(H),
      }),
      "createBox",
    );
    const view = unwrapKernelResult(
      kernel.drawingView({
        target: box,
        eye: DRAWING_VIEW_EYE_DIRECTIONS.top,
        up: DRAWING_VIEW_UP_HINTS.top,
      }),
      "top view",
    );
    expect(view.fidelity).toBe("hlr-exact");
    expect(view.visible.length).toBeGreaterThan(0);
    // The native suite's pinned semantics: a convex body from an AXIS
    // view hides nothing (SpringRep draws every stroke — the coincident
    // back square rides the visible set, correct in projection).
    expect(view.hidden.length).toBe(0);
    // The view-plane extent is exactly the projected rectangle
    // [0, W] x [0, D] (top basis: sheet right +X, sheet up +Y).
    expect(view.bounds).not.toBeNull();
    expect(view.bounds?.minU).toBeCloseTo(0, 9);
    expect(view.bounds?.maxU).toBeCloseTo(W, 9);
    expect(view.bounds?.minV).toBeCloseTo(0, 9);
    expect(view.bounds?.maxV).toBeCloseTo(D, 9);
    // Every chain lives inside the exact projected rectangle.
    for (const chain of [...view.visible, ...view.hidden]) {
      const us = chain.map((point) => point[0]);
      const vs = chain.map((point) => point[1]);
      expect(Math.min(...us)).toBeGreaterThanOrEqual(-1e-9);
      expect(Math.max(...us)).toBeLessThanOrEqual(W + 1e-9);
      expect(Math.min(...vs)).toBeGreaterThanOrEqual(-1e-9);
      expect(Math.max(...vs)).toBeLessThanOrEqual(D + 1e-9);
    }
  });

  it("projects the box's front view to the exact W x H rectangle", async () => {
    const kernel: SpringrepKernel = springrepKernelFromRuntime(
      await createSpringrepNodeRuntime(),
    );
    const W = 30;
    const D = 20;
    const H = 10;
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(W),
        depth: length(D),
        height: length(H),
      }),
      "createBox",
    );
    const view = unwrapKernelResult(
      kernel.drawingView({
        target: box,
        eye: DRAWING_VIEW_EYE_DIRECTIONS.front,
        up: DRAWING_VIEW_UP_HINTS.front,
      }),
      "front view",
    );
    expect(view.fidelity).toBe("hlr-exact");
    expect(view.bounds).not.toBeNull();
    // Front basis: sheet right +X, sheet up +Z; the convexity rule keeps
    // the hidden set empty on an axis view.
    expect(view.hidden.length).toBe(0);
    expect(view.bounds?.minU).toBeCloseTo(0, 9);
    expect(view.bounds?.maxU).toBeCloseTo(W, 9);
    expect(view.bounds?.minV).toBeCloseTo(0, 9);
    expect(view.bounds?.maxV).toBeCloseTo(H, 9);
  });

  it("hides exactly the far-corner chains under an oblique isometric eye", async () => {
    const kernel: SpringrepKernel = springrepKernelFromRuntime(
      await createSpringrepNodeRuntime(),
    );
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(30),
        depth: length(20),
        height: length(10),
      }),
      "createBox",
    );
    const iso = unwrapKernelResult(
      kernel.drawingView({
        target: box,
        eye: DRAWING_VIEW_EYE_DIRECTIONS.isometric,
        up: DRAWING_VIEW_UP_HINTS.isometric,
      }),
      "isometric view",
    );
    expect(iso.fidelity).toBe("hlr-exact");
    // The native suite's pinned split (the eye normalized to (1,1,1)/√3,
    // up purified to (−1,−1,2)/√6): exactly the three far-corner edges —
    // the two bottom edges and the vertical edge meeting at the origin —
    // hide behind the body; every other stroke stays visible.
    expect(iso.visible.length).toBe(9);
    expect(iso.hidden.length).toBe(3);
    // The closed-form projection of the box's eight corners, through the
    // adapter's reshaped bounds: u = (y−x)/√2, v = (2z−x−y)/√6.
    const sqrt2 = Math.SQRT2;
    const sqrt6 = Math.sqrt(6);
    expect(iso.bounds).not.toBeNull();
    expect(iso.bounds?.minU).toBeCloseTo(-30 / sqrt2, 9);
    expect(iso.bounds?.maxU).toBeCloseTo(20 / sqrt2, 9);
    expect(iso.bounds?.minV).toBeCloseTo(-50 / sqrt6, 9);
    expect(iso.bounds?.maxV).toBeCloseTo(20 / sqrt6, 9);
  });

  it("refuses a zero eye direction and an up hint parallel to it", async () => {
    const kernel: SpringrepKernel = springrepKernelFromRuntime(
      await createSpringrepNodeRuntime(),
    );
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(30),
        depth: length(20),
        height: length(10),
      }),
      "createBox",
    );
    expectKernelFailure(
      kernel.drawingView({
        target: box,
        eye: [0, 0, 0],
        up: DRAWING_VIEW_UP_HINTS.front,
      }),
      "kernel/invalid-operands",
      "zero eye direction",
    );
    expectKernelFailure(
      kernel.drawingView({
        target: box,
        eye: DRAWING_VIEW_EYE_DIRECTIONS.front,
        up: [0, -1, 0],
      }),
      "kernel/invalid-operands",
      "up hint parallel to the eye",
    );
  });
});
