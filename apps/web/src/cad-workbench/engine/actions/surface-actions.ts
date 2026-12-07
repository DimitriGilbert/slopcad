/**
 * The workbench engine's surface family (Carve Batch 4): the Phase 49
 * surface tab's five authoring actions — create-sheet, trim-surface,
 * thicken-surface, knit-surface, offset-surface — each committing its
 * parameters, the SHEET output body, and the bridge feature kind in ONE
 * atomic transaction (the loft action's pattern; Phase 21 `$name`
 * references through the feature-slot seam). Extracted verbatim from
 * `../../workbench-engine.tsx`; every free read arrives through the shared
 * {@link WorkbenchActionContext}.
 *
 * Composition law: NO effects — callbacks only.
 * `../../workbench-engine.tsx` invokes this hook after the curve-sketch
 * features and before the helix/thread family (the families' original
 * first-member order; see the hook-order pinning note there).
 */

import {
  createBodyId,
  createFeatureId,
  createParameterId,
  dimensionless,
  length,
  type DatumId,
} from "@slopcad/cad-core";
import type { BodyId } from "@slopcad/cad-react";
import type { WorkbenchActionContext } from "../action-context";
import type { FeatureFormOutcome, WorkbenchEngine } from "../engine-types";
import type {
  FeatureNumberValue,
  FeatureValueSlot,
} from "../../parameter-reference";

import {
  featureSlotCreateCommand,
  featureSlotInputId,
  resolveFeatureNumberValue,
} from "../../parameter-reference";

/** The surface family's surface (the engine members this slice owns). */
export interface WorkbenchSurfaceActions {
  /** The Phase 49 sheet creation action (a datum plane's bounded patch). */
  readonly handleCreateSheet: WorkbenchEngine["handleCreateSheet"];
  /** The Phase 49 trim action (a tool body's kept side of a sheet). */
  readonly handleTrimSurface: WorkbenchEngine["handleTrimSurface"];
  /** The Phase 49 thicken action (a sheet grown into a solid). */
  readonly handleThickenSurface: WorkbenchEngine["handleThickenSurface"];
  /** The Phase 49 knit action (sheets sewn at a tolerance). */
  readonly handleKnitSurface: WorkbenchEngine["handleKnitSurface"];
  /** The Phase 49 offset action (a sheet displaced by a distance). */
  readonly handleOffsetSurface: WorkbenchEngine["handleOffsetSurface"];
}

/**
 * The surface family: the surface tab's five authoring actions. Every
 * free read comes from `context` — the family never reaches back into
 * the barrel.
 */
export function useWorkbenchSurfaceActions({
  documentApi,
  workbenchDocument,
  counters,
  bump,
  setActiveScene,
}: WorkbenchActionContext): WorkbenchSurfaceActions {
  // The Phase 49 surface actions: the surface tab's authoring tier. Each
  // commits its parameters, the SHEET output body (the `body.create`
  // command's kind marker), and the bridge feature kind in ONE atomic
  // transaction — the loft action's pattern. Kernel execution rides the
  // `create-sheet` / `trim-surface` / `thicken-surface` bridge kinds.
  // Phase 21: the bound values accept `$name` references — the draft
  // action's seam.
  const handleCreateSheet = (submission: {
    readonly datumId: DatumId;
    readonly uMinMm: FeatureNumberValue;
    readonly uMaxMm: FeatureNumberValue;
    readonly vMinMm: FeatureNumberValue;
    readonly vMaxMm: FeatureNumberValue;
  }): FeatureFormOutcome => {
    const uMin = resolveFeatureNumberValue(
      submission.uMinMm,
      workbenchDocument.parameters,
      {
        dimension: "length",
        label: "The u minimum",
      },
    );
    if (!uMin.ok) return uMin;
    const uMax = resolveFeatureNumberValue(
      submission.uMaxMm,
      workbenchDocument.parameters,
      {
        dimension: "length",
        label: "The u maximum",
      },
    );
    if (!uMax.ok) return uMax;
    const vMin = resolveFeatureNumberValue(
      submission.vMinMm,
      workbenchDocument.parameters,
      {
        dimension: "length",
        label: "The v minimum",
      },
    );
    if (!vMin.ok) return vMin;
    const vMax = resolveFeatureNumberValue(
      submission.vMaxMm,
      workbenchDocument.parameters,
      {
        dimension: "length",
        label: "The v maximum",
      },
    );
    if (!vMax.ok) return vMax;
    const n = counters.surface + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_surface${suffix}`);
    const featureId = createFeatureId(`feat_surface${suffix}`);
    const kindParam = createParameterId(`param_surface_kind${suffix}`);
    const boundSlots: readonly FeatureValueSlot[] = [
      {
        resolution: uMin,
        literalId: createParameterId(`param_surface_umin${suffix}`),
        literalName: `surfaceUMin${suffix}`,
        toLiteralValue: length,
      },
      {
        resolution: uMax,
        literalId: createParameterId(`param_surface_umax${suffix}`),
        literalName: `surfaceUMax${suffix}`,
        toLiteralValue: length,
      },
      {
        resolution: vMin,
        literalId: createParameterId(`param_surface_vmin${suffix}`),
        literalName: `surfaceVMin${suffix}`,
        toLiteralValue: length,
      },
      {
        resolution: vMax,
        literalId: createParameterId(`param_surface_vmax${suffix}`),
        literalName: `surfaceVMax${suffix}`,
        toLiteralValue: length,
      },
    ];
    const boundCommands = boundSlots
      .map(featureSlotCreateCommand)
      .filter((command) => command !== null);
    const committed = documentApi.applyTransaction({
      commands: [
        {
          type: "parameter.create" as const,
          id: kindParam,
          name: `surfaceKind${suffix}`,
          value: dimensionless(0),
        },
        ...boundCommands,
        {
          type: "body.create" as const,
          id: bodyId,
          name: `surface ${String(n)}`,
          kind: "sheet" as const,
        },
        {
          type: "feature.create" as const,
          id: featureId,
          kind: "create-sheet",
          inputs: [
            { kind: "datum" as const, id: submission.datumId },
            { kind: "parameter" as const, id: kindParam },
            ...boundSlots.map((slot) => ({
              kind: "parameter" as const,
              id: featureSlotInputId(slot),
            })),
          ],
          outputs: [bodyId],
        },
      ],
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    bump("surface", n);
    setActiveScene("sheet");
    return { ok: true };
  };

  const handleTrimSurface = (submission: {
    readonly sheetId: BodyId;
    readonly toolId: BodyId;
    readonly keepInside: 0 | 1;
  }): FeatureFormOutcome => {
    const n = counters.surface + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_surface${suffix}`);
    const featureId = createFeatureId(`feat_surface_trim${suffix}`);
    const keepParam = createParameterId(`param_surface_keep${suffix}`);
    const committed = documentApi.applyTransaction({
      commands: [
        {
          type: "parameter.create" as const,
          id: keepParam,
          name: `surfaceKeep${suffix}`,
          value: dimensionless(submission.keepInside),
        },
        {
          type: "body.create" as const,
          id: bodyId,
          name: `trimmed ${String(n)}`,
          kind: "sheet" as const,
        },
        {
          type: "feature.create" as const,
          id: featureId,
          kind: "trim-surface",
          inputs: [
            { kind: "body" as const, id: submission.sheetId },
            { kind: "body" as const, id: submission.toolId },
            { kind: "parameter" as const, id: keepParam },
          ],
          outputs: [bodyId],
        },
      ],
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    bump("surface", n);
    setActiveScene("sheet");
    return { ok: true };
  };

  const handleThickenSurface = (submission: {
    readonly sheetId: BodyId;
    readonly thicknessMm: FeatureNumberValue;
    readonly side: 1 | -1;
  }): FeatureFormOutcome => {
    const thickness = resolveFeatureNumberValue(
      submission.thicknessMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The surface wall thickness" },
    );
    if (!thickness.ok) return thickness;
    const n = counters.surface + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_surface_solid${suffix}`);
    const featureId = createFeatureId(`feat_surface_thicken${suffix}`);
    const thicknessSlot: FeatureValueSlot = {
      resolution: thickness,
      literalId: createParameterId(`param_surface_t${suffix}`),
      literalName: `surfaceThickness${suffix}`,
      toLiteralValue: length,
    };
    const thicknessCommand = featureSlotCreateCommand(thicknessSlot);
    const sideParam = createParameterId(`param_surface_side${suffix}`);
    const committed = documentApi.applyTransaction({
      commands: [
        ...(thicknessCommand === null ? [] : [thicknessCommand]),
        {
          type: "parameter.create" as const,
          id: sideParam,
          name: `surfaceSide${suffix}`,
          value: dimensionless(submission.side),
        },
        {
          type: "body.create" as const,
          id: bodyId,
          name: `thickened ${String(n)}`,
        },
        {
          type: "feature.create" as const,
          id: featureId,
          kind: "thicken-surface",
          inputs: [
            { kind: "body" as const, id: submission.sheetId },
            {
              kind: "parameter" as const,
              id: featureSlotInputId(thicknessSlot),
            },
            { kind: "parameter" as const, id: sideParam },
          ],
          outputs: [bodyId],
        },
      ],
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    bump("surface", n);
    setActiveScene("sheet");
    return { ok: true };
  };

  const handleKnitSurface = (submission: {
    readonly sheetIds: readonly BodyId[];
    readonly toleranceMm: FeatureNumberValue;
  }): FeatureFormOutcome => {
    const tolerance = resolveFeatureNumberValue(
      submission.toleranceMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The sewing tolerance" },
    );
    if (!tolerance.ok) return tolerance;
    const n = counters.surface + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_surface_knit${suffix}`);
    const featureId = createFeatureId(`feat_surface_knit${suffix}`);
    const toleranceSlot: FeatureValueSlot = {
      resolution: tolerance,
      literalId: createParameterId(`param_surface_tol${suffix}`),
      literalName: `surfaceTolerance${suffix}`,
      toLiteralValue: length,
    };
    const toleranceCommand = featureSlotCreateCommand(toleranceSlot);
    const committed = documentApi.applyTransaction({
      commands: [
        ...(toleranceCommand === null ? [] : [toleranceCommand]),
        {
          type: "body.create" as const,
          id: bodyId,
          name: `knit ${String(n)}`,
          kind: "sheet" as const,
        },
        {
          type: "feature.create" as const,
          id: featureId,
          kind: "knit-surface",
          inputs: [
            ...submission.sheetIds.map((sheetId) => ({
              kind: "body" as const,
              id: sheetId,
            })),
            {
              kind: "parameter" as const,
              id: featureSlotInputId(toleranceSlot),
            },
          ],
          outputs: [bodyId],
        },
      ],
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    bump("surface", n);
    setActiveScene("sheet");
    return { ok: true };
  };

  const handleOffsetSurface = (submission: {
    readonly sheetId: BodyId;
    readonly distanceMm: FeatureNumberValue;
  }): FeatureFormOutcome => {
    const distance = resolveFeatureNumberValue(
      submission.distanceMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The offset distance" },
    );
    if (!distance.ok) return distance;
    const n = counters.surface + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_surface_offset${suffix}`);
    const featureId = createFeatureId(`feat_surface_offset${suffix}`);
    const distanceSlot: FeatureValueSlot = {
      resolution: distance,
      literalId: createParameterId(`param_surface_dist${suffix}`),
      literalName: `surfaceDistance${suffix}`,
      toLiteralValue: length,
    };
    const distanceCommand = featureSlotCreateCommand(distanceSlot);
    const committed = documentApi.applyTransaction({
      commands: [
        ...(distanceCommand === null ? [] : [distanceCommand]),
        {
          type: "body.create" as const,
          id: bodyId,
          name: `offset ${String(n)}`,
          kind: "sheet" as const,
        },
        {
          type: "feature.create" as const,
          id: featureId,
          kind: "offset-surface",
          inputs: [
            { kind: "body" as const, id: submission.sheetId },
            {
              kind: "parameter" as const,
              id: featureSlotInputId(distanceSlot),
            },
          ],
          outputs: [bodyId],
        },
      ],
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    bump("surface", n);
    setActiveScene("sheet");
    return { ok: true };
  };

  return {
    handleCreateSheet,
    handleTrimSurface,
    handleThickenSurface,
    handleKnitSurface,
    handleOffsetSurface,
  };
}
