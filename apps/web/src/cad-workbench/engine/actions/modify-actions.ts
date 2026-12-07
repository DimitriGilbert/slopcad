/**
 * The workbench engine's modify family (Carve Batch 4): the Phase 41
 * solid-modifying create actions — draft-extrude (the three-input
 * extrude), rib, scale, thicken, and split — each targeting the
 * document's last extrude (the thread precedent) in ONE atomic
 * transaction, with Phase 21 `$name` references riding the feature-slot
 * seam. Extracted verbatim from `../../workbench-engine.tsx`; every free
 * read arrives through the shared {@link WorkbenchActionContext}.
 *
 * Composition law: NO effects — callbacks only.
 * `../../workbench-engine.tsx` invokes this hook after the helix/thread
 * family and before the pattern family (the families' original
 * first-member order; see the hook-order pinning note there).
 */

import {
  angle,
  createBodyId,
  createDatumId,
  createFeatureId,
  createParameterId,
  createSketchDocumentId,
  dimensionless,
  length,
} from "@slopcad/cad-core";
import type { ScaleInputRef, ThickenInputRef } from "../../scale-thicken";
import type { WorkbenchActionContext } from "../action-context";
import type { FeatureFormOutcome, WorkbenchEngine } from "../engine-types";
import type {
  FeatureNumberValue,
  FeatureValueSlot,
} from "../../parameter-reference";

import { sketchProfileResolverOf } from "../../extrude";
import {
  featureSlotCreateCommand,
  featureSlotInputId,
  resolveFeatureNumberValue,
} from "../../parameter-reference";
import { ribTargetFeatureOf, validateRibSubmission } from "../../rib";
import {
  richnessTargetFeatureOf,
  validateScaleSubmission,
  validateSplitSubmission,
  validateThickenSubmission,
} from "../../scale-thicken";

/** The modify family's surface (the engine members this slice owns). */
export interface WorkbenchModifyActions {
  /** The Phase 41 draft-extrude create action (distance + taper extrude). */
  readonly handleDraft: WorkbenchEngine["handleDraft"];
  /** The Phase 41 rib create action (cross-section over the last extrude). */
  readonly handleRib: WorkbenchEngine["handleRib"];
  /** The Phase 41 scale create action (factor over the last extrude). */
  readonly handleScale: WorkbenchEngine["handleScale"];
  /** The Phase 41 thicken create action (wall thickness, hollowed output). */
  readonly handleThicken: WorkbenchEngine["handleThicken"];
  /** The Phase 41 split create action (datum plane side of the last extrude). */
  readonly handleSplit: WorkbenchEngine["handleSplit"];
}

/**
 * The modify family: the Phase 41 solid-modifying create actions. Every
 * free read comes from `context` — the family never reaches back into
 * the barrel.
 */
export function useWorkbenchModifyActions({
  documentApi,
  workbenchDocument,
  counters,
  bump,
  setActiveScene,
}: WorkbenchActionContext): WorkbenchModifyActions {
  // The Phase 41 draft-extrude action: resolve the picked sketch, commit
  // the distance and taper parameters plus the THREE-INPUT extrude feature
  // in ONE atomic transaction. The kernel's own taper battery (the shared
  // validator) judges the geometry at regeneration; the action-time check
  // covers only the authoring domain (finite numbers, non-zero distance,
  // the ±90° bound). Phase 21: each value is a literal number (today's
  // behavior) or a `$name` reference — the reference skips the parameter
  // creation and the literal-only bounds, and the feature input points at
  // the EXISTING parameter so the regeneration loop re-reads its value. A
  // `-$name` value (Phase 30) rides the negated auto-parameter: the slot's
  // create carries the `-name` expression and the input points at that
  // fresh parameter (the literal-only bounds are reference semantics — the
  // sign choice is the user's).
  const handleDraft = (specification: {
    readonly sketchId: string;
    readonly distanceMm: FeatureNumberValue;
    readonly taperDeg: FeatureNumberValue;
  }): FeatureFormOutcome => {
    const distance = resolveFeatureNumberValue(
      specification.distanceMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The extrusion distance" },
    );
    if (!distance.ok) return distance;
    const taper = resolveFeatureNumberValue(
      specification.taperDeg,
      workbenchDocument.parameters,
      { dimension: "angle", label: "The draft taper" },
    );
    if (!taper.ok) return taper;
    if (
      distance.kind === "number" &&
      (!Number.isFinite(distance.value) || distance.value === 0)
    ) {
      return {
        ok: false,
        code: "kernel/parameter-invalid",
        message:
          "The extrusion distance must be a finite, non-zero number of millimetres.",
      };
    }
    if (
      taper.kind === "number" &&
      (!Number.isFinite(taper.value) || Math.abs(taper.value) >= 90)
    ) {
      return {
        ok: false,
        code: "kernel/parameter-invalid",
        message:
          "The draft taper must be a finite angle strictly inside ±90 degrees.",
      };
    }
    const profile = sketchProfileResolverOf(workbenchDocument)(
      createSketchDocumentId(specification.sketchId),
    );
    if (!profile.ok) {
      return {
        ok: false,
        code: profile.error.code,
        message: profile.error.message,
      };
    }
    const n = counters.extrude + 1;
    const suffix = String(n);
    const bodyId = createBodyId(`body_extrude${suffix}`);
    const featureId = createFeatureId(`feat_extrude${suffix}`);
    const slots: readonly FeatureValueSlot[] = [
      {
        resolution: distance,
        literalId: createParameterId(`param_extrude_depth${suffix}`),
        literalName: `extrudeDepth${suffix}`,
        toLiteralValue: length,
      },
      {
        resolution: taper,
        literalId: createParameterId(`param_extrude_taper${suffix}`),
        literalName: `extrudeTaper${suffix}`,
        toLiteralValue: (deg) => angle((deg * Math.PI) / 180),
      },
    ];
    const committed = documentApi.applyTransaction({
      commands: [
        ...slots
          .map(featureSlotCreateCommand)
          .filter((command) => command !== null),
        { type: "body.create", id: bodyId, name: `drafted ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "extrude",
          inputs: [
            {
              kind: "sketch",
              id: createSketchDocumentId(specification.sketchId),
            },
            ...slots.map((slot) => ({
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
    bump("extrude", n);
    setActiveScene("extrude");
    return { ok: true };
  };

  // The Phase 41 rib action: validate the thickness (the action-time
  // battery), resolve the picked cross-section sketch through the same
  // profile seam the executor bridge uses, then commit the rib parameter
  // and the rib feature targeting the document's LAST EXTRUDE (the thread
  // precedent) in ONE atomic transaction. A refusal commits nothing.
  // Phase 21: a `$name` thickness references the existing parameter (no
  // creation, no literal-only battery) — the draft action's seam.
  const handleRib = (specification: {
    readonly sketchId: string;
    readonly thicknessMm: FeatureNumberValue;
  }): FeatureFormOutcome => {
    const thickness = resolveFeatureNumberValue(
      specification.thicknessMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The rib thickness" },
    );
    if (!thickness.ok) return thickness;
    if (thickness.kind === "number") {
      const validation = validateRibSubmission({
        thicknessMm: thickness.value,
      });
      if (!validation.ok) return validation;
    }
    const target = ribTargetFeatureOf(workbenchDocument);
    if (target === undefined) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "A rib needs a target solid: extrude a profile first (the rib grows the last extrusion, the thread's precedent).",
      };
    }
    const profile = sketchProfileResolverOf(workbenchDocument)(
      createSketchDocumentId(specification.sketchId),
    );
    if (!profile.ok) {
      return {
        ok: false,
        code: profile.error.code,
        message: profile.error.message,
      };
    }
    const n = counters.rib + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_rib${suffix}`);
    const featureId = createFeatureId(`feat_rib${suffix}`);
    const thicknessSlot: FeatureValueSlot = {
      resolution: thickness,
      literalId: createParameterId(`param_rib_thickness${suffix}`),
      literalName: `ribThickness${suffix}`,
      toLiteralValue: length,
    };
    const thicknessCommand = featureSlotCreateCommand(thicknessSlot);
    const committed = documentApi.applyTransaction({
      commands: [
        ...(thicknessCommand === null ? [] : [thicknessCommand]),
        { type: "body.create", id: bodyId, name: `ribbed ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "rib",
          inputs: [
            { kind: "feature", id: target.id },
            {
              kind: "sketch",
              id: createSketchDocumentId(specification.sketchId),
            },
            {
              kind: "parameter",
              id: featureSlotInputId(thicknessSlot),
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
    bump("rib", n);
    setActiveScene("rib");
    return { ok: true };
  };

  // The Phase 41 scale action: validate the factor, then commit the scale
  // parameter and the scale feature targeting the document's LAST EXTRUDE
  // in ONE atomic transaction. A refusal commits nothing. Phase 21: a
  // `$name` factor references the existing parameter (no creation, no
  // literal-only battery) — the draft action's seam.
  const handleScale = (specification: ScaleInputRef): FeatureFormOutcome => {
    const factor = resolveFeatureNumberValue(
      specification.factor,
      workbenchDocument.parameters,
      { dimension: "dimensionless", label: "The scale factor" },
    );
    if (!factor.ok) return factor;
    if (factor.kind === "number") {
      const validation = validateScaleSubmission({ factor: factor.value });
      if (!validation.ok) return validation;
    }
    const target = richnessTargetFeatureOf(workbenchDocument);
    if (target === undefined) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "A scale needs a target solid: extrude a profile first (the thread's precedent).",
      };
    }
    const n = counters.scale + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_scale${suffix}`);
    const featureId = createFeatureId(`feat_scale${suffix}`);
    const factorSlot: FeatureValueSlot = {
      resolution: factor,
      literalId: createParameterId(`param_scale_factor${suffix}`),
      literalName: `scaleFactor${suffix}`,
      toLiteralValue: dimensionless,
    };
    const factorCommand = featureSlotCreateCommand(factorSlot);
    const committed = documentApi.applyTransaction({
      commands: [
        ...(factorCommand === null ? [] : [factorCommand]),
        { type: "body.create", id: bodyId, name: `scaled ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "scale",
          inputs: [
            { kind: "feature", id: target.id },
            {
              kind: "parameter",
              id: featureSlotInputId(factorSlot),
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
    bump("scale", n);
    setActiveScene("scale");
    return { ok: true };
  };

  // The Phase 41 thicken action: validate the wall thickness, then commit
  // the thicken parameter and the thicken feature targeting the document's
  // LAST EXTRUDE in ONE atomic transaction. A refusal commits nothing.
  // Phase 21: a `$name` thickness references the existing parameter (no
  // creation, no literal-only battery) — the draft action's seam.
  const handleThicken = (
    specification: ThickenInputRef,
  ): FeatureFormOutcome => {
    const thickness = resolveFeatureNumberValue(
      specification.thicknessMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The wall thickness" },
    );
    if (!thickness.ok) return thickness;
    if (thickness.kind === "number") {
      const validation = validateThickenSubmission({
        thicknessMm: thickness.value,
      });
      if (!validation.ok) return validation;
    }
    const target = richnessTargetFeatureOf(workbenchDocument);
    if (target === undefined) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "A thicken needs a target solid: extrude a profile first (the thread's precedent).",
      };
    }
    const n = counters.thicken + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_thicken${suffix}`);
    const featureId = createFeatureId(`feat_thicken${suffix}`);
    const thicknessSlot: FeatureValueSlot = {
      resolution: thickness,
      literalId: createParameterId(`param_thicken_thickness${suffix}`),
      literalName: `wallThickness${suffix}`,
      toLiteralValue: length,
    };
    const thicknessCommand = featureSlotCreateCommand(thicknessSlot);
    const committed = documentApi.applyTransaction({
      commands: [
        ...(thicknessCommand === null ? [] : [thicknessCommand]),
        { type: "body.create", id: bodyId, name: `hollowed ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "thicken",
          inputs: [
            { kind: "feature", id: target.id },
            {
              kind: "parameter",
              id: featureSlotInputId(thicknessSlot),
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
    bump("thicken", n);
    setActiveScene("thicken");
    return { ok: true };
  };

  // The Phase 41 split action: commit the side parameter and the split
  // feature (the picked datum plane, targeting the document's LAST
  // EXTRUDE) in ONE atomic transaction. A refusal commits nothing.
  const handleSplit = (specification: {
    readonly datumPlaneId: string;
    readonly side: 1 | -1;
  }): FeatureFormOutcome => {
    const validation = validateSplitSubmission({ side: specification.side });
    if (!validation.ok) return validation;
    const target = richnessTargetFeatureOf(workbenchDocument);
    if (target === undefined) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "A split needs a target solid: extrude a profile first (the thread's precedent).",
      };
    }
    const n = counters.split + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_split${suffix}`);
    const featureId = createFeatureId(`feat_split${suffix}`);
    const committed = documentApi.applyTransaction({
      commands: [
        {
          type: "parameter.create",
          id: createParameterId(`param_split_side${suffix}`),
          name: `splitSide${suffix}`,
          value: dimensionless(specification.side),
        },
        { type: "body.create", id: bodyId, name: `split ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "split",
          inputs: [
            { kind: "feature", id: target.id },
            { kind: "datum", id: createDatumId(specification.datumPlaneId) },
            {
              kind: "parameter",
              id: createParameterId(`param_split_side${suffix}`),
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
    bump("split", n);
    setActiveScene("split");
    return { ok: true };
  };

  return {
    handleDraft,
    handleRib,
    handleScale,
    handleThicken,
    handleSplit,
  };
}
