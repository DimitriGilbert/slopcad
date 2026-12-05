/**
 * The ported two-stroke chamber model's suite — and the REAL coupled
 * run end-to-end: `@slopcad/sim-dynamics`' reference kernel (a
 * dev-dependency, the provider-seam's own direction) marches the
 * slider-crank fixture while this package's chamber feeds it the gas
 * loads. The assertions pin what "combustion drives the crank" means:
 * firing impulses in the pressure trace, crank-speed ripple (never a
 * fixed ω), positive net gas work against friction and pumping, and
 * bitwise determinism (law S6).
 */

import { describe, expect, it } from "vitest";
import {
  type CompiledSimDynamicsChamber,
  type CompiledSimScenario,
  type SimChamberMechanismState,
  type SimResult,
} from "@slopcad/sim-core";
import {
  createDynamicsSimEngine,
  type DynamicsBuildInput,
} from "@slopcad/sim-dynamics";
import { sliderCrankBuild } from "@slopcad/sim-dynamics/fixtures";

import { createTwoStrokeChamberModel } from "./engine-chamber";

/** The test engine's compiled chamber stance (SI — the door's output). */
const CHAMBER: CompiledSimDynamicsChamber = {
  kind: "ported-two-stroke",
  fuel: "C8H18-ISO",
  pistonOccurrenceId: "piston",
  pistonJointId: "jnt_slide",
  crankJointId: "jnt_crank",
  slideAxis: [1, 0, 0],
  boreM: 0.04,
  crankRadiusM: 0.02,
  clearanceVolumeM3: 7.18e-6,
  crankcaseBdcVolumeM3: 6.0e-5,
  ports: {
    exhaustOpenTravelM: 0.023,
    exhaustFullOpenTravelM: 0.037,
    exhaustAreaM2: 1.54e-4,
    transferOpenTravelM: 0.031,
    transferFullOpenTravelM: 0.04,
    transferAreaM2: 1.2e-4,
    intakeAreaM2: 1.13e-4,
  },
  charge: {
    // The crankcase-scavenged engine runs its delivery pressure above
    // ambient — the boosted two-stroke operating point.
    intakePressureBar: 2.0,
    intakeTK: 320,
    equivalenceRatio: 1.0,
  },
  spark: { timingBTDCDeg: 18 },
  wallHeat: { mode: "woschni", wallTemperatureK: 420 },
  ambientPressureBar: 1.01325,
  initialCrankSpeedRadPerS: (4500 * 2 * Math.PI) / 60,
};

const SEED: SimChamberMechanismState = {
  slidePositionM: 0,
  slideRateMPerS: 0,
  crankAngleRad: 0,
  crankRateRadPerS: (4500 * 2 * Math.PI) / 60,
};

function buildChamber() {
  const built = createTwoStrokeChamberModel(CHAMBER, SEED);
  if (!built.ok) throw new Error(built.error.message);
  return built.value;
}

/** The fixture mechanism: the slider-crank twin WITHOUT the motor. */
function chamberMechanism(): DynamicsBuildInput {
  return sliderCrankBuild({
    crankRadiusM: 0.02,
    rodLengthM: 0.085,
    crankMassKg: 2,
    rodMassKg: 0.15,
    pistonMassKg: 0.2,
    viscous: 0.002,
    frictionLoss: 0.004,
  });
}

function compiledCoupled(): CompiledSimScenario {
  const build = chamberMechanism();
  return {
    kind: "dynamics",
    name: "ported-two-stroke-twin",
    domainMinM: [-0.05, -0.05, -0.02],
    domainMaxM: [0.16, 0.05, 0.02],
    cellSizeM: 0.002,
    characteristicLengthM: 0.21,
    gravityMPerS2: [0, -9.80665, 0],
    conditions: [],
    fluid: {
      fluidId: "air",
      temperatureK: 288.15,
      densityKgPerM3: 1.225,
      dynamicViscosityPaS: 1.79e-5,
      kinematicViscosityM2PerS: 1.46e-5,
      thermalDiffusivityM2PerS: 2.04e-5,
      prandtl: 0.713,
      thermalExpansionPerK: 0.00347,
      specificHeatJPerKgK: 1006,
      thermalConductivityWPerMK: 0.0257,
      speedOfSoundMPerS: 340.3,
    },
    backend: "cpu",
    regime: { qualitative: [] },
    scenarioSnapshotHash: "ported-two-stroke-twin",
    dynamics: {
      provider: "reference",
      timeStepS: 0.001,
      durationS: 0.4,
      sampleIntervalS: 0.005,
      mechanism: {
        occurrences: build.occurrences,
        joints: build.joints,
        masses: build.masses,
        ...(build.grounded === undefined ? {} : { grounded: build.grounded }),
      },
      loads: [],
      chamber: CHAMBER,
    },
  };
}

async function runCoupled(): Promise<SimResult> {
  const engine = createDynamicsSimEngine({
    chamberModelFactory: createTwoStrokeChamberModel,
  });
  const run = await engine.run({ compiled: compiledCoupled() });
  if (!run.ok) throw new Error(run.error.message);
  return run.value;
}

function series(result: SimResult, name: string): readonly number[] {
  const found = result.histories.find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`missing series ${name}`);
  return found.samples;
}

/** The fixture kinematics: pin travel below TDC at crank angle θ, m. */
function travelOf(theta: number): number {
  const r = CHAMBER.crankRadiusM;
  const l = 0.085;
  return (
    r +
    l -
    (r * Math.cos(theta) +
      Math.sqrt(l * l - r * r * Math.sin(theta) * Math.sin(theta)))
  );
}

describe("the ported two-stroke chamber model", () => {
  it("times the exhaust port on the PISTON's own travel (geometry, not angle)", () => {
    const model = buildChamber();
    const advance = (travel: number) =>
      model.advance({
        timeStepS: 0.001,
        mechanism: {
          slidePositionM: -travel,
          slideRateMPerS: 0,
          crankAngleRad: Math.PI,
          crankRateRadPerS: SEED.crankRateRadPerS,
        },
      });
    const closed = advance(0.01);
    if (!closed.ok) throw new Error(closed.error.message);
    expect(closed.value.telemetry.exhaustOpenFraction).toBe(0);
    const opening = advance(0.03);
    if (!opening.ok) throw new Error(opening.error.message);
    expect(opening.value.telemetry.exhaustOpenFraction).toBeCloseTo(0.5, 6);
    const full = advance(0.04);
    if (!full.ok) throw new Error(full.error.message);
    expect(full.value.telemetry.exhaustOpenFraction).toBe(1);
  });

  it("fires through the spark crossing and vents through the open port", () => {
    const model = buildChamber();
    // A kinematic march: BDC (θ = π) up through spark at −18° BTDC and
    // back down past the exhaust opening (θ ≈ +92° ATDC) at constant ω.
    const omega = 400;
    let theta = Math.PI;
    let peak = 0;
    let vented = false;
    for (let i = 0; i < 220 && theta < Math.PI * 2.2; i += 1) {
      const travel = travelOf(theta);
      const step = model.advance({
        timeStepS: 0.001,
        mechanism: {
          slidePositionM: -travel,
          slideRateMPerS: -(travelOf(theta + omega * 0.001) - travel) / 0.001,
          crankAngleRad: theta,
          crankRateRadPerS: omega,
        },
      });
      if (!step.ok) throw new Error(step.error.message);
      peak = Math.max(peak, step.value.telemetry.cylinderPressurePa);
      if (step.value.telemetry.exhaustFlowKgPerS > 0) vented = true;
      theta += omega * 0.001;
    }
    // The burn lit: peak pressure far above the motored compression
    // (~8 bar at CR 8), and the open exhaust carried mass out.
    expect(peak).toBeGreaterThan(15e5);
    expect(vented).toBe(true);
  });

  it("loads the piston occurrence along the slide axis", () => {
    const model = buildChamber();
    const step = model.advance({
      timeStepS: 0.001,
      mechanism: SEED,
    });
    if (!step.ok) throw new Error(step.error.message);
    expect(step.value.loads).toHaveLength(1);
    expect(step.value.loads[0]?.occurrenceId).toBe("piston");
    const f = step.value.loads[0]?.forceN ?? [0, 0, 0];
    // The seed pressure > crankcase → net force pushes toward BDC
    // (−axis for the TDC-pointing axis convention).
    expect(Math.abs(f[0] ?? 0)).toBeGreaterThan(0);
    expect(f[1]).toBeCloseTo(0, 12);
    expect(f[2]).toBeCloseTo(0, 12);
  });

  it("is deterministic: identical advances produce identical steps", () => {
    const a = buildChamber();
    const b = buildChamber();
    const mechanism = (travel: number, theta: number) => ({
      timeStepS: 0.001,
      mechanism: {
        slidePositionM: -travel,
        slideRateMPerS: 2,
        crankAngleRad: theta,
        crankRateRadPerS: 400,
      },
    });
    for (let i = 0; i < 20; i += 1) {
      const sA = a.advance(mechanism(0.001 * i, 0.5 * i));
      const sB = b.advance(mechanism(0.001 * i, 0.5 * i));
      if (!sA.ok || !sB.ok) throw new Error("advance declined");
      expect(sA.value).toEqual(sB.value);
    }
  });
});

describe("the coupled two-stroke march (combustion drives the crank)", () => {
  it("declines the coupled scenario when no chamber model is injected", async () => {
    const engine = createDynamicsSimEngine();
    const run = await engine.run({ compiled: compiledCoupled() });
    expect(run.ok).toBe(false);
    if (run.ok) return;
    expect(run.error.code).toBe("sim/backend-unavailable");
  });

  it("runs the real engine: firing impulses, speed ripple, positive work", async () => {
    const result = await runCoupled();
    expect(result.summary.status).toBe("completed");
    const pressure = series(result, "chamber:pressure");
    const crankRate = series(result, "joint:jnt_crank:dof0:rate");
    const crankAngle = series(result, "joint:jnt_crank:dof0:position");
    const intakePa = CHAMBER.charge.intakePressureBar * 1e5;
    // Firing impulses: peak pressure well above the charge (compression
    // + combustion), not a fixed-speed pressure trace replay.
    expect(Math.max(...pressure)).toBeGreaterThan(intakePa * 3);
    // The crank actually turns — several revolutions over the march.
    expect((crankAngle.at(-1) ?? 0) - (crankAngle[0] ?? 0)).toBeGreaterThan(
      2 * Math.PI,
    );
    // Speed ripple: the flywheel carries through firing gaps — the
    // crank rate is NOT constant.
    const rateMin = Math.min(...crankRate);
    const rateMax = Math.max(...crankRate);
    expect(rateMax - rateMin).toBeGreaterThan(0);
    // Positive net gas work on the mechanism — the kernel's own
    // ledger of what the chamber's piston force did, the honest brake
    // side (the chamber's raw ∫p·dV rides the histories as
    // "chamber:gas-work"; a boosted crankcase returns work through the
    // piston underside, so the mechanism's number is the audit).
    const externalWork = series(result, "energy:external-work");
    expect(externalWork.at(-1) ?? 0).toBeGreaterThan(0);
    // The quantities: BMEP, mean torque/speed, ripple — engine outputs.
    const quantity = (name: string) =>
      result.summary.quantities.find((entry) => entry.name === name)?.value;
    expect(quantity("bmep")).toBeGreaterThan(0);
    expect(quantity("brake-torque-last-rev")).toBeDefined();
    expect(quantity("crank-speed-mean")).toBeGreaterThan(0);
    expect(quantity("crank-speed-ripple")).toBeGreaterThan(0);
    expect(quantity("cylinder-pressure-peak")).toBeGreaterThan(intakePa * 3);
  }, 120_000);

  it("is deterministic: two identical coupled runs match bitwise", async () => {
    const [a, b] = await Promise.all([runCoupled(), runCoupled()]);
    expect(JSON.stringify(a.summary)).toBe(JSON.stringify(b.summary));
    expect(JSON.stringify(a.histories)).toBe(JSON.stringify(b.histories));
  }, 240_000);
});
