/**
 * The coupled two-stroke demo's end-to-end pin: the authored
 * `twoStrokeCoupledScenarioDraft` through the REAL pipeline — the
 * record boundary's parse, the geometry-aware compile door, and the
 * routed dynamics engine carrying sim-combustion's ported chamber
 * model — on the demo's own mechanism wire. This is the run the
 * workbench's "Save the coupled engine scenario" button authors:
 * combustion pressure loads the piston, the crank finds its own
 * speed, and the flywheel carries through the firing gaps.
 */

import { describe, expect, it } from "vitest";
import { addDocumentSimulation, serializeSimScenario } from "@slopcad/cad-core";
import { compileSimScenarioWithGeometry } from "@slopcad/sim-core";
import { createTwoStrokeChamberModel } from "@slopcad/sim-combustion";
import { createDynamicsSimEngine } from "@slopcad/sim-dynamics";

import {
  TWO_STROKE_CHAMBER,
  twoStrokeCoupledScenarioDraft,
  twoStrokeDemoDocument,
  twoStrokeEpoAngleDeg,
  twoStrokeMechanismWire,
} from "./two-stroke-demo";

describe("the coupled two-stroke demo scenario", () => {
  it("derives the exhaust port timing from the model's own geometry", () => {
    // The authored uncover travels ARE the port edges: opening at
    // portYMm+portMm/2 (100 mm) and full at portYMm−portMm/2 (86 mm)
    // against the 123 mm TDC crown — the same derivation
    // twoStrokeEpoAngleDeg performs in angle terms (≈92° ATDC).
    expect(TWO_STROKE_CHAMBER.exhaustOpenTravelMm).toBeCloseTo(23, 6);
    expect(TWO_STROKE_CHAMBER.exhaustFullOpenTravelMm).toBeCloseTo(37, 6);
    const epo = twoStrokeEpoAngleDeg();
    expect(epo).toBeGreaterThan(85);
    expect(epo).toBeLessThan(105);
  });

  it("round-trips through the record boundary and the compile door", () => {
    const document = twoStrokeDemoDocument();
    const added = addDocumentSimulation(
      document,
      twoStrokeCoupledScenarioDraft(),
    );
    if (!added.ok) throw new Error(added.error.message);
    const serialized = serializeSimScenario(added.value.scenario);
    const compiled = compileSimScenarioWithGeometry({
      scenario: serialized,
      mechanism: twoStrokeMechanismWire(added.value.document),
    });
    if (!compiled.ok) throw new Error(compiled.error.message);
    const chamber = compiled.value.dynamics?.chamber;
    expect(chamber?.kind).toBe("ported-two-stroke");
    // The SI conversion: mm → m, mm² → m², mm³ → m³, rpm → rad/s.
    expect(chamber?.boreM).toBeCloseTo(0.04, 9);
    expect(chamber?.clearanceVolumeM3).toBeCloseTo(
      TWO_STROKE_CHAMBER.clearanceVolumeMm3 / 1e9,
      15,
    );
    expect(chamber?.ports.exhaustOpenTravelM).toBeCloseTo(0.023, 9);
    expect(chamber?.initialCrankSpeedRadPerS).toBeCloseTo(
      (4500 * 2 * Math.PI) / 60,
      6,
    );
  });

  it("runs the REAL engine — combustion drives the crank", async () => {
    const document = twoStrokeDemoDocument();
    const added = addDocumentSimulation(
      document,
      twoStrokeCoupledScenarioDraft(),
    );
    if (!added.ok) throw new Error(added.error.message);
    const serialized = serializeSimScenario(added.value.scenario);
    const compiled = compileSimScenarioWithGeometry({
      scenario: serialized,
      mechanism: twoStrokeMechanismWire(added.value.document),
    });
    if (!compiled.ok) throw new Error(compiled.error.message);
    const engine = createDynamicsSimEngine({
      chamberModelFactory: createTwoStrokeChamberModel,
    });
    const run = await engine.run({ compiled: compiled.value });
    if (!run.ok) throw new Error(run.error.message);
    const result = run.value;
    expect(result.summary.status).toBe("completed");
    const quantity = (name: string) =>
      result.summary.quantities.find((entry) => entry.name === name)?.value;
    // The engine outputs: firing impulses (pressure peaks far above
    // the charge), crank-speed ripple (never a fixed ω), and a
    // positive brake side — the honest numbers of a coupled run.
    expect(quantity("bmep")).toBeGreaterThan(0);
    expect(quantity("crank-speed-mean")).toBeGreaterThan(1000);
    expect(quantity("crank-speed-ripple")).toBeGreaterThan(0);
    expect(quantity("cylinder-pressure-peak")).toBeGreaterThan(10e5);
    expect(quantity("brake-work-last-rev")).toBeGreaterThan(0);
    // The mechanism history the animation consumes rides the same run.
    expect(result.histories.some((h) => h.name.startsWith("joint:"))).toBe(
      true,
    );
    expect(result.histories.some((h) => h.name === "chamber:pressure")).toBe(
      true,
    );
  }, 120_000);
});
