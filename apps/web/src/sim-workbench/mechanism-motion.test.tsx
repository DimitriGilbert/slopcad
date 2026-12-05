/**
 * The mechanism-motion surface's tests (Phase 67c, extended — the 3D
 * scene half): the pure derivation over a completed dynamics run —
 * the joint histories drive `applyMotionJoint` (the assembly-motion
 * surface's own function, degrees on the revolute, millimetres on the
 * slider) and the poses follow the slider-crank closure (the rod's
 * far end meeting the piston's pin on the centreline at every
 * sample); the OCCURRENCE transforms fold the same per-sample poses
 * onto the real bodies for both mechanism demos (the slider's
 * joint-frame-authored bodies and the 2-stroke's mixed convention —
 * the crank world-authored at TDC, the rod and piston pin-local under
 * their pin placements); the scene projection re-places the settled
 * bodies through the assembly-motion composition; and the panel
 * renders the scrub surface deterministically.
 */

import { cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  createBodyId,
  createRenderProjection,
  projectTessellation,
  resolveAssemblyInstances,
  transformPlacementPoint,
  type OccurrenceId,
  type PlacementTransform,
  type RenderCamera,
} from "@slopcad/cad-core";
import type { Tessellation } from "@slopcad/cad-kernel";
import type { SimResult } from "@slopcad/sim-core";
import { twoStrokeLayout } from "@slopcad/docs-examples/cadjsx/two-stroke-engine";

import {
  MechanismMotionPanel,
  mechanismMotionOf,
  mechanismOccurrenceTransforms,
  mechanismSceneProjection,
  mechanismSceneStamp,
  TWO_STROKE_MECHANISM_SPEC,
  type MechanismMotion,
} from "./mechanism-motion";
import {
  SLIDER_DEMO,
  SLIDER_JOINT_IDS,
  SLIDER_OCCURRENCE_IDS,
  sliderCrankDemoDocument,
} from "./slider-crank-demo";
import {
  TWO_STROKE_DEMO,
  TWO_STROKE_JOINT_IDS,
  TWO_STROKE_OCCURRENCE_IDS,
  twoStrokeDemoDocument,
} from "./two-stroke-demo";

afterEach(cleanup);

/** The closure relation: the piston pin's x at a crank angle, mm. */
function pistonPinXMm(crankAngleRad: number): number {
  const r = SLIDER_DEMO.crankRadiusMm;
  const l = SLIDER_DEMO.rodLengthMm;
  return (
    r * Math.cos(crankAngleRad) +
    Math.sqrt(Math.max(0, l * l - r * r * Math.sin(crankAngleRad) ** 2))
  );
}

/** A result shaped like the dynamics engine's histories. */
function motionResult(): SimResult {
  const times: number[] = [];
  const crank: number[] = [];
  const conrod: number[] = [];
  const slide: number[] = [];
  const r = SLIDER_DEMO.crankRadiusMm / 1000;
  const l = SLIDER_DEMO.rodLengthMm / 1000;
  for (let index = 0; index < 8; index += 1) {
    const theta = (index / 8) * 2 * Math.PI * 0.75;
    times.push(index * 0.04);
    crank.push(theta);
    // The conrod's relative angle: the closure's rod angle minus θ.
    const pinX = r * Math.cos(theta);
    const pinY = r * Math.sin(theta);
    const pistonX =
      r * Math.cos(theta) +
      Math.sqrt(Math.max(0, l * l - r * r * Math.sin(theta) ** 2));
    const rodAngle = Math.atan2(-pinY, pistonX - pinX);
    conrod.push(rodAngle - theta);
    slide.push(pistonX - (r + l));
  }
  return {
    summary: {
      schemaVersion: 1,
      scenarioSnapshotHash: "motion-test",
      status: "completed",
      regime: { qualitative: [] },
      quantities: [],
    },
    fields: [],
    histories: [
      { name: "time", unit: "s", samples: times },
      {
        name: `joint:${String(SLIDER_JOINT_IDS.crank)}:dof0:position`,
        unit: "rad",
        samples: crank,
      },
      {
        name: `joint:${String(SLIDER_JOINT_IDS.conrod)}:dof0:position`,
        unit: "rad",
        samples: conrod,
      },
      {
        name: `joint:${String(SLIDER_JOINT_IDS.slide)}:dof0:position`,
        unit: "m",
        samples: slide,
      },
    ],
  };
}

const TWO_STROKE_LAYOUT = twoStrokeLayout(TWO_STROKE_DEMO);

/**
 * A result shaped like the 2-stroke run's histories: the crank pin
 * rides +y at θ = 0 (pin direction 90°), the piston slides the +y
 * bore, and the conrod history carries the engine's joint-frame
 * angle (the rod's absolute direction minus θ and the 90° authored
 * rest direction).
 */
function twoStrokeMotionResult(): SimResult {
  const times: number[] = [];
  const crank: number[] = [];
  const conrod: number[] = [];
  const slide: number[] = [];
  const r = TWO_STROKE_LAYOUT.crankRadiusMm;
  const l = TWO_STROKE_DEMO.rodLengthMm;
  for (let index = 0; index < 8; index += 1) {
    const theta = (index / 8) * 2 * Math.PI * 0.75;
    times.push(index * 0.02);
    crank.push(theta);
    const pinX = -r * Math.sin(theta);
    const pinY = r * Math.cos(theta);
    const wristY =
      r * Math.cos(theta) +
      Math.sqrt(Math.max(0, l * l - r * r * Math.sin(theta) ** 2));
    const rodAbsolute = Math.atan2(wristY - pinY, -pinX);
    conrod.push(rodAbsolute - theta - Math.PI / 2);
    slide.push((wristY - TWO_STROKE_LAYOUT.wristYMm) / 1000);
  }
  return {
    summary: {
      schemaVersion: 1,
      scenarioSnapshotHash: "motion-2t-test",
      status: "completed",
      regime: { qualitative: [] },
      quantities: [],
    },
    fields: [],
    histories: [
      { name: "time", unit: "s", samples: times },
      {
        name: `joint:${String(TWO_STROKE_JOINT_IDS.main)}:dof0:position`,
        unit: "rad",
        samples: crank,
      },
      {
        name: `joint:${String(TWO_STROKE_JOINT_IDS.pin)}:dof0:position`,
        unit: "rad",
        samples: conrod,
      },
      {
        name: `joint:${String(TWO_STROKE_JOINT_IDS.slide)}:dof0:position`,
        unit: "m",
        samples: slide,
      },
    ],
  };
}

/** The resolved occurrence placements of a demo document, keyed by id. */
function placementsOf(
  document: ReturnType<typeof sliderCrankDemoDocument>,
): Map<OccurrenceId, PlacementTransform> {
  const resolution = resolveAssemblyInstances(document);
  if (!resolution.ok) {
    throw new Error(
      `the demo occurrences did not resolve: ${resolution.error.message}`,
    );
  }
  const placements = new Map<OccurrenceId, PlacementTransform>();
  for (const instance of resolution.instances) {
    const root = instance.path[0];
    if (root !== undefined) placements.set(root, instance.transform);
  }
  return placements;
}

/** One point mapped through a transform, asserted componentwise. */
function expectPoint(
  transform: PlacementTransform,
  local: readonly [number, number, number],
  expected: readonly [number, number, number],
): void {
  const [x, y, z] = transformPlacementPoint(transform, [...local]);
  expect(x).toBeCloseTo(expected[0], 6);
  expect(y).toBeCloseTo(expected[1], 6);
  expect(z).toBeCloseTo(expected[2], 6);
}

/** The panel's controlled harness: the page's own owner pattern. */
function PanelHarness({ motion }: { readonly motion: MechanismMotion }) {
  const [sample, setSample] = useState(0);
  return (
    <MechanismMotionPanel
      motion={motion}
      sample={sample}
      onSample={setSample}
    />
  );
}

describe("the mechanism-motion derivation", () => {
  it("derives one pose per sample, the rod meeting the piston pin", () => {
    const motion = mechanismMotionOf(motionResult());
    if (motion === null) throw new Error("the motion derivation declined");
    expect(motion.poses).toHaveLength(8);
    expect(motion.jointPoses).toHaveLength(8);
    // The ROD's far edge midpoint (corners 1 and 2 sit at the far end)
    // must meet the PISTON's centreline position at every sample —
    // the closure the assembly-motion composition preserves.
    for (const [index, pose] of motion.poses.entries()) {
      const rodFar = ((pose.rod[1]?.[0] ?? 0) + (pose.rod[2]?.[0] ?? 0)) / 2;
      const rodFarY = ((pose.rod[1]?.[1] ?? 0) + (pose.rod[2]?.[1] ?? 0)) / 2;
      const crankAngle = motion.crankAngleRad[index] ?? 0;
      // Back to world mm from the panel's pixels.
      const worldX = (rodFar - 30) / 1.8;
      const worldY = (75 - rodFarY) / 1.8;
      expect(Math.abs(worldY)).toBeLessThan(1e-6);
      expect(Math.abs(worldX - pistonPinXMm(crankAngle))).toBeLessThan(1e-6);
    }
  });

  it("declines a result without the joint histories", () => {
    const result = motionResult();
    const stripped: SimResult = {
      ...result,
      histories: result.histories.filter((series) => series.name !== "time"),
    };
    expect(mechanismMotionOf(stripped)).toBeNull();
  });
});

describe("the per-sample occurrence transforms", () => {
  it("poses the slider demo's real bodies — crank turns, rod follows, piston slides", () => {
    const motion = mechanismMotionOf(motionResult());
    if (motion === null) throw new Error("the motion derivation declined");
    const placements = placementsOf(sliderCrankDemoDocument());
    const samples = mechanismOccurrenceTransforms(motion, placements);
    if (samples === null) throw new Error("the occurrence transforms declined");
    expect(samples).toHaveLength(motion.poses.length);
    const r = SLIDER_DEMO.crankRadiusMm;
    const l = SLIDER_DEMO.rodLengthMm;
    for (const [index, transforms] of samples.entries()) {
      const theta = motion.crankAngleRad[index] ?? 0;
      const pinX = r * Math.cos(theta);
      const pinY = r * Math.sin(theta);
      // The CRANK body (local origin on the main bearing, bar along
      // +x) carries its pin tip to the pin's world position.
      const crank = transforms.get(SLIDER_OCCURRENCE_IDS.crank);
      if (crank === undefined) throw new Error("the crank transform is absent");
      expectPoint(crank, [r, 0, 0], [pinX, pinY, 0]);
      // The ROD body (local origin ON the crank pin, bar along +x) has
      // its local origin ride the pin's world position — the pin
      // follow the 2D panel draws.
      const rod = transforms.get(SLIDER_OCCURRENCE_IDS.rod);
      if (rod === undefined) throw new Error("the rod transform is absent");
      expectPoint(rod, [0, 0, 0], [pinX, pinY, 0]);
      // …and its far end lands on the piston pin, on the slide axis.
      const rodFar = transformPlacementPoint(rod, [l, 0, 0]);
      expect(rodFar[1]).toBeCloseTo(0, 6);
      expect(rodFar[0]).toBeCloseTo(pistonPinXMm(theta), 6);
      // The PISTON body (centred on its wrist pin) slides the axis
      // with the run's own slide history.
      const piston = transforms.get(SLIDER_OCCURRENCE_IDS.piston);
      if (piston === undefined) {
        throw new Error("the piston transform is absent");
      }
      const slideMm = (motion.pistonSlideM[index] ?? 0) * 1000;
      expectPoint(piston, [0, 0, 0], [r + l + slideMm, 0, 0]);
      // The grounded base keeps its resolved placement verbatim.
      const base = transforms.get(SLIDER_OCCURRENCE_IDS.base);
      if (base === undefined) throw new Error("the base transform is absent");
      expectPoint(base, [65, 0, 0], [65, 0, 0]);
    }
  });

  it("poses the 2-stroke's bodies — the crank world-authored, rod and piston pin-local", () => {
    const result = twoStrokeMotionResult();
    const motion = mechanismMotionOf(result, TWO_STROKE_MECHANISM_SPEC);
    if (motion === null) throw new Error("the motion derivation declined");
    const placements = placementsOf(twoStrokeDemoDocument());
    const samples = mechanismOccurrenceTransforms(motion, placements);
    if (samples === null) throw new Error("the occurrence transforms declined");
    expect(samples).toHaveLength(motion.poses.length);
    const r = TWO_STROKE_LAYOUT.crankRadiusMm;
    // At the authored sample (θ = 0 — the march opens at TDC) the
    // world-authored crank and the grounded case sit exactly where the
    // document authored them: the correction folds the 90° rest
    // direction back out.
    const first = samples[0];
    if (first === undefined) throw new Error("the first sample is absent");
    for (const id of [
      TWO_STROKE_OCCURRENCE_IDS.crank,
      TWO_STROKE_OCCURRENCE_IDS.case,
    ]) {
      const transform = first.get(id);
      if (transform === undefined) throw new Error("a transform is absent");
      expectPoint(transform, [7, 13, -3], [7, 13, -3]);
    }
    // The ROD's pin-local body rides its crank-pin placement: at TDC
    // its transform IS the placement — the local origin lands on the
    // pin and the small end (local y = +rodLength) on the wrist axis.
    const firstRod = first.get(TWO_STROKE_OCCURRENCE_IDS.rod);
    if (firstRod === undefined) throw new Error("the rod transform is absent");
    expectPoint(firstRod, [0, 0, 0], [0, r, 0]);
    expectPoint(
      firstRod,
      [0, TWO_STROKE_DEMO.rodLengthMm, 0],
      [0, TWO_STROKE_LAYOUT.wristYMm, 0],
    );
    // The piston's pin-local body rides its wrist-pin placement: at
    // TDC its transform IS the placement — the local origin lands on
    // the pin (not the identity fold the world-authored parts take).
    const firstPiston = first.get(TWO_STROKE_OCCURRENCE_IDS.piston);
    if (firstPiston === undefined) {
      throw new Error("the piston transform is absent");
    }
    expectPoint(firstPiston, [0, 0, 0], [0, TWO_STROKE_LAYOUT.wristYMm, 0]);
    for (const [index, transforms] of samples.entries()) {
      const theta = motion.crankAngleRad[index] ?? 0;
      const pinX = -r * Math.sin(theta);
      const pinY = r * Math.cos(theta);
      // The crankshaft (pin authored at +y) rotates about its main
      // joint: the authored pin point sweeps the pin's world position.
      const crank = transforms.get(TWO_STROKE_OCCURRENCE_IDS.crank);
      if (crank === undefined) throw new Error("the crank transform is absent");
      expectPoint(crank, [0, r, 0], [pinX, pinY, 0]);
      // The rod's pin-local origin follows the crank pin; its small
      // end (local y = +rodLength) lands on the piston's wrist axis
      // (x = 0).
      const rod = transforms.get(TWO_STROKE_OCCURRENCE_IDS.rod);
      if (rod === undefined) throw new Error("the rod transform is absent");
      expectPoint(rod, [0, 0, 0], [pinX, pinY, 0]);
      const wrist = transformPlacementPoint(rod, [
        0,
        TWO_STROKE_DEMO.rodLengthMm,
        0,
      ]);
      const slideMm = (motion.pistonSlideM[index] ?? 0) * 1000;
      expect(wrist[0]).toBeCloseTo(0, 6);
      expect(wrist[1]).toBeCloseTo(TWO_STROKE_LAYOUT.wristYMm + slideMm, 6);
      // The piston translates along the bore only — x and z hold.
      // Its body is PIN-LOCAL (the wrist pin is the local origin), so
      // the local origin itself lands on the run's pin position.
      const piston = transforms.get(TWO_STROKE_OCCURRENCE_IDS.piston);
      if (piston === undefined) {
        throw new Error("the piston transform is absent");
      }
      expectPoint(
        piston,
        [0, 0, 0],
        [0, TWO_STROKE_LAYOUT.wristYMm + slideMm, 0],
      );
      // The grounded set never moves.
      const engineCase = transforms.get(TWO_STROKE_OCCURRENCE_IDS.case);
      if (engineCase === undefined) {
        throw new Error("the case transform is absent");
      }
      expectPoint(engineCase, [5, -5, 2], [5, -5, 2]);
    }
  });
});

describe("the mechanism scene projection", () => {
  const CAMERA: RenderCamera = {
    kind: "perspective",
    position: [420, -420, 320],
    target: [60, 40, 0],
    up: [0, 0, 1],
    fovDeg: 40,
  };
  /** A one-triangle soup per body id (the fixture's own minimal shape). */
  const SOUP: Tessellation = {
    positions: [0, 0, 0, 10, 0, 0, 0, 10, 0],
    indices: [0, 1, 2],
  };

  it("re-places the settled bodies under the sample transforms", () => {
    const document = sliderCrankDemoDocument();
    const resolution = resolveAssemblyInstances(document);
    if (!resolution.ok) throw new Error("the occurrences did not resolve");
    const sourceObjects = document.bodies.map((body) => {
      const projected = projectTessellation(body.id, SOUP);
      if (!projected.ok) throw new Error("the body did not project");
      return projected.value;
    });
    const source = createRenderProjection(sourceObjects, CAMERA);
    if (!source.ok) throw new Error("the source projection declined");
    const bodies = document.bodies.map((body) => ({
      bodyId: body.id,
      measurement: { tessellation: SOUP },
    }));
    const transforms = new Map<OccurrenceId, PlacementTransform>([
      [
        SLIDER_OCCURRENCE_IDS.crank,
        {
          rotation: [0, -1, 0, 1, 0, 0, 0, 0, 1],
          translation: [0, 0, 0],
        },
      ],
    ]);
    const projection = mechanismSceneProjection({
      instances: resolution.instances,
      bodies,
      transforms,
      source: source.value,
    });
    if (projection === null) throw new Error("the projection declined");
    // One placed instance per occurrence — each carrying the sample's
    // world transform as its occurrenceTransform data.
    expect(projection.objects).toHaveLength(resolution.instances.length);
    for (const object of projection.objects) {
      expect(object.occurrencePath).toBeDefined();
      expect(object.occurrenceTransform).toBeDefined();
    }
    const crankObject = projection.objects.find(
      (object) => object.bodyId === createBodyId("body_crank"),
    );
    if (crankObject === undefined) {
      throw new Error("the crank instance did not render");
    }
    // The crank's 90° turn: local (0,0,0) bounds' world box puts the
    // far corner where the transform sends it (x-flipped to y).
    expect(crankObject.occurrenceTransform?.rotation).toEqual([
      0, -1, 0, 1, 0, 0, 0, 0, 1,
    ]);
    // The camera passes through untouched.
    expect(projection.camera).toEqual(CAMERA);
    // The stamp is deterministic and carries the applied transforms.
    const stamp = mechanismSceneStamp(transforms);
    expect(stamp).toContain(String(SLIDER_OCCURRENCE_IDS.crank));
    expect(stamp).toBe(mechanismSceneStamp(transforms));
  });
});

describe("the mechanism-motion panel", () => {
  it("renders the scrub surface deterministically", () => {
    const motion = mechanismMotionOf(motionResult());
    if (motion === null) throw new Error("the motion derivation declined");
    const rendered = render(<PanelHarness motion={motion} />);
    const svg = rendered.getByTestId("workbench-sim-mechanism-motion");
    expect(svg).toBeDefined();
    const surface = rendered.container.querySelector("svg");
    if (surface === null) throw new Error("the panel carries no svg");
    expect(surface.getAttribute("data-sim-motion-sample")).toBe("0");
    expect(surface.getAttribute("data-sim-motion-samples")).toBe("8");
    const scrub = rendered.getByTestId("workbench-sim-motion-scrub");
    fireEvent.change(scrub, { target: { value: "5" } });
    expect(surface.getAttribute("data-sim-motion-sample")).toBe("5");
    const crankDeg = Number(
      surface.getAttribute("data-sim-motion-crank-deg") ?? "0",
    );
    expect(crankDeg).toBeCloseTo(
      ((motion.crankAngleRad[5] ?? 0) * 180) / Math.PI,
      3,
    );
    // Scrubbing back is deterministic (the same sample, the same pose).
    fireEvent.change(scrub, { target: { value: "0" } });
    expect(surface.getAttribute("data-sim-motion-sample")).toBe("0");
  });
});
