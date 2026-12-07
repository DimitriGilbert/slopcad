/**
 * The complete workbench's authoring pools: each one a pure function of
 * the CAD document — the pick lists and enablement facts the composition's
 * forms, strips, and rails read. Pure leaves; `complete-workbench.tsx`
 * calls them per render exactly as its inline pool code did.
 */

import { parseDatumPayload, type CadDocument } from "@slopcad/cad-core";
import type {
  CadFeatureBodyOption,
  CadFeatureSketchOption,
} from "./feature-forms";
import type { WorkbenchModelRailDatum } from "./zones/workbench-model-rail";

import { sceneOperandOfBody } from "./extrude";

/**
 * The sketch pool the sweep/loft forms pick from: every document sketch
 * record, name verbatim. The create verbs stay disabled until the pool
 * holds at least two sketches (sweep needs profile + path; a loft needs
 * two sections minimum).
 */
export function sketchOptionsOf(
  document: CadDocument,
): readonly CadFeatureSketchOption[] {
  return document.sketches.map((sketch) => ({
    id: sketch.id,
    name: sketch.name,
  }));
}

/** Sketch authoring needs a pool of at least two (see {@link sketchOptionsOf}). */
export function canAuthorSketchFeaturesOf(document: CadDocument): boolean {
  return document.sketches.length >= 2;
}

/** A thread needs a target solid: the document's last extrude (the hole
 * verb's enablement precedent). */
export function hasExtrudeBaseOf(document: CadDocument): boolean {
  return document.features.some((entry) => entry.kind === "extrude");
}

/** The datum-axis pool the helix form picks from: axis-kind records only. */
export function datumAxisOptionsOf(document: CadDocument) {
  return document.datums.flatMap((datum) => {
    const payload = parseDatumPayload(datum.datum);
    return payload.ok && payload.value.datumType === "axis"
      ? [{ id: datum.id, name: datum.name }]
      : [];
  });
}

/** The datum-PLANE pool the split form picks from: plane-kind records only. */
export function datumPlaneOptionsOf(document: CadDocument) {
  return document.datums.flatMap((datum) => {
    const payload = parseDatumPayload(datum.datum);
    return payload.ok && payload.value.datumType === "plane"
      ? [{ id: datum.id, name: datum.name }]
      : [];
  });
}

/**
 * The LEFT rail's Datums section: every datum record, named verbatim,
 * with its parsed kind beside it. Unlike the pools above this one is
 * not filtered to a type — the rail lists the document's datum
 * geometry, and an unreadable payload says so rather than vanishing.
 */
export function railDatumsOf(
  document: CadDocument,
): readonly WorkbenchModelRailDatum[] {
  return document.datums.map((datum) => {
    const payload = parseDatumPayload(datum.datum);
    return {
      id: datum.id,
      kind: payload.ok ? payload.value.datumType : null,
      name: datum.name,
    };
  });
}

/** The sheet-body pool the surface forms pick from (Phase 49): the
 * document's SHEET bodies, name verbatim. */
export function sheetOptionsOf(document: CadDocument): readonly {
  readonly id: string;
  readonly name: string;
}[] {
  return document.bodies
    .filter((body) => body.kind === "sheet")
    .map((body) => ({ id: body.id, name: body.name }));
}

/**
 * The live parameter names the feature dialogs' `$`-token autocomplete
 * offers (Phase 21): every document parameter, name verbatim — a
 * submitted `$name` resolves against THIS list, so the suggestions can
 * never promise a reference the document cannot resolve.
 */
export function parameterNameOptionsOf(
  document: CadDocument,
): readonly string[] {
  return document.parameters.parameters.map((parameter) => parameter.name);
}

/**
 * The body pool the boolean form picks from (Phase 44): the bodies whose
 * producer carries a computable scene (`sceneOperandOfBody` — a plain
 * extrusion's output, or a composition's: pad, hole, boolean, moved
 * body, whose computed solid the document pass hands the boolean scene).
 * Any other producer — the seeded document's translate and rotate
 * bodies, sheets — declines the operand and the scene would silently
 * keep the prior render, so it stays out of the pool, name verbatim —
 * the sketch pool's discipline.
 */
export function featureProducedBodiesOf(
  document: CadDocument,
): readonly CadFeatureBodyOption[] {
  return document.bodies.flatMap((body) =>
    sceneOperandOfBody(document, body.id) !== null
      ? [{ id: body.id, name: body.name }]
      : [],
  );
}
