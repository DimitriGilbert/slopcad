/**
 * The 2-stroke engine demo's fixture data: the document the
 * `/workbench-sim` page renders in its TWO-STROKE mode — the cad-jsx
 * engine model (`@slopcad/docs-examples`'s `cadjsx/two-stroke-engine`)
 * compiled and folded over a fresh document, PLUS the mechanism as
 * document records: SEVEN occurrences (the four grounded parts — case,
 * cylinder, head, plug — and the three moving ones — crankshaft, rod,
 * piston — placed at the exactly-closed TDC configuration the model
 * authors, the ROD placed at the crank pin its pin-local body anchors
 * on and the PISTON at the wrist pin — the slider demo's joint-anchor
 * convention), the FOUR
 * joint records (the main bearing and the crank pin as tree revolutes,
 * the piston line as a tree slider, the wrist pin as the CLOSING loop
 * revolute), and the demo motor record the scenario selects (the §7.9
 * `motors` section precedent).
 *
 * Everything here is FIXTURE DATA in the 62c sense (the slider-crank
 * demo's discipline, verbatim): the mechanism dimensions and the mass
 * twin derive from the model file's OWN `TWO_STROKE` constants record
 * through `twoStrokeLayout` — the honest demo scale stated once per
 * layer. The mass twin is the ANALYTIC twin (primitive volumes at the
 * authored densities): the mechanism run must be deterministic and
 * tessellation-independent, so the masses author as data rather than
 * deriving from the rendered grid — the same analytic stance the
 * slider demo takes.
 */

import {
  addDocumentMotor,
  addDocumentSimulation,
  addJoint,
  addOccurrence,
  applySessionTransaction,
  createDocument,
  createDocumentId,
  createSession,
  parseBodyId,
  parseJointId,
  parseMotorId,
  parseOccurrenceId,
  resolveAssemblyInstances,
  type BodyId,
  type CadDocument,
  type DocumentJoint,
  type OccurrenceId,
  type SimScenarioDraft,
} from "@slopcad/cad-core";
import type { SimMechanismWire } from "@slopcad/sim-core";
import { compileModel } from "@slopcad/cad-jsx";
import {
  TWO_STROKE,
  twoStrokeLayout,
  TwoStrokeEngine,
  type TwoStrokeDims,
} from "@slopcad/docs-examples/cadjsx/two-stroke-engine";

/** The 2-stroke demo document's id. */
export const TWO_STROKE_DEMO_DOCUMENT_ID = "doc_workbench_sim_two_stroke";

/** One fixed branded id or the fixture bug reported immediately. */
function fixedId<T>(
  parsed:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: { readonly message: string } },
  what: string,
): T {
  if (!parsed.ok) {
    throw new Error(`The ${what} id is invalid: ${parsed.error.message}`);
  }
  return parsed.value;
}

function bodyIdOf(raw: string, what: string): BodyId {
  return fixedId(parseBodyId(raw), `${what} body`);
}

export const TWO_STROKE_OCCURRENCE_IDS = {
  case: fixedId(parseOccurrenceId("occ_engine-case"), "case occurrence"),
  cylinder: fixedId(
    parseOccurrenceId("occ_engine-cylinder"),
    "cylinder occurrence",
  ),
  head: fixedId(parseOccurrenceId("occ_engine-head"), "head occurrence"),
  plug: fixedId(parseOccurrenceId("occ_engine-plug"), "plug occurrence"),
  crank: fixedId(parseOccurrenceId("occ_engine-crank"), "crank occurrence"),
  rod: fixedId(parseOccurrenceId("occ_engine-rod"), "rod occurrence"),
  piston: fixedId(parseOccurrenceId("occ_engine-piston"), "piston occurrence"),
} as const;

export const TWO_STROKE_JOINT_IDS = {
  main: fixedId(parseJointId("jnt_engine-main"), "main bearing joint"),
  pin: fixedId(parseJointId("jnt_engine-pin"), "crank pin joint"),
  slide: fixedId(parseJointId("jnt_engine-slide"), "piston line joint"),
  wrist: fixedId(parseJointId("jnt_engine-wrist"), "wrist pin joint"),
} as const;

const parsedDemoMotorId = parseMotorId("mot_engine-demo");
if (!parsedDemoMotorId.ok) {
  throw new Error(
    `The demo motor id is invalid: ${parsedDemoMotorId.error.message}`,
  );
}
export const TWO_STROKE_DEMO_MOTOR_ID = parsedDemoMotorId.value;

/**
 * The demo motor: a DC brushed motor whose line spins the crank at
 * engine-idle speeds — the SAME 61 motor abstraction the slider demo
 * rides (one vocabulary across the domains).
 */
const TWO_STROKE_DEMO_MOTOR_INPUT = {
  name: "engine starter motor",
  kind: "dc-brushed" as const,
  /** The stall torque, mN·m (the datasheet unit the S4 door converts). */
  stallTorqueMNm: 200,
  /** The no-load speed, rpm. */
  noLoadSpeedRpm: 7000,
  /** The nominal voltage, V. */
  nominalVoltageV: 12,
  /** The rotor inertia, kg·m² (direct drive, no gear ratio authored). */
  rotorInertiaKgM2: 0.0004,
} as const;

/** The demo's authored numbers — the form defaults' single source. */
export const TWO_STROKE_DEMO = {
  ...TWO_STROKE,
  /** The links' authored friction (the 67a additive joint fields). */
  viscousDampingNPerMSPerRad: 0.002,
  frictionLossNPerM: 0.004,
  /** The integration time step, s (the honest march resolution). */
  timeStepS: 0.001,
  /** The march's physical duration, s (an integer number of steps). */
  durationS: 1,
  /** The history sampling cadence, s (an integer number of steps). */
  sampleIntervalS: 0.02,
} as const;

/** One mass-twin entry: the door's wire shape (grams, world mm, kg·m²). */
interface MassTwinEntry {
  readonly occurrenceId: OccurrenceId;
  readonly massGrams: number;
  readonly centerOfGravityMm: readonly [number, number, number];
  readonly inertiaTensorKgM2: readonly number[];
}

const DENSITY_STEEL = 7.85e-3;
const DENSITY_ALUMINIUM = 2.7e-3;

/**
 * The mass twin (the analytic stance this module header states): the
 * seven parts' masses, world COGs, and inertia tensors at TDC —
 * primitive volumes (the authored boxes and cylinders) at steel and
 * aluminium densities, each part's inertia the isotropic `m·L²/12`
 * stance the slider demo's slender links take (the door applies the
 * parallel-axis shift from the COG to the joint itself). kg·m² on the
 * tensor, grams on the mass, mm on the COG.
 */
function twoStrokeMasses(): readonly MassTwinEntry[] {
  const d = TWO_STROKE_DEMO;
  const layout = twoStrokeLayout(d);
  const entry = (
    occurrenceId: OccurrenceId,
    massGrams: number,
    centerOfGravityMm: readonly [number, number, number],
    spanM: number,
  ): MassTwinEntry => {
    const massKg = massGrams / 1000;
    const inertia = (massKg * spanM * spanM) / 12;
    return {
      occurrenceId,
      massGrams,
      centerOfGravityMm,
      inertiaTensorKgM2: [inertia, 0, 0, 0, inertia, 0, 0, 0, inertia],
    };
  };
  // The crankcase: shell minus cavity, bores, and intake, plus the two
  // bearing bosses and the neck — aluminium.
  const caseShell =
    d.caseHalfXMm * 2 * (d.caseTopYMm - d.caseBottomYMm) * d.caseHalfZMm * 2;
  const caseCavity = Math.PI * d.cavityRadiusMm ** 2 * d.cavityHalfZMm * 2;
  const caseBores =
    2 *
    Math.PI *
    (d.mainJournalRadiusMm + 1) ** 2 *
    (d.caseHalfZMm - d.cavityHalfZMm + 5);
  const caseBosses =
    2 * Math.PI * 14 ** 2 * (d.caseHalfZMm - d.cavityHalfZMm + 4);
  const caseNeck = Math.PI * d.intakeNeckMm ** 2 * 24;
  const caseIntake = Math.PI * d.intakeBoreMm ** 2 * 38;
  const caseSpigot =
    Math.PI *
    (d.boreMm / 2 + d.linerWallMm + 1) ** 2 *
    (d.caseTopYMm - (layout.crankRadiusMm + 16) + 2);
  const caseVol =
    caseShell -
    caseCavity -
    caseBores +
    caseBosses +
    caseNeck -
    caseIntake -
    caseSpigot;
  // The cylinder: the liner annulus, the fin stack, the stub and
  // flange, minus the port — aluminium.
  const liner =
    Math.PI *
    ((d.boreMm / 2 + d.linerWallMm) ** 2 - (d.boreMm / 2) ** 2) *
    (d.deckYMm - d.linerBaseYMm);
  const fins =
    d.finCount *
    Math.PI *
    (d.finRadiusMm ** 2 - (d.boreMm / 2 + d.linerWallMm) ** 2) *
    d.finThickMm;
  const stub = Math.PI * d.stubRadiusMm ** 2 * 28;
  const flange = Math.PI * (d.flangeRadiusMm ** 2 - d.stubRadiusMm ** 2) * 4;
  const port = Math.PI * (d.portMm / 2) ** 2 * 17;
  const cylinderVol = liner + fins + stub + flange - port;
  // The head: the dome (a ~70%-full revolved cap), minus the bowl and
  // the plug bore, plus the boss — aluminium.
  const dome =
    Math.PI * d.headRadiusMm ** 2 * 26 * 0.7 +
    Math.PI * 81 * 11 -
    Math.PI * d.bowlRadiusMm ** 2 * 7.5 -
    Math.PI * (d.plugMm + 0.5) ** 2 * 28;
  // The crankshaft: webs, pin, journals, nose, flywheel — steel. The
  // pin sits off-axis, so the COG lifts toward +y by its share.
  const webs = 2 * Math.PI * d.webRadiusMm ** 2 * d.webThicknessMm;
  const pin = Math.PI * d.crankPinRadiusMm ** 2 * d.webGapMm;
  const journals =
    2 *
    Math.PI *
    d.mainJournalRadiusMm ** 2 *
    (layout.journalTipZMm - layout.webOuterZMm);
  const nose = Math.PI * d.noseMm ** 2 * 10;
  const flywheel = Math.PI * d.flywheelRadiusMm ** 2 * d.flywheelWidthMm;
  const crankVol = webs + pin + journals + nose + flywheel;
  const crankCogY = (pin * layout.crankRadiusMm) / crankVol;
  // The connecting rod: beam + both bosses, minus the pin bores — steel.
  const rodBeam =
    d.rodBeamHalfXMm *
    2 *
    (d.rodLengthMm + d.rodSmallEndMm * 0.6 + d.rodBigEndMm * 0.6) *
    d.rodThicknessMm;
  const rodBosses =
    Math.PI * (d.rodBigEndMm ** 2 + d.rodSmallEndMm ** 2) * d.rodThicknessMm;
  const rodBores =
    Math.PI *
    ((d.crankPinRadiusMm + 0.5) ** 2 + (d.wristPinRadiusMm + 0.5) ** 2) *
    d.rodThicknessMm;
  const rodVol = rodBeam + rodBosses - rodBores;
  const rodCogY =
    (rodBeam * (layout.crankRadiusMm + d.rodLengthMm / 2) +
      Math.PI * d.rodBigEndMm ** 2 * d.rodThicknessMm * layout.crankRadiusMm +
      Math.PI *
        d.rodSmallEndMm ** 2 *
        d.rodThicknessMm *
        (layout.crankRadiusMm + d.rodLengthMm)) /
    rodVol;
  // The piston: the revolved body minus the pin bore and the two ring
  // grooves — aluminium.
  const pistonBody = Math.PI * layout.pistonRadiusMm ** 2 * d.pistonLengthMm;
  const wristBore =
    Math.PI * d.wristPinRadiusMm ** 2 * (layout.pistonRadiusMm + 2) * 2;
  const grooves =
    2 *
    Math.PI *
    (layout.pistonRadiusMm ** 2 - (layout.pistonRadiusMm - 2) ** 2) *
    2;
  const pistonVol = pistonBody - wristBore - grooves;
  const plugVol = Math.PI * d.plugMm ** 2 * 25 + Math.PI * 9 * 6;
  return [
    entry(
      TWO_STROKE_OCCURRENCE_IDS.case,
      caseVol * DENSITY_ALUMINIUM,
      [0, 0, 0],
      0.09,
    ),
    entry(
      TWO_STROKE_OCCURRENCE_IDS.cylinder,
      cylinderVol * DENSITY_ALUMINIUM,
      [8, (d.linerBaseYMm + d.deckYMm) / 2, 0],
      0.09,
    ),
    entry(
      TWO_STROKE_OCCURRENCE_IDS.head,
      dome * DENSITY_ALUMINIUM,
      [0, d.deckYMm + 12, 0],
      0.05,
    ),
    entry(
      TWO_STROKE_OCCURRENCE_IDS.plug,
      plugVol * DENSITY_STEEL,
      [0, d.deckYMm + 25, 0],
      0.03,
    ),
    entry(
      TWO_STROKE_OCCURRENCE_IDS.crank,
      crankVol * DENSITY_STEEL,
      [0, crankCogY, -15],
      (2 * d.webRadiusMm) / 1000,
    ),
    entry(
      TWO_STROKE_OCCURRENCE_IDS.rod,
      rodVol * DENSITY_STEEL,
      [0, rodCogY, 0],
      d.rodLengthMm / 1000,
    ),
    entry(
      TWO_STROKE_OCCURRENCE_IDS.piston,
      pistonVol * DENSITY_ALUMINIUM,
      [0, layout.wristYMm, 0],
      d.pistonLengthMm / 1000,
    ),
  ];
}

/**
 * The demo document: the engine's bodies as occurrences joined by the
 * mechanism's joint records, plus the demo motor record. Pure and
 * deterministic (the compile walk and every add are), computed once
 * per call site — the slider demo's precedent.
 */
export function twoStrokeDemoDocument(): CadDocument {
  const compiled = compileModel(TwoStrokeEngine({}));
  if (!compiled.ok) {
    throw new Error(
      `The 2-stroke engine model failed to compile: ${compiled.error.code}: ${compiled.error.message}`,
    );
  }
  const applied = applySessionTransaction(
    createSession(
      createDocument(createDocumentId(TWO_STROKE_DEMO_DOCUMENT_ID)),
    ),
    compiled.value,
  );
  if (!applied.ok) {
    throw new Error(
      `The 2-stroke transaction did not apply to a fresh document: ${applied.error.message}`,
    );
  }
  let document = applied.value.document;
  const layout = twoStrokeLayout(TWO_STROKE_DEMO);
  const at = (
    id: OccurrenceId,
    name: string,
    bodyId: BodyId,
    translation: readonly [number, number, number],
  ): void => {
    const placed = addOccurrence(document, {
      id,
      name,
      source: { kind: "body", bodyId },
      placement: { kind: "offset", translation },
    });
    if (!placed.ok) {
      throw new Error(
        `The ${name} occurrence did not apply: ${placed.error.message}`,
      );
    }
    document = placed.value.document;
  };
  at(
    TWO_STROKE_OCCURRENCE_IDS.case,
    "crankcase",
    bodyIdOf("body_crankcase", "case"),
    [0, 0, 0],
  );
  at(
    TWO_STROKE_OCCURRENCE_IDS.cylinder,
    "cylinder",
    bodyIdOf("body_cylinder", "cylinder"),
    [0, 0, 0],
  );
  at(
    TWO_STROKE_OCCURRENCE_IDS.head,
    "cylinder head",
    bodyIdOf("body_head", "head"),
    [0, 0, 0],
  );
  at(
    TWO_STROKE_OCCURRENCE_IDS.plug,
    "spark plug",
    bodyIdOf("body_plug", "plug"),
    [0, 0, 0],
  );
  at(
    TWO_STROKE_OCCURRENCE_IDS.crank,
    "crankshaft",
    bodyIdOf("body_crankshaft", "crank"),
    [0, 0, 0],
  );
  // The ROD's pin-local body places at the crank pin itself — the
  // same joint-anchor convention the piston follows (the big end
  // centred on the body's own origin, the occurrence carrying the
  // pin's TDC position).
  at(
    TWO_STROKE_OCCURRENCE_IDS.rod,
    "connecting rod",
    bodyIdOf("body_rod", "rod"),
    [0, layout.crankRadiusMm, 0],
  );
  // The PISTON's pin-local body places at the wrist pin itself — the
  // joint-anchor convention the slider demo's piston follows (its
  // block centred on its own origin, the occurrence carrying the
  // pin's world position).
  at(
    TWO_STROKE_OCCURRENCE_IDS.piston,
    "piston",
    bodyIdOf("body_piston", "piston"),
    [0, layout.wristYMm, 0],
  );
  const friction = {
    viscousDampingNPerMSPerRad: TWO_STROKE_DEMO.viscousDampingNPerMSPerRad,
    frictionLossNPerM: TWO_STROKE_DEMO.frictionLossNPerM,
  };
  const join = (input: Parameters<typeof addJoint>[1], what: string): void => {
    const joined = addJoint(document, input);
    if (!joined.ok) {
      throw new Error(`The ${what} did not apply: ${joined.error.message}`);
    }
    document = joined.value.document;
  };
  join(
    {
      id: TWO_STROKE_JOINT_IDS.main,
      name: "Crank main bearing",
      kind: "revolute",
      baseOccurrenceId: TWO_STROKE_OCCURRENCE_IDS.case,
      occurrenceId: TWO_STROKE_OCCURRENCE_IDS.crank,
      frame: { origin: [0, 0, 0], axis: [0, 0, 1] },
      ...friction,
    },
    "crank main bearing",
  );
  join(
    {
      id: TWO_STROKE_JOINT_IDS.pin,
      name: "Crank pin",
      kind: "revolute",
      baseOccurrenceId: TWO_STROKE_OCCURRENCE_IDS.crank,
      occurrenceId: TWO_STROKE_OCCURRENCE_IDS.rod,
      frame: { origin: [0, layout.crankRadiusMm, 0], axis: [0, 0, 1] },
      ...friction,
    },
    "crank pin",
  );
  join(
    {
      id: TWO_STROKE_JOINT_IDS.slide,
      name: "Piston line",
      kind: "slider",
      baseOccurrenceId: TWO_STROKE_OCCURRENCE_IDS.case,
      occurrenceId: TWO_STROKE_OCCURRENCE_IDS.piston,
      frame: { origin: [0, layout.wristYMm, 0], axis: [0, 1, 0] },
    },
    "piston line",
  );
  // The wrist pin CLOSES THE LOOP: the piston already has its tree
  // parent (the slider), and the kernel declines friction on a closing
  // joint loudly — the record authors none, the stated posture. The
  // frame origin is in the ROD's local coordinates — pin-local like
  // the piston's, so the small end sits at local y = +rodLength (the
  // occurrence placement carries it to the wrist's world position).
  join(
    {
      id: TWO_STROKE_JOINT_IDS.wrist,
      name: "Wrist pin",
      kind: "revolute",
      baseOccurrenceId: TWO_STROKE_OCCURRENCE_IDS.rod,
      occurrenceId: TWO_STROKE_OCCURRENCE_IDS.piston,
      frame: { origin: [0, TWO_STROKE_DEMO.rodLengthMm, 0], axis: [0, 0, 1] },
    },
    "wrist pin",
  );

  const withMotor = addDocumentMotor(document, {
    id: TWO_STROKE_DEMO_MOTOR_ID,
    ...TWO_STROKE_DEMO_MOTOR_INPUT,
  });
  if (!withMotor.ok) {
    throw new Error(
      `The demo motor record did not apply: ${withMotor.error.message}`,
    );
  }
  return withMotor.value.document;
}

/** The canonical serialized wire of one joint record (the door's keys). */
function jointWireOf(joint: DocumentJoint): Record<string, unknown> {
  return {
    id: joint.id,
    name: joint.name,
    kind: joint.kind,
    baseOccurrenceId: joint.baseOccurrenceId,
    occurrenceId: joint.occurrenceId,
    ...(joint.frame === undefined
      ? {}
      : {
          frame: {
            origin: [...joint.frame.origin],
            ...(joint.frame.axis === undefined
              ? {}
              : { axis: [...joint.frame.axis] }),
          },
        }),
    ...(joint.viscousDampingNPerMSPerRad === undefined
      ? {}
      : { viscousDampingNPerMSPerRad: joint.viscousDampingNPerMSPerRad }),
    ...(joint.frictionLossNPerM === undefined
      ? {}
      : { frictionLossNPerM: joint.frictionLossNPerM }),
  };
}

/**
 * The demo mechanism wire (the compile's `mechanism` seam): the
 * document's resolved occurrence placements, the serialized joint
 * records, the mass twin, and the grounded ids — the exact
 * `DynamicsBuildInput` document half. Pure over the document.
 */
export function twoStrokeMechanismWire(
  document: CadDocument,
): SimMechanismWire {
  const resolution = resolveAssemblyInstances(document);
  if (!resolution.ok) {
    throw new Error(
      `The 2-stroke occurrences did not resolve: ${resolution.error.message}`,
    );
  }
  const occurrences = resolution.instances.map((instance) => ({
    id: instance.path[0] as string,
    placement: {
      rotation: [...instance.transform.rotation],
      translation: [...instance.transform.translation] as [
        number,
        number,
        number,
      ],
    },
  }));
  return {
    occurrences,
    joints: document.joints.map(jointWireOf),
    masses: twoStrokeMasses(),
    grounded: [
      TWO_STROKE_OCCURRENCE_IDS.case,
      TWO_STROKE_OCCURRENCE_IDS.cylinder,
      TWO_STROKE_OCCURRENCE_IDS.head,
      TWO_STROKE_OCCURRENCE_IDS.plug,
    ],
  };
}

/**
 * The exhaust-port-open angle, crank degrees ATDC — COMPUTED from the
 * model's own port geometry, never a magic number: the port opens when
 * the piston crown's top edge descends past the port's top edge, i.e.
 * when the wrist pin's height reaches `portYMm + portMm/2 −
 * pistonPinToCrownMm`. The slider-crank wrist height `r·cosθ +
 * √(l² − r²·sin²θ)` solves in closed form — clearing the root gives
 * `cosθ = (c² − l² + r²)/(2·c·r)` — so the angle is one `acos` (≈92°
 * ATDC at the authored r = 20, l = 85, port top 100 mm). `NaN` when the
 * port top sits outside the crown's travel (the caller's fallback
 * angle is its own honesty).
 */
export function twoStrokeEpoAngleDeg(dims: TwoStrokeDims = TWO_STROKE): number {
  const layout = twoStrokeLayout(dims);
  const pinAtPortTopMm =
    dims.portYMm + dims.portMm / 2 - dims.pistonPinToCrownMm;
  const r = layout.crankRadiusMm;
  const l = dims.rodLengthMm;
  const cosTheta =
    (pinAtPortTopMm * pinAtPortTopMm - l * l + r * r) /
    (2 * pinAtPortTopMm * r);
  if (cosTheta < -1 || cosTheta > 1) return Number.NaN;
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

/**
 * The coupled chamber stance's geometry-derived numbers (the ported
 * two-stroke co-simulation): the port UNCOVER TRAVELS come from the
 * model's own port geometry — the exhaust port's top and bottom edges
 * (`portYMm ± portMm/2`) measured against the TDC crown height, never
 * a hardcoded angle (the same derivation `twoStrokeEpoAngleDeg`
 * performs in angle terms: 23 mm ≈ 92° ATDC at the authored
 * r = 20, l = 85). The transfer port is NOT authored in the model —
 * its timing is an authored stance field at the standard ~25°-after
 * exhaust lead (stated honestly, not invented geometry).
 */
export const TWO_STROKE_CHAMBER = {
  /** Crown height at TDC, mm — the travel datum. */
  crownTdcMm: 105 + 18,
  /** Travel below TDC where the port's TOP edge uncovers (100 mm). */
  exhaustOpenTravelMm: 105 + 18 - (93 + 14 / 2),
  /** Travel below TDC where the port is fully open (86 mm). */
  exhaustFullOpenTravelMm: 105 + 18 - (93 - 14 / 2),
  /** The exhaust port's effective area — the authored Ø14 mm bore. */
  exhaustAreaMm2: Math.PI * (14 / 2) ** 2,
  /** The transfer port's authored uncover travels (~25° after EPO). */
  transferOpenTravelMm: 31,
  transferFullOpenTravelMm: 40,
  /** The transfer port's authored effective area (no model port). */
  transferAreaMm2: 120,
  /** The reed intake's effective area — the authored Ø12 mm bore. */
  intakeAreaMm2: Math.PI * 6 ** 2,
  /**
   * The crankcase's EFFECTIVE BDC volume, mm³: the authored cavity
   * (π·37²·40 ≈ 172 cc) minus the rotating hardware the webs carry —
   * the free volume the pump actually breathes (authored, stated).
   */
  crankcaseBdcVolumeMm3: 60_000,
  /** The TDC clearance volume, mm³ — Vd/(CR − 1) from the model's CR. */
  clearanceVolumeMm3: (Math.PI * (40 / 2) ** 2 * 40) / (8 - 1),
} as const;

/**
 * The coupled scenario draft — the REAL two-stroke: the ported
 * chamber's gas pressures drive the piston (combustion drives the
 * crank, not a motor). The march starts at the authored crank speed
 * and finds its own operating point against the links' authored
 * friction and the crankcase's pumping losses.
 */
export function twoStrokeCoupledScenarioDraft(): SimScenarioDraft {
  return {
    name: "two-stroke-coupled",
    kind: "dynamics",
    domain: {
      kind: "explicit",
      min: [-80, -80, -80],
      max: [80, 180, 80],
      resolutionMm: 2,
    },
    conditions: [],
    fluid: "air",
    dynamics: {
      timeStepS: TWO_STROKE_DEMO.timeStepS,
      durationS: 0.4,
      sampleIntervalS: 0.005,
      chamber: {
        kind: "ported-two-stroke",
        fuel: "C8H18-ISO",
        pistonOccurrenceId: TWO_STROKE_OCCURRENCE_IDS.piston,
        pistonJointId: TWO_STROKE_JOINT_IDS.slide,
        crankJointId: TWO_STROKE_JOINT_IDS.main,
        slideAxis: [0, 1, 0],
        boreMm: TWO_STROKE_DEMO.boreMm,
        crankRadiusMm: TWO_STROKE_DEMO.strokeMm / 2,
        clearanceVolumeMm3: TWO_STROKE_CHAMBER.clearanceVolumeMm3,
        crankcaseBdcVolumeMm3: TWO_STROKE_CHAMBER.crankcaseBdcVolumeMm3,
        ports: {
          exhaustOpenTravelMm: TWO_STROKE_CHAMBER.exhaustOpenTravelMm,
          exhaustFullOpenTravelMm: TWO_STROKE_CHAMBER.exhaustFullOpenTravelMm,
          exhaustAreaMm2: TWO_STROKE_CHAMBER.exhaustAreaMm2,
          transferOpenTravelMm: TWO_STROKE_CHAMBER.transferOpenTravelMm,
          transferFullOpenTravelMm: TWO_STROKE_CHAMBER.transferFullOpenTravelMm,
          transferAreaMm2: TWO_STROKE_CHAMBER.transferAreaMm2,
          intakeAreaMm2: TWO_STROKE_CHAMBER.intakeAreaMm2,
        },
        charge: {
          // The boosted two-stroke operating point: the crankcase
          // pump's delivery runs above ambient (the tuned-intake
          // regime — the intake's own supply pressure).
          intakePressureBar: 2.0,
          intakeTK: 320,
          equivalenceRatio: 1.0,
        },
        spark: { timingBTDCDeg: 18 },
        wallHeat: { mode: "woschni", wallTemperatureK: 420 },
        ambientPressureBar: 1.01325,
        initialCrankSpeedRpm: 4500,
      },
    },
  };
}

/** The demo scenario draft — the dynamics form's defaults, one source. */
export function twoStrokeDemoScenarioDraft(): SimScenarioDraft {
  return {
    name: "two-stroke",
    kind: "dynamics",
    domain: {
      kind: "explicit",
      min: [-80, -80, -80],
      max: [80, 180, 80],
      resolutionMm: 2,
    },
    conditions: [],
    fluid: "air",
    dynamics: {
      timeStepS: TWO_STROKE_DEMO.timeStepS,
      durationS: TWO_STROKE_DEMO.durationS,
      sampleIntervalS: TWO_STROKE_DEMO.sampleIntervalS,
      motorJointId: TWO_STROKE_JOINT_IDS.main,
    },
    motorId: TWO_STROKE_DEMO_MOTOR_ID,
  };
}

/** Adds the demo scenario to a document (the page's boot convenience). */
export function addTwoStrokeDemoScenario(document: CadDocument): {
  readonly document: CadDocument;
  readonly scenarioName: string;
} {
  const added = addDocumentSimulation(document, twoStrokeDemoScenarioDraft());
  if (!added.ok) {
    throw new Error(
      `The demo dynamics scenario did not apply: ${added.error.message}`,
    );
  }
  return {
    document: added.value.document,
    scenarioName: added.value.scenario.name,
  };
}
