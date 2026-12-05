/**
 * The ported two-stroke chamber model — the coupled engine's gas side
 * (ROADMAP-SIM's Phase 68 "full coupling" intent made real): a
 * time-marched, filling-and-emptying 0D chamber consumed per dynamics
 * step through sim-core's {@link SimChamberModel} seam.
 *
 * ## The model, stated
 *
 * Three ideal-gas reservoirs exchange mass through piston-timed ports:
 *
 * - **ambient** — the exhaust sink and the intake source (the stance's
 *   ambient pressure and intake charge state);
 * - **crankcase** — the two-stroke's pump: a frozen REACTANT mixture
 *   whose volume the piston underside sweeps (V_cc = V_bdc − A_p·pin
 *   travel), fed by a reed intake (check valve: flow only when the
 *   case dips below ambient) and emptied through the transfer port;
 * - **cylinder** — a SINGLE zone with tracked composition: the
 *   reactant/products blend's specific internal energy inverts to
 *   temperature with the products' own frozen gas constant (chemical
 *   release emerges as reclassification per the Wiebe schedule, the
 *   same conservative-by-construction bookkeeping the Otto cycle's
 *   zone energies carry — no explicit heat-release source).
 *
 * Port timing is POSITION-timed, never angle-assumed: the piston's
 * real pin travel uncovers each port linearly between its authored
 * open and full-open travels (the model's own geometry, restated in
 * the stance), so exhaust/transfer windows breathe with the actual
 * mechanism — speed ripple and all. Flows are isentropic orifice
 * discharges (the Pulkrabek treatment the roadmap cites), choked or
 * subsonic per the pressure ratio, bidirectional where physics
 * demands (exhaust and transfer; the intake is a check valve).
 *
 * Wall heat is Woschni on the cylinder with the run's ACTUAL piston
 * speed (the coupled march knows it — the closed-cycle's C1·c̄_m
 * estimate upgraded); the C2 combustion-velocity term is omitted —
 * its motored-trace input does not exist in a coupled march (stated,
 * the honest drop). The burn's duration grounds on the same
 * Metghalchi–Keck flame speed as the Otto cycle (half-bore travel at
 * the spark state); its ANGLE measure uses the crank's real rate at
 * the spark, so the burn stretches when the engine lugs.
 *
 * The force the model returns is the NET gas load on the piston:
 * (p_cyl − p_cc)·A_p against the slide axis — the crankcase's pumping
 * back-pressure is a real two-stroke loss, kept inside the force
 * rather than post-hoc.
 *
 * Fidelity boundary, stated once: single-zone FROZEN products (no
 * equilibrium table, no two-zone burn front — the closed cycle's
 * machinery stays its own); crankcase gas treated as reactants at
 * the intake temperature (no crankcase heat transfer); the
 * spark fires every crank revolution regardless of trapped quality.
 * Determinism is bitwise: fixed substep count, fixed bisection
 * counts, no clocks (law S2).
 */

import {
  type CompiledSimDynamicsChamber,
  type SimChamberMechanismState,
  type SimChamberModel,
  type SimChamberModelFactory,
  type SimChamberStep,
  type SimChamberTelemetry,
  type SimError,
  SIM_ERROR_CODES,
  simError,
  simFail,
  simOk,
  type SimParseResult,
} from "@slopcad/sim-core";

import {
  completeCombustionOf,
  frozenInternalEnergyJPerKg,
  frozenMixture,
  frozenTemperatureFromInternalEnergyK,
  type FrozenMixture,
} from "./gas-properties";
import { laminarFlameSpeedMPerS } from "./flame-speed";
import { premixedFuelAirInlet } from "./inlet";
import {
  WIEBE_DEFAULT,
  wiebeBurnedFraction,
  woschniHeatTransferCoefficientWPerM2K,
  DEFAULT_TURBULENCE_SPEED_MULTIPLIER,
  WOSCHNI_C1_CLOSED,
} from "./engine-cycle";

/** The model's stable id (the factory's registered name). */
export const TWO_STROKE_CHAMBER_MODEL_ID = "ported-two-stroke-chamber";

/**
 * The chamber's internal substep count per dynamics step: fixed, so
 * the march is deterministic. At the demo's 1 ms outer step this is a
 * 0.125 ms gas step — ~90 substeps per crank revolution at 6000 rpm,
 * the resolution the blowdown window needs.
 */
export const CHAMBER_SUBSTEPS_PER_STEP = 8;

/** The port discharge coefficient (the standard sharp-edged value). */
export const PORT_DISCHARGE_COEFFICIENT = 0.7;

/** The temperature-inversion bracket and its fixed bisection count. */
const T_BRACKET: readonly [number, number] = [150, 4000];
const T_BISECTIONS = 48;

interface Blend {
  readonly unburned: FrozenMixture;
  readonly products: FrozenMixture;
}

/** Inverts the blend's specific energy to temperature (fixed bisection). */
function blendTemperatureK(
  blend: Blend,
  burnedFraction: number,
  uJPerKg: number,
): number {
  const uAt = (t: number): number =>
    (1 - burnedFraction) * frozenInternalEnergyJPerKg(blend.unburned, t) +
    burnedFraction * frozenInternalEnergyJPerKg(blend.products, t);
  let lo = T_BRACKET[0];
  let hi = T_BRACKET[1];
  for (let i = 0; i < T_BISECTIONS; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (uAt(mid) < uJPerKg) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

/** The blend's mass-weighted gas constant, J/(kg·K). */
function blendGasConstant(blend: Blend, burnedFraction: number): number {
  return (
    (1 - burnedFraction) * blend.unburned.gasConstantJPerKgK +
    burnedFraction * blend.products.gasConstantJPerKgK
  );
}

/**
 * The isentropic orifice mass flow, kg/s, positive downstream
 * (upstream → downstream): subsonic below the critical ratio, choked
 * at it — the Pulkrabek filling-and-emptying treatment.
 */
function orificeFlowKgPerS(input: {
  readonly areaM2: number;
  readonly upstreamPPa: number;
  readonly upstreamTK: number;
  readonly upstreamR: number;
  readonly downstreamPPa: number;
}): number {
  if (
    input.areaM2 <= 0 ||
    input.upstreamPPa <= 0 ||
    input.upstreamTK <= 0 ||
    input.downstreamPPa >= input.upstreamPPa
  ) {
    return 0;
  }
  const gamma = 1.35;
  const ratio = input.downstreamPPa / input.upstreamPPa;
  const critical = Math.pow(2 / (gamma + 1), gamma / (gamma - 1));
  let flux: number;
  if (ratio <= critical) {
    flux =
      input.upstreamPPa *
      Math.sqrt(gamma / (input.upstreamR * input.upstreamTK)) *
      Math.pow(2 / (gamma + 1), (gamma + 1) / (2 * (gamma - 1)));
  } else {
    flux =
      input.upstreamPPa *
      Math.sqrt(
        ((2 * gamma) / (gamma - 1)) *
          (1 / (input.upstreamR * input.upstreamTK)) *
          (Math.pow(ratio, 2 / gamma) - Math.pow(ratio, (gamma + 1) / gamma)),
      );
  }
  return PORT_DISCHARGE_COEFFICIENT * input.areaM2 * flux;
}

/** The open fraction of a piston-timed port at a pin travel, [0, 1]. */
function portOpenFraction(travel: number, open: number, full: number): number {
  if (travel <= open) return 0;
  if (travel >= full) return 1;
  return (travel - open) / (full - open);
}

/** One reservoir's state (the cylinder's adds composition). */
interface ChamberState {
  /** Cylinder: mass, total energy, products mass (kg, J, kg). */
  mCyl: number;
  uCyl: number;
  mBurned: number;
  /** Crankcase: mass and total energy (kg, J — reactants throughout). */
  mCc: number;
  uCc: number;
  /** The per-cycle Wiebe bookkeeping, armed at each spark crossing. */
  unburnedMassAtSpark: number;
  burnedMassAtSpark: number;
  readonly sparkAngleRad: number;
  /** The previous substep's wrapped angle (crossing detection). */
  lastWrappedRad: number;
  /** Cumulative indicated work ∫p·dV, J. */
  gasWorkJ: number;
  /** The last telemetry row's flow bookkeeping. */
  exhaustFlowKgPerS: number;
  transferFlowKgPerS: number;
  intakeFlowKgPerS: number;
  exhaustOpen: number;
  crankAngleRad: number;
}

/**
 * The ported two-stroke chamber model factory — the host's injection
 * for the dynamics engine's chamber seam. The seed's mechanism state
 * is the build pose: crank angle 0 at TDC, slide DOF 0 (the stance's
 * documented convention).
 */
export const createTwoStrokeChamberModel: SimChamberModelFactory = (
  chamber: CompiledSimDynamicsChamber,
  seed: SimChamberMechanismState,
): SimParseResult<SimChamberModel, SimError> => {
  if (chamber.kind !== "ported-two-stroke") {
    return simFail(
      simError(
        SIM_ERROR_CODES.scenarioInvalid,
        `The two-stroke chamber factory serves "ported-two-stroke" stances; "${String(chamber.kind)}" is not one.`,
        chamber.kind,
      ),
    );
  }
  const inlet = premixedFuelAirInlet({
    fuel: chamber.fuel,
    equivalenceRatio: chamber.charge.equivalenceRatio,
    inletTK: chamber.charge.intakeTK,
  });
  if (!inlet.ok) return inlet;
  const unburnedMix = frozenMixture(inlet.value.species);
  if (!unburnedMix.ok) return unburnedMix;
  const productsMix = frozenMixture(
    completeCombustionOf(inlet.value.species).species,
  );
  if (!productsMix.ok) return productsMix;
  const unburned = unburnedMix.value;
  const products = productsMix.value;
  const blend: Blend = { unburned, products };

  const aP = (Math.PI * chamber.boreM ** 2) / 4;
  const strokeM = 2 * chamber.crankRadiusM;
  const ambientPa = chamber.ambientPressureBar * 1e5;
  const pAmbient = ambientPa;
  const chargePa = chamber.charge.intakePressureBar * 1e5;
  const tIntake = chamber.charge.intakeTK;
  const uIntakeJPerKg = frozenInternalEnergyJPerKg(unburned, tIntake);
  const hIntakeJPerKg = uIntakeJPerKg + unburned.gasConstantJPerKgK * tIntake;

  // Seed: the build pose is TDC — the cylinder holds the clearance
  // volume at the charge state, the crankcase its own fill at ambient.
  // The case's TDC volume is its BDC stance PLUS the swept volume (the
  // piston underside pumps: the case is largest with the piston up).
  const vCyl0 = chamber.clearanceVolumeM3;
  const mCyl0 = (chargePa * vCyl0) / (unburned.gasConstantJPerKgK * tIntake);
  const mCc0 =
    (pAmbient * (chamber.crankcaseBdcVolumeM3 + aP * strokeM)) /
    (unburned.gasConstantJPerKgK * tIntake);
  const state: ChamberState = {
    mCyl: mCyl0,
    uCyl: mCyl0 * uIntakeJPerKg,
    mBurned: 0,
    mCc: Math.max(mCc0, 0),
    uCc: Math.max(mCc0, 0) * uIntakeJPerKg,
    unburnedMassAtSpark: 0,
    burnedMassAtSpark: 0,
    sparkAngleRad: (-chamber.spark.timingBTDCDeg * Math.PI) / 180,
    lastWrappedRad: Number.NaN,
    gasWorkJ: 0,
    exhaustFlowKgPerS: 0,
    transferFlowKgPerS: 0,
    intakeFlowKgPerS: 0,
    exhaustOpen: 0,
    crankAngleRad: seed.crankAngleRad,
  };
  const turbulence =
    chamber.spark.turbulenceSpeedMultiplier ??
    DEFAULT_TURBULENCE_SPEED_MULTIPLIER;
  // The burn state: armed once the flame speed is grounded at spark.
  let burn: {
    readonly durationRad: number;
    readonly startAngle: number;
  } | null = null;
  let lastP = chargePa;
  let lastTcyl = tIntake;
  let lastXb = 0;
  let lastVCc = chamber.crankcaseBdcVolumeM3;
  let lastPinRate = -seed.slideRateMPerS;
  let lastCrankRate = seed.crankRateRadPerS;

  const slideAxis = chamber.slideAxis;
  const pistonId = chamber.pistonOccurrenceId;
  const model: SimChamberModel = {
    id: TWO_STROKE_CHAMBER_MODEL_ID,
    advance(input): SimParseResult<SimChamberStep, SimError> {
      const dtOuter = input.timeStepS;
      const m = input.mechanism;
      const travel0 = -m.slidePositionM;
      const vPin = -m.slideRateMPerS;
      const dt = dtOuter / CHAMBER_SUBSTEPS_PER_STEP;
      for (let sub = 1; sub <= CHAMBER_SUBSTEPS_PER_STEP; sub += 1) {
        const frac = sub / CHAMBER_SUBSTEPS_PER_STEP;
        // The chamber's domain is pin travel inside the stroke; the
        // predictor is clamped into it (a mechanism that leaves it has
        // outrun the stance, stated — never an unbounded volume).
        const travel = Math.min(
          Math.max(travel0 + vPin * dtOuter * frac, 0),
          strokeM,
        );
        const theta = m.crankAngleRad + m.crankRateRadPerS * dtOuter * frac;
        state.crankAngleRad = theta;
        const vCyl = chamber.clearanceVolumeM3 + aP * travel;
        // The crankcase: largest at TDC, swept by the piston underside.
        const vCc = chamber.crankcaseBdcVolumeM3 + aP * (strokeM - travel);
        const xb = state.mCyl > 0 ? state.mBurned / state.mCyl : 0;
        const rMix = blendGasConstant(blend, xb);
        const uCylJPerKg =
          state.mCyl > 0 ? state.uCyl / state.mCyl : uIntakeJPerKg;
        const tCyl = blendTemperatureK(blend, xb, uCylJPerKg);
        const pCyl = (state.mCyl * rMix * tCyl) / Math.max(vCyl, 1e-9);
        const uCcJPerKg = state.mCc > 0 ? state.uCc / state.mCc : uIntakeJPerKg;
        const tCc = frozenTemperatureFromInternalEnergyK(unburned, uCcJPerKg);
        const pCc =
          (state.mCc * unburned.gasConstantJPerKgK * tCc) / Math.max(vCc, 1e-9);

        // --- The port windows (position-timed, the mechanism's own travel)
        const fE = portOpenFraction(
          travel,
          chamber.ports.exhaustOpenTravelM,
          chamber.ports.exhaustFullOpenTravelM,
        );
        const fT = portOpenFraction(
          travel,
          chamber.ports.transferOpenTravelM,
          chamber.ports.transferFullOpenTravelM,
        );
        state.exhaustOpen = fE;

        // --- Mass flows (upstream enthalpy carried with the stream)
        const dmExhaust =
          orificeFlowKgPerS({
            areaM2: fE * chamber.ports.exhaustAreaM2,
            upstreamPPa: pCyl,
            upstreamTK: tCyl,
            upstreamR: rMix,
            downstreamPPa: pAmbient,
          }) * dt;
        const dmTransfer =
          orificeFlowKgPerS({
            areaM2: fT * chamber.ports.transferAreaM2,
            upstreamPPa: pCc,
            upstreamTK: tCc,
            upstreamR: unburned.gasConstantJPerKgK,
            downstreamPPa: pCyl,
          }) * dt;
        const dmBackflow =
          fT > 0 && pCyl > pCc
            ? orificeFlowKgPerS({
                areaM2: fT * chamber.ports.transferAreaM2,
                upstreamPPa: pCyl,
                upstreamTK: tCyl,
                upstreamR: rMix,
                downstreamPPa: pCc,
              }) * dt
            : 0;
        const dmIntake =
          chargePa > pCc
            ? orificeFlowKgPerS({
                areaM2: chamber.ports.intakeAreaM2,
                upstreamPPa: chargePa,
                upstreamTK: tIntake,
                upstreamR: unburned.gasConstantJPerKgK,
                downstreamPPa: pCc,
              }) * dt
            : 0;

        // --- The Wiebe burn: mass reclassification releases the
        // chemical energy by construction (products carry less u at
        // the same T, so T and p rise at constant U before work/heat).
        // The spark RE-ARMS on every crossing of its authored angle —
        // a two-stroke fires once per crank revolution.
        const wrapped =
          ((((theta + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) %
            (2 * Math.PI)) -
          Math.PI;
        const prevWrapped = state.lastWrappedRad;
        const crossed =
          Number.isFinite(prevWrapped) &&
          ((prevWrapped < state.sparkAngleRad &&
            wrapped >= state.sparkAngleRad) ||
            (wrapped < prevWrapped &&
              (state.sparkAngleRad > prevWrapped ||
                state.sparkAngleRad <= wrapped)));
        state.lastWrappedRad = wrapped;
        if (crossed) {
          const flame = laminarFlameSpeedMPerS({
            fuel: chamber.fuel,
            equivalenceRatio: chamber.charge.equivalenceRatio,
            unburnedTK: tCyl,
            pressureBar: pCyl / 1e5,
          });
          if (!flame.ok) return flame;
          const durationS =
            chamber.boreM / 2 / (turbulence * flame.value.speedMPerS);
          burn = {
            durationRad: Math.max(m.crankRateRadPerS, 1) * durationS,
            startAngle: theta,
          };
          state.unburnedMassAtSpark = state.mCyl - state.mBurned;
          state.burnedMassAtSpark = state.mBurned;
        }
        let dmBurned = 0;
        if (burn !== null && state.unburnedMassAtSpark > 0) {
          const elapsed = theta - burn.startAngle;
          const xbW = wiebeBurnedFraction(
            {
              sparkAngleRad: 0,
              burnDurationRad: burn.durationRad,
              wiebe: WIEBE_DEFAULT,
            },
            elapsed,
          );
          const target =
            state.burnedMassAtSpark + state.unburnedMassAtSpark * xbW;
          if (target > state.mBurned) {
            dmBurned = Math.min(
              target - state.mBurned,
              state.mCyl - state.mBurned,
            );
          }
        }
        // The released energy: reclassifying reactant mass to product
        // mass at the same specific-u basis is the chemical release —
        // implemented as the energy difference the blend carries.
        const uReactJPerKg = frozenInternalEnergyJPerKg(unburned, tCyl);
        const uProdJPerKg = frozenInternalEnergyJPerKg(products, tCyl);
        const uReleaseJ = dmBurned * (uReactJPerKg - uProdJPerKg);

        // --- Wall heat (Woschni, the ACTUAL piston speed)
        let qWallRate = 0;
        if (chamber.wallHeat.mode === "woschni") {
          const h = woschniHeatTransferCoefficientWPerM2K({
            boreM: chamber.boreM,
            pressureBar: pCyl / 1e5,
            gasTK: tCyl,
            gasVelocityMPerS:
              WOSCHNI_C1_CLOSED * Math.max(Math.abs(vPin), 0.01),
          });
          const clearanceHeight = chamber.clearanceVolumeM3 / aP;
          const area =
            2 * aP + Math.PI * chamber.boreM * (clearanceHeight + travel);
          qWallRate = h * area * (tCyl - chamber.wallHeat.wallTemperatureK);
        }

        // --- Conservative explicit advance per reservoir.
        const hCyl = uCylJPerKg + rMix * tCyl;
        const hCc = uCcJPerKg + unburned.gasConstantJPerKgK * tCc;
        const dmCyl = dmTransfer - dmExhaust - dmBackflow;
        const dmCc = dmIntake - dmTransfer + dmBackflow;
        const dVCyl = aP * (vPin * dt);
        const dVCc = -aP * (vPin * dt);
        state.uCyl +=
          -pCyl * dVCyl -
          qWallRate * dt +
          dmTransfer * hCc -
          (dmExhaust + dmBackflow) * hCyl +
          uReleaseJ;
        state.uCc +=
          -pCc * dVCc +
          dmIntake * hIntakeJPerKg -
          dmTransfer * hCc +
          dmBackflow * hCyl;
        const burnedEscape =
          state.mCyl > 0
            ? ((dmExhaust + dmBackflow) * state.mBurned) / state.mCyl
            : 0;
        state.mBurned = Math.max(state.mBurned + dmBurned - burnedEscape, 0);
        state.mCyl = Math.max(state.mCyl + dmCyl, 0);
        // Burned mass can never exceed the charge it composes (outflow
        // under the mixture-fraction assumption leaves the ratio
        // invariant; the clamp guards the explicit-step wobble).
        state.mBurned = Math.min(state.mBurned, state.mCyl);
        state.mCc = Math.max(state.mCc + dmCc, 0);
        state.gasWorkJ += pCyl * dVCyl;
        if (dt > 0) {
          state.exhaustFlowKgPerS = dmExhaust / dt;
          state.transferFlowKgPerS = dmTransfer / dt;
          state.intakeFlowKgPerS = dmIntake / dt;
        }
        lastP = pCyl;
        lastTcyl = tCyl;
        lastXb = state.mCyl > 0 ? state.mBurned / state.mCyl : 0;
        lastVCc = vCc;
        lastPinRate = vPin;
        lastCrankRate = m.crankRateRadPerS;
      }
      // The net gas load: (p_cyl − p_cc)·A_p against the slide axis —
      // the crankcase's back-pressure is the pumping loss, inside the
      // force (stated). The axis points TDC-ward, so the cylinder's
      // pressure pushing toward BDC is NEGATIVE along it.
      const uCcJPerKg = state.mCc > 0 ? state.uCc / state.mCc : uIntakeJPerKg;
      const tCc = frozenTemperatureFromInternalEnergyK(unburned, uCcJPerKg);
      const pCc = (state.mCc * unburned.gasConstantJPerKgK * tCc) / lastVCc;
      const forceMag = -(lastP - pCc) * aP;
      // The gas torque about the crank: τ·ω = (p_cyl − p_cc)·dV/dt —
      // exact for the slider-crank (the pin's axial rate is dV/dt/A_p
      // by construction). At a dead-stopped crank the kinematic ratio
      // is indeterminate; dx/dθ there is ~zero anyway, reported as 0.
      const gasTorque =
        Math.abs(lastCrankRate) > 1e-9
          ? ((lastP - pCc) * aP * lastPinRate) / lastCrankRate
          : 0;
      const telemetry: SimChamberTelemetry = {
        crankAngleRad: state.crankAngleRad,
        cylinderPressurePa: lastP,
        cylinderTemperatureK: lastTcyl,
        cylinderMassKg: state.mCyl,
        burnedFraction: lastXb,
        crankcasePressurePa: pCc,
        gasTorqueNPerM: gasTorque,
        gasWorkJ: state.gasWorkJ,
        exhaustFlowKgPerS: state.exhaustFlowKgPerS,
        transferFlowKgPerS: state.transferFlowKgPerS,
        intakeFlowKgPerS: state.intakeFlowKgPerS,
        exhaustOpenFraction: state.exhaustOpen,
      };
      return simOk({
        loads: [
          {
            occurrenceId: pistonId,
            forceN: [
              slideAxis[0] * forceMag,
              slideAxis[1] * forceMag,
              slideAxis[2] * forceMag,
            ],
          },
        ],
        telemetry,
      });
    },
  };
  return simOk(model);
};
