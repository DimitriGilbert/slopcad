/**
 * The engine-chamber co-simulation seam (the coupled two-stroke work):
 * a `dynamics` scenario's stance may carry a `chamber` record — a
 * piston-driven 0D gas chamber whose cylinder/crankcase pressures
 * load the piston occurrence EVERY step. This module is PURE TYPES
 * AND DATA ONLY, exactly the `SimEngine` contract's discipline: the
 * compiled stance (SI, produced by the geometry-aware compile door),
 * the mechanism observation the dynamics engine hands the model, the
 * loads and telemetry the model hands back, and the factory type the
 * host injects.
 *
 * The seam's semantics, stated once:
 *
 * - **One chamber model per run, seeded at build**: the host's
 *   `SimChamberModelFactory` consumes the compiled stance plus the
 *   mechanism's INITIAL observation (the build pose — TDC by the
 *   stance's own convention) and returns a stateful
 *   {@link SimChamberModel}.
 * - **One advance per dynamics step**: the engine hands the model the
 *   mechanism state at the step's START (the previous step's result,
 *   the explicit first-order co-simulation coupling — the load the
 *   step integrates under is the chamber's own semi-implicit answer,
 *   the load-table's end-of-step precedent) and the model returns the
 *   {@link SimChamberLoad}s to merge into the step's control plus the
 *   telemetry row the run's histories carry.
 * - **Determinism is the whole stance** (law S2): a model is pure
 *   arithmetic over (stance, observation sequence) — no clocks, no
 *   randomness, no ambient state.
 */

import type { SimError } from "./errors";
import type { SimParseResult } from "./result";

/**
 * The mechanism observation a chamber model consumes each step: the
 * piston slider's raw DOF state and the crank revolute's raw DOF
 * state, verbatim from the dynamics step result. The slider DOF is
 * the pin's displacement along the joint's slide axis from the build
 * (TDC) pose — for a slide axis pointing from BDC toward TDC the
 * descent reads NEGATIVE (the demo's authored convention); the crank
 * DOF is the absolute crank angle with zero at the build pose, the
 * stance's TDC reference.
 */
export interface SimChamberMechanismState {
  /** The piston slider's DOF position, m. */
  readonly slidePositionM: number;
  /** The piston slider's DOF rate, m/s. */
  readonly slideRateMPerS: number;
  /** The crank revolute's DOF position, rad (zero at the TDC build pose). */
  readonly crankAngleRad: number;
  /** The crank revolute's DOF rate, rad/s. */
  readonly crankRateRadPerS: number;
}

/**
 * One load a chamber applies this step — the piston force the gas
 * pressures produce (the control's `loads` term's shape, the
 * application point left absent so the body's COG hosts it: the
 * piston's translation is the only generalized direction the axial
 * force does work on).
 */
export interface SimChamberLoad {
  readonly occurrenceId: string;
  /** The force, N, world components. */
  readonly forceN: readonly [number, number, number];
}

/**
 * The chamber's own telemetry after one advance — the run's gas-side
 * history row. Cumulative work is the chamber's OWN indicated ledger
 * (∫p·dV over the cylinder), which the energy audit reconciles
 * against the kernel's externalWorkJ (the force×velocity integral —
 * the same energy through the other door).
 */
export interface SimChamberTelemetry {
  /** The crank angle the advance ended at, rad (absolute DOF). */
  readonly crankAngleRad: number;
  /** The cylinder pressure at the advance's end, Pa. */
  readonly cylinderPressurePa: number;
  /** The cylinder gas temperature, K. */
  readonly cylinderTemperatureK: number;
  /** The cylinder charge mass, kg. */
  readonly cylinderMassKg: number;
  /** The burned (products) mass fraction of the charge, [0, 1]. */
  readonly burnedFraction: number;
  /** The crankcase pressure, Pa. */
  readonly crankcasePressurePa: number;
  /**
   * The gas torque the cylinder pressure exerts about the crank, N·m —
   * p·dV/dθ, the indicated-torque path (the mechanism's own reaction
   * torque shares inertia; this is the gas component alone).
   */
  readonly gasTorqueNPerM: number;
  /** Cumulative indicated work ∫p·dV since build, J. */
  readonly gasWorkJ: number;
  /** Instantaneous port mass flows, kg/s (positive INTO the cylinder/case). */
  readonly exhaustFlowKgPerS: number;
  readonly transferFlowKgPerS: number;
  readonly intakeFlowKgPerS: number;
  /** The exhaust port's uncovered fraction this advance, [0, 1]. */
  readonly exhaustOpenFraction: number;
}

/** What one advance consumes: the step about to be integrated. */
export interface SimChamberAdvanceInput {
  /** The dynamics time step, s (the chamber substeps internally). */
  readonly timeStepS: number;
  /** The mechanism state at the step's start. */
  readonly mechanism: SimChamberMechanismState;
}

/** What one advance returns: the step's loads plus its telemetry row. */
export interface SimChamberStep {
  readonly loads: readonly SimChamberLoad[];
  readonly telemetry: SimChamberTelemetry;
}

/**
 * A compiled, stateful chamber model: one {@link SimChamberModel.advance}
 * per dynamics step. Deterministic by law S2 — an identical stance,
 * seed, and observation sequence produce bitwise-identical outputs.
 */
export interface SimChamberModel {
  /** The model's stable id (e.g. "ported-two-stroke-chamber"). */
  readonly id: string;
  advance(
    input: SimChamberAdvanceInput,
  ): SimParseResult<SimChamberStep, SimError>;
}

/**
 * The SI-compiled chamber stance (the compile door's product; the
 * record form authors mm/mm²/mm³, bar, K, rpm). `kind` is the model
 * vocabulary — `"ported-two-stroke"` today; a factory declines a kind
 * it does not implement with a `sim/*` code, never guesses.
 */
export interface CompiledSimDynamicsChamber {
  readonly kind: "ported-two-stroke";
  /** The fuel (the engine subset — the fuels with a flame-speed fit). */
  readonly fuel: "C8H18-ISO" | "C8H18-N";
  /** The piston occurrence the net gas force loads. */
  readonly pistonOccurrenceId: string;
  /** The slider joint whose DOF is the pin's travel. */
  readonly pistonJointId: string;
  /** The revolute joint whose DOF is the crank angle (zero at TDC). */
  readonly crankJointId: string;
  /** The slide axis in world components (the force vector's direction). */
  readonly slideAxis: readonly [number, number, number];
  readonly boreM: number;
  readonly crankRadiusM: number;
  /** The TDC clearance volume, m³. */
  readonly clearanceVolumeM3: number;
  /** The crankcase's volume at BDC, m³ (the pumping reservoir). */
  readonly crankcaseBdcVolumeM3: number;
  readonly ports: {
    /** Pin travel below TDC where the exhaust port starts to open, m. */
    readonly exhaustOpenTravelM: number;
    /** Pin travel below TDC where it is fully open, m. */
    readonly exhaustFullOpenTravelM: number;
    /** The exhaust port's effective flow area, m². */
    readonly exhaustAreaM2: number;
    /** The transfer port's open/full-open pin travels, m (authored). */
    readonly transferOpenTravelM: number;
    readonly transferFullOpenTravelM: number;
    readonly transferAreaM2: number;
    /** The crankcase reed intake's effective area, m². */
    readonly intakeAreaM2: number;
  };
  readonly charge: {
    /** The fresh charge's delivery pressure, bar. */
    readonly intakePressureBar: number;
    /** The fresh charge's delivery temperature, K. */
    readonly intakeTK: number;
    readonly equivalenceRatio: number;
  };
  readonly spark: {
    /** Spark timing, crank degrees BEFORE compression TDC. */
    readonly timingBTDCDeg: number;
    readonly turbulenceSpeedMultiplier?: number;
  };
  readonly wallHeat:
    | { readonly mode: "adiabatic" }
    | { readonly mode: "woschni"; readonly wallTemperatureK: number };
  /** The exhaust/intake ambient reference, bar. */
  readonly ambientPressureBar: number;
  /** The free-engine start speed, rad/s (authored rpm, converted at the door). */
  readonly initialCrankSpeedRadPerS?: number;
}

/**
 * The host's chamber-model provider: builds one stateful model per run
 * from the compiled stance plus the mechanism's build-pose observation
 * — the provider seam exactly as the dynamics-engine factory is one.
 */
export type SimChamberModelFactory = (
  chamber: CompiledSimDynamicsChamber,
  seed: SimChamberMechanismState,
) => SimParseResult<SimChamberModel, SimError>;
