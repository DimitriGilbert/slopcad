/**
 * The workbench engine's curve-sketch feature family (Carve Batch 4): the
 * Phase 38 sweep and loft create actions — the standalone-sketch-pool
 * features whose profile/path/section picks resolve through the same
 * resolver seams the executor bridge uses, validated BEFORE anything
 * commits. Extracted verbatim from `../../workbench-engine.tsx`; every
 * free read arrives through the shared {@link WorkbenchActionContext}.
 *
 * Composition law: NO effects — callbacks only.
 * `../../workbench-engine.tsx` invokes this hook after the hole family and
 * before the surface family (the families' original first-member order;
 * see the hook-order pinning note there).
 */

import {
  createBodyId,
  createFeatureId,
  createParameterId,
  createSketchDocumentId,
  length,
} from "@slopcad/cad-core";
import type { KernelResolvedProfile } from "@slopcad/cad-kernel";
import type { LoftSectionChoice } from "../../loft";
import type { WorkbenchActionContext } from "../action-context";
import type { FeatureFormOutcome, WorkbenchEngine } from "../engine-types";

import { sketchProfileResolverOf } from "../../extrude";
import { validateLoftSubmission } from "../../loft";
import { sketchPathResolverOf, validateSweepSubmission } from "../../sweep";

/**
 * The curve-sketch feature family's surface (the engine members this
 * slice owns).
 */
export interface WorkbenchCurveSketchFeatures {
  /** The Phase 38 sweep create action (profile + path, action-time battery). */
  readonly handleSweep: WorkbenchEngine["handleSweep"];
  /** The Phase 38 loft create action (ordered sections, shared frame). */
  readonly handleLoft: WorkbenchEngine["handleLoft"];
}

/**
 * The curve-sketch feature family: the sweep and loft create actions.
 * Every free read comes from `context` — the family never reaches back
 * into the barrel.
 */
export function useWorkbenchCurveSketchFeatures({
  documentApi,
  workbenchDocument,
  counters,
  bump,
  setActiveScene,
}: WorkbenchActionContext): WorkbenchCurveSketchFeatures {
  // The Phase 38 sweep action: resolve the picked profile and path sketches
  // through the same resolver seams the executor bridge uses, run the
  // kernel's sweep battery BEFORE anything commits (the revolve action's
  // validation-seam precedent), then commit the feature in ONE atomic
  // transaction and switch the scene. A refusal commits nothing and hands
  // the structured outcome back to the form.
  const handleSweep = (
    profileSketchId: string,
    pathSketchId: string,
  ): FeatureFormOutcome => {
    if (profileSketchId === pathSketchId) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "The sweep profile and the sweep path must be different sketches; one sketch cannot be both the loop and its spine.",
      };
    }
    const profile = sketchProfileResolverOf(workbenchDocument)(
      createSketchDocumentId(profileSketchId),
    );
    if (!profile.ok) {
      return {
        ok: false,
        code: profile.error.code,
        message: profile.error.message,
      };
    }
    const path = sketchPathResolverOf(workbenchDocument)(
      createSketchDocumentId(pathSketchId),
    );
    if (!path.ok) {
      return {
        ok: false,
        code: path.error.code,
        message: path.error.message,
      };
    }
    const validation = validateSweepSubmission({
      loop: profile.value.loop,
      path: path.value.path,
    });
    if (!validation.ok) return validation;
    const n = counters.sweep + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_sweep${suffix}`);
    const featureId = createFeatureId(`feat_sweep${suffix}`);
    const committed = documentApi.applyTransaction({
      commands: [
        { type: "body.create", id: bodyId, name: `swept ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "sweep",
          inputs: [
            { kind: "sketch", id: createSketchDocumentId(profileSketchId) },
            { kind: "sketch", id: createSketchDocumentId(pathSketchId) },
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
    bump("sweep", n);
    setActiveScene("sweep");
    return { ok: true };
  };

  // The Phase 38 loft action: resolve the picked ordered sections (shared
  // frame, strictly increasing stations — the action-time twin of the
  // bridge's rules), then commit the station parameters and the loft
  // feature in ONE atomic transaction. A refusal commits nothing.
  const handleLoft = (
    sections: readonly LoftSectionChoice[],
  ): FeatureFormOutcome => {
    const resolveProfile = sketchProfileResolverOf(workbenchDocument);
    const resolvedSections: {
      readonly choice: LoftSectionChoice;
      readonly placement: KernelResolvedProfile["placement"];
    }[] = [];
    for (const choice of sections) {
      const resolution = resolveProfile(
        createSketchDocumentId(choice.sketchId),
      );
      if (!resolution.ok) {
        return {
          ok: false,
          code: resolution.error.code,
          message: resolution.error.message,
        };
      }
      resolvedSections.push({ choice, placement: resolution.value.placement });
    }
    const validation = validateLoftSubmission({ sections: resolvedSections });
    if (!validation.ok) return validation;
    const n = counters.loft + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_loft${suffix}`);
    const featureId = createFeatureId(`feat_loft${suffix}`);
    const stationCommands = sections.map((choice, index) => ({
      type: "parameter.create" as const,
      id: createParameterId(`param_loft_z${suffix}_${String(index)}`),
      name: `loftZ${suffix}_${String(index)}`,
      value: length(choice.stationMm),
    }));
    const committed = documentApi.applyTransaction({
      commands: [
        ...stationCommands,
        { type: "body.create", id: bodyId, name: `lofted ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "loft",
          inputs: sections.flatMap((choice, index) => [
            {
              kind: "sketch" as const,
              id: createSketchDocumentId(choice.sketchId),
            },
            {
              kind: "parameter" as const,
              id: createParameterId(`param_loft_z${suffix}_${String(index)}`),
            },
          ]),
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
    bump("loft", n);
    setActiveScene("loft");
    return { ok: true };
  };

  return {
    handleSweep,
    handleLoft,
  };
}
