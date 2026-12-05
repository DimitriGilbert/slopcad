/**
 * The mechanism animation panel (Phase 67c): the ENGINE KINEMATICS
 * DEMO's motion surface — the assembly-motion path the dynamics run
 * drives. The run's own per-joint histories (crank angle, conrod
 * angle, piston slide per sample) become JOINT PARAMETERS through
 * cad-core's `applyMotionJoint` — the exact function the
 * `/workbench-assembly-motion` page composes occurrence placements
 * with — and the composed transforms place the mechanism's links in a
 * deterministic plan view (SVG-as-data, the fan chart's discipline).
 * A scrub input walks the samples: deterministic under scrub, exactly
 * the assembly-motion surface's own law — no ambient rAF loop, one
 * committed render per input event (law S6's spirit at the UI scale).
 *
 * Pure derivation: {@link mechanismMotionOf} maps a result's
 * histories + the demo's joint records into the sampled poses; the
 * panel renders them. The machine-readable surface:
 * `data-sim-motion-sample`, `data-sim-motion-samples`,
 * `data-sim-motion-crank-deg`, `data-sim-motion-slide-mm`, and
 * `data-sim-motion-time-s`.
 *
 * ## The 3D half: the real scene animates
 *
 * The same derivation also hands the REAL viewport the mechanism —
 * {@link mechanismOccurrenceTransforms} maps each sample into the
 * moving OCCURRENCES' world transforms, and
 * {@link mechanismSceneProjection} folds them through the
 * assembly-motion page's own composition (resolve the document's
 * instances, re-project each instanced body's own settled
 * tessellation through `projectPlacedInstance`, reassemble the
 * projection over the settled camera). The page lifts the panel's
 * scrub index so the 2D plan view and the 3D scene read the SAME
 * sample — one committed render per input event on both surfaces,
 * the determinism law unchanged.
 *
 * The per-sample world transform is `C(i) ∘ C₀⁻¹ ∘ P_occ`: `C(i)` is
 * the joint-frame→world pose the panel composes (the crank's
 * rotation, the rod's frame on the pin's world position, the
 * piston's slide frame), `C₀` the same pose at the authored zero
 * state, and `P_occ` the occurrence's resolved placement. The
 * correction `C₀⁻¹ ∘ P_occ` maps body-local coordinates into the
 * joint frame — it is the identity on the slider demo (the bodies'
 * local frames ARE the joint frames, their placements the authored
 * joints) and on the 2-stroke's piston (pin-local under its wrist-pin
 * placement), and the authored-orientation fold on the 2-stroke's
 * crank and rod (the crank world-authored at TDC under an identity
 * placement, the rod pin-local under its crank-pin placement — both
 * authored along +y where the joint frame reads the link along +x).
 */

import {
  applyMotionJoint,
  composePlacementTransforms,
  createRenderProjection,
  projectPlacedInstance,
  projectTessellation,
  type AssemblyMotionJoint,
  type OccurrenceId,
  type PlacedBodyInstance,
  type PlacementRotation,
  type PlacementTransform,
  type RenderObject,
  type RenderProjection,
} from "@slopcad/cad-core";
import type { Tessellation } from "@slopcad/cad-kernel";
import { twoStrokeLayout } from "@slopcad/docs-examples/cadjsx/two-stroke-engine";
import type { SimResult } from "@slopcad/sim-core";
import type { ReactElement } from "react";

import {
  SLIDER_DEMO,
  SLIDER_JOINT_IDS,
  SLIDER_OCCURRENCE_IDS,
} from "./slider-crank-demo";
import {
  TWO_STROKE_DEMO,
  TWO_STROKE_JOINT_IDS,
  TWO_STROKE_OCCURRENCE_IDS,
} from "./two-stroke-demo";

/** The panel's deterministic geometry, px (the fan chart's discipline). */
const PANEL_WIDTH = 320;
const PANEL_HEIGHT = 150;
/** The plan view's world-to-pixel scale, px per mm. */
const SCALE = 1.8;
/** The plan view's world origin inside the panel, px. */
const ORIGIN_X = 30;
const ORIGIN_Y = PANEL_HEIGHT / 2;

/** One sampled pose of the mechanism's three moving links. */
export interface MechanismSamplePose {
  /** The sample's time, s. */
  readonly timeS: number;
  /** The crank bar's four plan-view corners, px. */
  readonly crank: readonly (readonly [number, number])[];
  /** The connecting rod's four corners, px. */
  readonly rod: readonly (readonly [number, number])[];
  /** The piston block's four corners, px. */
  readonly piston: readonly (readonly [number, number])[];
}

/**
 * One sample's three joint-frame→world transforms (`C(i)`): the crank's
 * rotation about its main joint, the rod's frame carried to the pin's
 * world position, and the piston's slide frame — the exact composition
 * the plan view draws, kept as transforms so the 3D scene poses the
 * REAL occurrences with the same algebra.
 */
export interface MechanismLinkPoses {
  readonly crank: PlacementTransform;
  readonly rod: PlacementTransform;
  readonly piston: PlacementTransform;
}

/** The derivation's outcome: the samples plus the current extents. */
export interface MechanismMotion {
  /** The spec this motion derived under (the run's demo provenance). */
  readonly spec: MechanismMotionSpec;
  readonly poses: readonly MechanismSamplePose[];
  /**
   * The per-sample joint-frame poses, parallel to {@link poses} —
   * the 3D scene's input ({@link mechanismOccurrenceTransforms}).
   */
  readonly jointPoses: readonly MechanismLinkPoses[];
  readonly crankAngleRad: readonly number[];
  readonly pistonSlideM: readonly number[];
}

/** One history series by exact name, or undefined. */
function historyOf(
  result: SimResult,
  name: string,
): readonly number[] | undefined {
  return result.histories.find((series) => series.name === name)?.samples;
}

/** Applies a point through a placement transform (the plan view's xy). */
function placePoint(
  transform: PlacementTransform,
  x: number,
  y: number,
): readonly [number, number] {
  const r = transform.rotation;
  return [
    (r[0] ?? 0) * x + (r[1] ?? 0) * y + (transform.translation[0] ?? 0),
    (r[3] ?? 0) * x + (r[4] ?? 0) * y + (transform.translation[1] ?? 0),
  ];
}

/** A link bar's four plan-view corners under a transform, world mm. */
function barCorners(
  transform: PlacementTransform,
  lengthMm: number,
  halfWidthMm: number,
): readonly (readonly [number, number])[] {
  return [
    placePoint(transform, 0, -halfWidthMm),
    placePoint(transform, lengthMm, -halfWidthMm),
    placePoint(transform, lengthMm, halfWidthMm),
    placePoint(transform, 0, halfWidthMm),
  ];
}

/** A centred block's four corners under a transform, world mm. */
function blockCorners(
  transform: PlacementTransform,
  halfXMm: number,
  halfYMm: number,
): readonly (readonly [number, number])[] {
  return [
    placePoint(transform, -halfXMm, -halfYMm),
    placePoint(transform, halfXMm, -halfYMm),
    placePoint(transform, halfXMm, halfYMm),
    placePoint(transform, -halfXMm, halfYMm),
  ];
}

/**
 * One slider-crank mechanism's motion vocabulary, parameterized so the
 * panel serves every demo document that carries the same closed loop —
 * the slider demo (θ = 0 with the pin along +x, piston sliding +x) and
 * the 2-stroke engine (θ = 0 at TDC with the pin along +y, piston
 * sliding +y). All lengths mm; the direction fields are degrees CCW
 * from +x in the mechanism plane.
 */
export interface MechanismMotionSpec {
  /** The crank main-bearing joint's id (the revolute history names). */
  readonly crankJointId: string;
  /** The crank-pin joint's id. */
  readonly conrodJointId: string;
  /** The piston-line slider joint's id. */
  readonly slideJointId: string;
  /** The crank, rod, and piston occurrences. */
  readonly crankOccurrenceId: OccurrenceId;
  readonly rodOccurrenceId: OccurrenceId;
  readonly pistonOccurrenceId: OccurrenceId;
  /** The crank radius, mm. */
  readonly crankRadiusMm: number;
  /** The rod length, pin to pin, mm. */
  readonly rodLengthMm: number;
  /** The drawn bars' half-widths, mm. */
  readonly crankBarHalfWidthMm: number;
  readonly rodBarHalfWidthMm: number;
  /** The drawn piston block's half extents, mm. */
  readonly pistonHalfXMm: number;
  readonly pistonHalfYMm: number;
  /** The crank pin's direction at θ = 0, deg CCW from +x. */
  readonly pinDirectionDeg: number;
  /** The rod bar's direction at the zero pose, deg CCW from +x. */
  readonly rodDirectionDeg: number;
  /** The piston slide axis in the mechanism plane. */
  readonly slideAxis: readonly [number, number, number];
  /** The piston's local origin in world at θ = 0 (the joint frame). */
  readonly pistonBase: readonly [number, number, number];
}

/** The slider demo's spec (θ = 0 along +x, slide along +x). */
export const SLIDER_MECHANISM_SPEC: MechanismMotionSpec = {
  crankJointId: SLIDER_JOINT_IDS.crank,
  conrodJointId: SLIDER_JOINT_IDS.conrod,
  slideJointId: SLIDER_JOINT_IDS.slide,
  crankOccurrenceId: SLIDER_OCCURRENCE_IDS.crank,
  rodOccurrenceId: SLIDER_OCCURRENCE_IDS.rod,
  pistonOccurrenceId: SLIDER_OCCURRENCE_IDS.piston,
  crankRadiusMm: SLIDER_DEMO.crankRadiusMm,
  rodLengthMm: SLIDER_DEMO.rodLengthMm,
  crankBarHalfWidthMm: 6,
  rodBarHalfWidthMm: 5,
  pistonHalfXMm: SLIDER_DEMO.pistonHalfXMm,
  pistonHalfYMm: SLIDER_DEMO.pistonHalfYMm,
  pinDirectionDeg: 0,
  rodDirectionDeg: 0,
  slideAxis: [1, 0, 0],
  pistonBase: [SLIDER_DEMO.crankRadiusMm + SLIDER_DEMO.rodLengthMm, 0, 0],
};

const TWO_STROKE_LAYOUT = twoStrokeLayout(TWO_STROKE_DEMO);

/** The 2-stroke engine's spec (θ = 0 at TDC along +y, slide along +y). */
export const TWO_STROKE_MECHANISM_SPEC: MechanismMotionSpec = {
  crankJointId: TWO_STROKE_JOINT_IDS.main,
  conrodJointId: TWO_STROKE_JOINT_IDS.pin,
  slideJointId: TWO_STROKE_JOINT_IDS.slide,
  crankOccurrenceId: TWO_STROKE_OCCURRENCE_IDS.crank,
  rodOccurrenceId: TWO_STROKE_OCCURRENCE_IDS.rod,
  pistonOccurrenceId: TWO_STROKE_OCCURRENCE_IDS.piston,
  crankRadiusMm: TWO_STROKE_LAYOUT.crankRadiusMm,
  rodLengthMm: TWO_STROKE_DEMO.rodLengthMm,
  crankBarHalfWidthMm: 8,
  rodBarHalfWidthMm: 4.5,
  pistonHalfXMm: TWO_STROKE_LAYOUT.pistonRadiusMm,
  pistonHalfYMm: TWO_STROKE_LAYOUT.pistonRadiusMm,
  pinDirectionDeg: 90,
  rodDirectionDeg: 90,
  slideAxis: [0, 1, 0],
  pistonBase: [0, TWO_STROKE_LAYOUT.wristYMm, 0],
};

/**
 * The document's joint records as the assembly-motion surface reads
 * them: the demo's own frames, restated from the fixture data (the
 * parameters clamp to the authored limits — unbounded, the honest
 * default the demo authors).
 */
interface MechanismJoints {
  readonly crank: AssemblyMotionJoint;
  readonly conrod: AssemblyMotionJoint;
  readonly slide: AssemblyMotionJoint;
}

/** Builds the three assembly-motion joints the spec's loop composes. */
function mechanismJointsOf(spec: MechanismMotionSpec): MechanismJoints {
  return {
    crank: {
      occurrenceId: spec.crankOccurrenceId,
      kind: "revolute",
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      limitMin: -1e9,
      limitMax: 1e9,
    },
    conrod: {
      occurrenceId: spec.rodOccurrenceId,
      kind: "revolute",
      // The rod's local frame origin IS the crank pin (the authored
      // body's own convention), so the local rotation is about the
      // local origin; the pin's WORLD position rides the crank's angle
      // through the composition below.
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      limitMin: -1e9,
      limitMax: 1e9,
    },
    slide: {
      occurrenceId: spec.pistonOccurrenceId,
      kind: "slider",
      axisOrigin: [...spec.pistonBase],
      axisDirection: [...spec.slideAxis],
      limitMin: -1e9,
      limitMax: 1e9,
    },
  };
}

/**
 * One sample's joint-frame→world poses: the assembly-motion surface's
 * units — degrees on a revolute, the joint frame's millimetres on a
 * slider. Each link's joint frame sits at its joint (the authored
 * bodies' own convention: the crank bar from the main bearing, the rod
 * bar from the crank pin, the piston block on its pin), so the motion
 * composes as the joint's rotation in the local frame carried to the
 * joint's world position — the same composition the assembly-motion
 * page performs over its occurrence chain. `null` only on a declined
 * joint application (a non-finite history sample).
 */
function mechanismLinkPoses(
  spec: MechanismMotionSpec,
  joints: MechanismJoints,
  crankAngleRad: number,
  conrodAngleRad: number,
  slideM: number,
): MechanismLinkPoses | null {
  const pinDirectionRad = (spec.pinDirectionDeg * Math.PI) / 180;
  const pinX = spec.crankRadiusMm * Math.cos(crankAngleRad + pinDirectionRad);
  const pinY = spec.crankRadiusMm * Math.sin(crankAngleRad + pinDirectionRad);
  const crankMotion = applyMotionJoint(
    joints.crank,
    (crankAngleRad * 180) / Math.PI + spec.pinDirectionDeg,
  );
  const rodRotation = applyMotionJoint(
    joints.conrod,
    ((crankAngleRad + conrodAngleRad) * 180) / Math.PI + spec.rodDirectionDeg,
  );
  const slideMotion = applyMotionJoint(joints.slide, slideM * 1000);
  if (!crankMotion.ok || !rodRotation.ok || !slideMotion.ok) {
    return null;
  }
  return {
    crank: crankMotion.value,
    rod: composePlacementTransforms(
      {
        rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        translation: [pinX, pinY, 0],
      },
      rodRotation.value,
    ),
    piston: composePlacementTransforms(
      {
        rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        translation: [...spec.pistonBase],
      },
      slideMotion.value,
    ),
  };
}

/**
 * The inverse of a rigid placement transform: `R⁻¹ = Rᵀ` and
 * `t⁻¹ = -Rᵀ·t`. Pure 3×3 arithmetic (the placement rotation is
 * orthonormal by construction — `parsePlacementTransform` enforces the
 * tolerance at the boundary).
 */
function invertPlacementTransform(
  transform: PlacementTransform,
): PlacementTransform {
  const [a, b, c, d, e, f, g, h, i] = transform.rotation;
  const rotation: PlacementRotation = [a, d, g, b, e, h, c, f, i];
  const [tx, ty, tz] = transform.translation;
  return {
    rotation,
    translation: [
      -(a * tx + d * ty + g * tz),
      -(b * tx + e * ty + h * tz),
      -(c * tx + f * ty + i * tz),
    ],
  };
}

/**
 * Derives the mechanism's sampled poses from a completed dynamics
 * run: the joint histories drive `applyMotionJoint` per joint (the
 * assembly-motion surface's own function — revolute parameters in
 * degrees, slider parameters in the joint frame's millimetres), the
 * transforms compose along the document's chain (the crank on the
 * base, the rod on the crank, the piston on the base's slide), and
 * the plan view projects the authored link geometry through them.
 * The per-sample transforms ride along as `jointPoses` — the 3D
 * scene's share of the same algebra.
 */
export function mechanismMotionOf(
  result: SimResult,
  spec: MechanismMotionSpec = SLIDER_MECHANISM_SPEC,
): MechanismMotion | null {
  const times = historyOf(result, "time");
  const crank = historyOf(result, `joint:${spec.crankJointId}:dof0:position`);
  const conrod = historyOf(result, `joint:${spec.conrodJointId}:dof0:position`);
  const slide = historyOf(result, `joint:${spec.slideJointId}:dof0:position`);
  if (
    times === undefined ||
    crank === undefined ||
    conrod === undefined ||
    slide === undefined ||
    times.length === 0
  ) {
    return null;
  }
  const joints = mechanismJointsOf(spec);
  const px = (point: readonly [number, number]): readonly [number, number] => [
    ORIGIN_X + point[0] * SCALE,
    ORIGIN_Y - point[1] * SCALE,
  ];
  const poses: MechanismSamplePose[] = [];
  const jointPoses: MechanismLinkPoses[] = [];
  for (const [index, crankAngleRad] of crank.entries()) {
    const timeS = times[index] ?? 0;
    const link = mechanismLinkPoses(
      spec,
      joints,
      crankAngleRad,
      conrod[index] ?? 0,
      slide[index] ?? 0,
    );
    if (link === null) {
      return null;
    }
    jointPoses.push(link);
    poses.push({
      timeS,
      crank: barCorners(
        link.crank,
        spec.crankRadiusMm,
        spec.crankBarHalfWidthMm,
      ).map(px),
      rod: barCorners(link.rod, spec.rodLengthMm, spec.rodBarHalfWidthMm).map(
        px,
      ),
      piston: blockCorners(
        link.piston,
        spec.pistonHalfXMm,
        spec.pistonHalfYMm,
      ).map(px),
    });
  }
  return {
    spec,
    poses,
    jointPoses,
    crankAngleRad: [...crank],
    pistonSlideM: [...slide],
  };
}

/**
 * The 3D half of the same derivation: each sample's WORLD transform
 * per occurrence, ready for `projectPlacedInstance`. The moving
 * occurrences take `C(i) ∘ C₀⁻¹ ∘ P_occ` — the link's joint-frame
 * pose, folded back through the authored zero state, then applied
 * over the occurrence's resolved placement — so a body authored in
 * joint-frame coordinates (the slider demo, the 2-stroke's pin-local
 * rod and piston under their pin placements) and a body authored in
 * world coordinates (the 2-stroke's crank) both land on the run's own
 * pose.
 * Every other occurrence (the base plate, the engine's four grounded
 * parts) keeps its resolved placement verbatim. `null` only when the
 * zero-state composition itself declines — impossible for a spec the
 * derivation already ran under; honest anyway.
 */
export function mechanismOccurrenceTransforms(
  motion: MechanismMotion,
  placements: ReadonlyMap<OccurrenceId, PlacementTransform>,
): readonly ReadonlyMap<OccurrenceId, PlacementTransform>[] | null {
  const spec = motion.spec;
  const zero = mechanismLinkPoses(spec, mechanismJointsOf(spec), 0, 0, 0);
  if (zero === null) return null;
  // Per moving link: K = C₀⁻¹ ∘ P_occ maps the body's LOCAL
  // coordinates into its joint frame once — the per-sample transform
  // is then just C(i) ∘ K.
  const correctionOf = (
    link: keyof MechanismLinkPoses,
    occurrenceId: OccurrenceId,
  ): PlacementTransform =>
    composePlacementTransforms(
      invertPlacementTransform(zero[link]),
      placements.get(occurrenceId) ?? {
        rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        translation: [0, 0, 0],
      },
    );
  const moving = new Map<
    OccurrenceId,
    { link: keyof MechanismLinkPoses; correction: PlacementTransform }
  >([
    [
      spec.crankOccurrenceId,
      {
        link: "crank",
        correction: correctionOf("crank", spec.crankOccurrenceId),
      },
    ],
    [
      spec.rodOccurrenceId,
      { link: "rod", correction: correctionOf("rod", spec.rodOccurrenceId) },
    ],
    [
      spec.pistonOccurrenceId,
      {
        link: "piston",
        correction: correctionOf("piston", spec.pistonOccurrenceId),
      },
    ],
  ]);
  return motion.jointPoses.map((jointPose) => {
    const transforms = new Map<OccurrenceId, PlacementTransform>();
    for (const [occurrenceId, placement] of placements) {
      const moved = moving.get(occurrenceId);
      transforms.set(
        occurrenceId,
        moved === undefined
          ? placement
          : composePlacementTransforms(jointPose[moved.link], moved.correction),
      );
    }
    return transforms;
  });
}

/** One measured body the scene carries: the settled pass's own soup. */
export interface MechanismSceneBody {
  readonly bodyId: string;
  readonly measurement: { readonly tessellation: Tessellation };
}

/**
 * The scene half of the mechanism motion: the assembly-motion page's
 * OWN composition restated over the settled scene — each resolved
 * instance re-projects its source body's settled tessellation through
 * `projectPlacedInstance` under the scrubbed sample's transform, and
 * the source projection's camera and un-instanced objects pass
 * through verbatim. `null` on any declined projection step (the
 * caller then keeps the settled scene — the fallback the page's other
 * nulls take).
 */
export function mechanismSceneProjection(input: {
  readonly instances: readonly PlacedBodyInstance[];
  readonly bodies: readonly MechanismSceneBody[];
  readonly transforms: ReadonlyMap<OccurrenceId, PlacementTransform>;
  readonly source: RenderProjection;
}): RenderProjection | null {
  const soupOf = new Map(
    input.bodies.map((body) => [body.bodyId, body.measurement.tessellation]),
  );
  const instanced = new Set(input.instances.map((instance) => instance.bodyId));
  const objects: RenderObject[] = [];
  for (const instance of input.instances) {
    const soup = soupOf.get(instance.bodyId);
    if (soup === undefined) {
      // An instanced body the settled pass did not render drops — the
      // honest counterpart of the projection's own per-body keep rule.
      continue;
    }
    const base = projectTessellation(instance.bodyId, soup);
    if (!base.ok) return null;
    // The scrubbed sample's transform for the instance's ROOT
    // occurrence — absent it (a path this map does not drive), the
    // resolved placement stands.
    const rootOccurrence = instance.path[0];
    const placed = projectPlacedInstance(
      base.value,
      instance.path,
      (rootOccurrence === undefined
        ? undefined
        : input.transforms.get(rootOccurrence)) ?? instance.transform,
    );
    if (!placed.ok) return null;
    objects.push(placed.value);
  }
  // A body no occurrence claims keeps its own object — the scene's
  // uninstanced content (a plate beside the mechanism) renders as
  // before, the assembly-mixing rule the resolution walk states.
  for (const object of input.source.objects) {
    if (object.bodyId === undefined || !instanced.has(object.bodyId)) {
      objects.push(object);
    }
  }
  const created = createRenderProjection(objects, input.source.camera);
  return created.ok ? created.value : null;
}

/**
 * The deterministic stamp the motion scene publishes — the applied
 * sample's occurrence transforms, id-sorted (the assembly-motion
 * page's `data-cad-motion-scene` discipline).
 */
export function mechanismSceneStamp(
  transforms: ReadonlyMap<OccurrenceId, PlacementTransform>,
): string {
  return JSON.stringify(
    [...transforms.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([occurrenceId, transform]) => [
        String(occurrenceId),
        transform.translation,
        transform.rotation,
      ]),
  );
}

/** One link's corners as an SVG points attribute. */
function pointsAttribute(
  corners: readonly (readonly [number, number])[],
): string {
  return corners.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
}

/**
 * The mechanism animation panel: the scrub surface over a completed
 * run's poses. Deterministic under scrub (one committed render per
 * input event); the current sample's numbers publish as the panel's
 * data attributes.
 *
 * The scrub index is CONTROLLED — the page owns it, so the 3D scene's
 * motion projection reads the SAME sample the plan view draws (the
 * two surfaces scrub in lockstep; a new result's mount resets both
 * through the page's reset).
 */
export function MechanismMotionPanel({
  motion,
  onSample,
  sample,
}: {
  readonly motion: MechanismMotion;
  /** The page-owned scrub index (clamped into range here). */
  readonly sample: number;
  /** Commits the scrubbed sample index upward — one render per event. */
  readonly onSample: (sample: number) => void;
}): ReactElement {
  const last = motion.poses.length - 1;
  const clamped = Math.min(Math.max(sample, 0), last);
  const pose = motion.poses[clamped];
  if (pose === undefined) {
    throw new Error("The mechanism motion carries no samples.");
  }
  return (
    <div className="space-y-1" data-testid="workbench-sim-mechanism-motion">
      <p className="font-medium">Mechanism motion (Phase 67 — scrub the run)</p>
      <svg
        width={PANEL_WIDTH}
        height={PANEL_HEIGHT}
        viewBox={`0 0 ${String(PANEL_WIDTH)} ${String(PANEL_HEIGHT)}`}
        role="img"
        aria-label="The slider-crank mechanism at the scrubbed dynamics sample"
        data-sim-motion-sample={String(clamped)}
        data-sim-motion-samples={String(motion.poses.length)}
        data-sim-motion-crank-deg={(
          ((motion.crankAngleRad[clamped] ?? 0) * 180) /
          Math.PI
        ).toFixed(3)}
        data-sim-motion-slide-mm={(
          (motion.pistonSlideM[clamped] ?? 0) * 1000
        ).toFixed(3)}
        data-sim-motion-time-s={pose.timeS.toFixed(3)}
      >
        {/* The base plate's plan-view outline (the grounded frame). */}
        <polyline
          data-part="base"
          fill="none"
          stroke="#71717a"
          strokeWidth={1}
          points={pointsAttribute([
            [ORIGIN_X - 18, ORIGIN_Y - 54],
            [ORIGIN_X + 252, ORIGIN_Y - 54],
            [ORIGIN_X + 252, ORIGIN_Y + 54],
            [ORIGIN_X - 18, ORIGIN_Y + 54],
            [ORIGIN_X - 18, ORIGIN_Y - 54],
          ])}
        />
        <polygon
          data-part="crank"
          fill="#dbeafe"
          stroke="#1d4ed8"
          strokeWidth={1}
          points={pointsAttribute(pose.crank)}
        />
        <polygon
          data-part="rod"
          fill="#dcfce7"
          stroke="#15803d"
          strokeWidth={1}
          points={pointsAttribute(pose.rod)}
        />
        <polygon
          data-part="piston"
          fill="#fee2e2"
          stroke="#b91c1c"
          strokeWidth={1}
          points={pointsAttribute(pose.piston)}
        />
      </svg>
      <label className="block text-xs" htmlFor="workbench-sim-motion-scrub">
        Sample
        <input
          id="workbench-sim-motion-scrub"
          data-testid="workbench-sim-motion-scrub"
          type="range"
          min={0}
          max={last}
          step={1}
          value={clamped}
          onChange={(event) => {
            onSample(Number(event.target.value));
          }}
        />
      </label>
    </div>
  );
}
