/**
 * The workbench engine's inspection readouts (Phase 27/46): the measure
 * tool's completion text, the document scene's per-body measurements, the
 * bounds/distance/radius/mass-properties inspections, and the Phase 46
 * section readout. Extracted verbatim from `../workbench-engine.tsx`
 * (Carve Batch 3).
 *
 * Pure per-render derivations — NO hooks, NO effects: the hook composes at
 * the readout consts' exact original position (after the session boot,
 * before the machine-timeline JSON), so the engine's hook and effect
 * sequence is untouched. The booted kernel's declared tightness enters the
 * bounds readout through `sessionBackendOf(backend)` (the same call the
 * pre-carve engine made).
 */

import { valueIn } from "@slopcad/cad-core";
import type {
  CadDocument,
  useCadSelection,
  useCadTools,
} from "@slopcad/cad-react";
import type { AppliedRenderState } from "./engine-types";
import type { FixtureSessionBackendId } from "../../render-fixture/session-backend";

import { boundsReadout } from "../bounds-inspection";
import { distanceReadout } from "../distance-inspection";
import { massPropertiesReadout } from "../mass-properties-inspection";
import { radiusReadout } from "../radius-inspection";
import { sectionInspectionReadout } from "../section-inspection";
import { sessionBackendOf } from "../../render-fixture/session-backend";

/** The parameters the inspection readouts derive from. */
export interface WorkbenchInspectionParams {
  /** The tool surface (the measure completion). */
  readonly toolsApi: ReturnType<typeof useCadTools>;
  /** The selection surface (each readout's selected references). */
  readonly selectionApi: ReturnType<typeof useCadSelection>;
  /** The applied render state, or `null` before the first settle. */
  readonly applied: AppliedRenderState | null;
  /** The booted worker backend (the bounds readout's tightness). */
  readonly backend: FixtureSessionBackendId | undefined;
  /** The live document snapshot (each readout's feature records). */
  readonly workbenchDocument: CadDocument;
}

/** The inspection readouts (the engine members this slice owns). */
export interface WorkbenchInspection {
  /** The measure tool's point-pair completion text, or `null`. */
  readonly measureText: string | null;
  /** The Phase 27 bounds inspection (see `../bounds-inspection`). */
  readonly boundsState: ReturnType<typeof boundsReadout>;
  /** The Phase 27.2 distance inspection (see `../distance-inspection`). */
  readonly referenceDistance: ReturnType<typeof distanceReadout>;
  /** The Phase 27.3 radius inspection (see `../radius-inspection`). */
  readonly radiusState: ReturnType<typeof radiusReadout>;
  /** The Phase 46 section inspection (see `../section-inspection`). */
  readonly sectionState: ReturnType<typeof sectionInspectionReadout>;
  /** The Phase 27.4 mass-properties inspection (see the module). */
  readonly massPropertiesState: ReturnType<typeof massPropertiesReadout>;
}

/**
 * Derives the inspection readouts for the current selection against the
 * applied scene. Invoked at the readout consts' exact original position —
 * see the hook-order pinning note in `../workbench-engine.tsx`.
 */
export function useWorkbenchInspection({
  toolsApi,
  selectionApi,
  applied,
  backend,
  workbenchDocument,
}: WorkbenchInspectionParams): WorkbenchInspection {
  // The measure tool's completion: the readout the Measurement block shows.
  const measureText =
    toolsApi.completion !== null &&
    toolsApi.completion.detail.kind === "measurement"
      ? valueIn(toolsApi.completion.detail.distance, "mm").toFixed(3)
      : null;

  // The document scene's per-body measurements: every rendered body's own
  // kernel numbers, keyed by body id — what the per-body readouts answer
  // from when the applied scene IS the document (Phase 16).
  const measuredBodies =
    applied === null
      ? undefined
      : "bodies" in applied.state.measurement
        ? new Map(
            applied.state.measurement.bodies.map((body) => [
              body.bodyId,
              body.measurement,
            ]),
          )
        : undefined;

  // The bounds inspection (Phase 27.1): the scene solid's kernel-measured
  // bounds displayed when the selection resolves to exactly the measured
  // body, with the booted kernel's declared tightness (see
  // ./bounds-inspection). The document scene answers per body — the
  // selected body's own bounds.
  const boundsState = boundsReadout({
    selected: selectionApi.selected,
    features: workbenchDocument.features,
    sceneBodyId:
      applied === null
        ? undefined
        : applied.state.projection.objects.find(
            (object) => object.bodyId !== undefined,
          )?.bodyId,
    bounds: applied === null ? undefined : applied.state.measurement.bounds,
    measuredBodies,
    tightBooleanBounds: sessionBackendOf(backend).tightBooleanBounds,
  });

  // The distance inspection (Phase 27.2): the selection's reference pair —
  // exactly two selected references — measured through the reference
  // matrix (see ./distance-inspection).
  const referenceDistance = distanceReadout({
    selected: selectionApi.selected,
    features: workbenchDocument.features,
    projection: applied === null ? undefined : applied.state.projection,
  });

  // The radius inspection (Phase 27.3): exactly one selected reference —
  // measured through the radius support matrix (see ./radius-inspection).
  const radiusState = radiusReadout({
    selected: selectionApi.selected,
    features: workbenchDocument.features,
    projection: applied === null ? undefined : applied.state.projection,
  });

  // The mass-properties inspection (Phase 27.4): the scene solid's
  // kernel-measured volume and surface area (see
  // ./mass-properties-inspection).
  // The section inspection (Phase 46): the active section plane's kernel
  // face measurements — present exactly when the settled scene cut one (see
  // ./section-inspection).
  const sectionState = sectionInspectionReadout({
    selected: selectionApi.selected,
    features: workbenchDocument.features,
    sceneBodyId:
      applied === null
        ? undefined
        : applied.state.projection.objects.find(
            (object) => object.bodyId !== undefined,
          )?.bodyId,
    sectionArea:
      applied === null || applied.state.section === undefined
        ? undefined
        : applied.state.section.areaMm2,
    sectionCentroid:
      applied === null || applied.state.section === undefined
        ? undefined
        : applied.state.section.centroidMm,
  });

  const massPropertiesState = massPropertiesReadout({
    selected: selectionApi.selected,
    features: workbenchDocument.features,
    sceneBodyId:
      applied === null
        ? undefined
        : applied.state.projection.objects.find(
            (object) => object.bodyId !== undefined,
          )?.bodyId,
    volume: applied === null ? undefined : applied.state.measurement.volume,
    area: applied === null ? undefined : applied.state.measurement.area,
    measuredBodies,
  });

  return {
    measureText,
    boundsState,
    referenceDistance,
    radiusState,
    sectionState,
    massPropertiesState,
  };
}
