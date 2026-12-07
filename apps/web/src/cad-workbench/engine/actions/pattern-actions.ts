/**
 * The workbench engine's pattern family (Carve Batch 4): the Phase 43
 * rectangular pattern (leg triples + skip ordinals, the pattern editor's
 * submission seam), the path pattern (the picked path sketch through the
 * bridge's own path seam), and the mirror (the picked datum plane) —
 * each targeting the document's last extrude in ONE atomic transaction.
 * Extracted verbatim from `../../workbench-engine.tsx`; every free read
 * arrives through the shared {@link WorkbenchActionContext}.
 *
 * Composition law: NO effects — callbacks only.
 * `../../workbench-engine.tsx` invokes this hook after the modify family
 * and before the body family (the families' original first-member order;
 * see the hook-order pinning note there).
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
import type { WorkbenchActionContext } from "../action-context";
import type { FeatureFormOutcome, WorkbenchEngine } from "../engine-types";

import {
  patternTargetFeatureOf,
  validateMirrorSubmission,
  validatePatternPathSubmission,
  validatePatternSubmission,
} from "../../pattern";
import { sketchPathResolverOf } from "../../sweep";

/** The pattern family's surface (the engine members this slice owns). */
export interface WorkbenchPatternActions {
  /** The Phase 43 pattern create action (the pattern editor's seam). */
  readonly handlePattern: WorkbenchEngine["handlePattern"];
  /** The Phase 43 path-pattern create action (count/spacing/orientation). */
  readonly handlePatternPath: WorkbenchEngine["handlePatternPath"];
  /** The Phase 43 mirror create action (datum plane, optional merge). */
  readonly handleMirror: WorkbenchEngine["handleMirror"];
}

/**
 * The pattern family: the pattern, path-pattern, and mirror create
 * actions. Every free read comes from `context` — the family never
 * reaches back into the barrel.
 */
export function useWorkbenchPatternActions({
  documentApi,
  workbenchDocument,
  counters,
  bump,
  setActiveScene,
}: WorkbenchActionContext): WorkbenchPatternActions {
  // The Phase 43 pattern action (the pattern editor's submission seam):
  // validate the legs and skips (the action-time battery), then commit
  // each leg's direction/count/spacing parameters, each skip's ordinal
  // parameter, and the patternFeature feature targeting the document's
  // LAST EXTRUDE (the thread precedent) in ONE atomic transaction — the
  // bridge's own greedy layout: leg triples first, skip ordinals after.
  // A refusal commits nothing.
  const handlePattern = (specification: {
    readonly legs: readonly {
      readonly directionDeg: number;
      readonly count: number;
      readonly spacingMm: number;
    }[];
    readonly skips: readonly number[];
  }): FeatureFormOutcome => {
    const validation = validatePatternSubmission(specification);
    if (!validation.ok) return validation;
    const target = patternTargetFeatureOf(workbenchDocument);
    if (target === undefined) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "A pattern needs a target solid: extrude a profile first (the thread's precedent).",
      };
    }
    const n = counters.pattern + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_pattern${suffix}`);
    const featureId = createFeatureId(`feat_pattern${suffix}`);
    const parameterCommands: Parameters<
      typeof documentApi.applyTransaction
    >[0]["commands"][number][] = [
      {
        type: "parameter.create",
        id: createParameterId(`param_pattern${suffix}_direction1`),
        name: `pattern${suffix}Direction1`,
        value: angle(
          ((specification.legs[0]?.directionDeg ?? 0) * Math.PI) / 180,
        ),
      },
      {
        type: "parameter.create",
        id: createParameterId(`param_pattern${suffix}_count1`),
        name: `pattern${suffix}Count1`,
        value: dimensionless(specification.legs[0]?.count ?? 3),
      },
      {
        type: "parameter.create",
        id: createParameterId(`param_pattern${suffix}_spacing1`),
        name: `pattern${suffix}Spacing1`,
        value: length(specification.legs[0]?.spacingMm ?? 20),
      },
    ];
    const legParameterIds: ReturnType<typeof createParameterId>[] = [
      createParameterId(`param_pattern${suffix}_direction1`),
      createParameterId(`param_pattern${suffix}_count1`),
      createParameterId(`param_pattern${suffix}_spacing1`),
    ];
    for (let index = 1; index < specification.legs.length; index += 1) {
      const leg = specification.legs[index];
      if (leg === undefined) continue;
      const number = String(index + 1);
      parameterCommands.push(
        {
          type: "parameter.create",
          id: createParameterId(`param_pattern${suffix}_direction${number}`),
          name: `pattern${suffix}Direction${number}`,
          value: angle((leg.directionDeg * Math.PI) / 180),
        },
        {
          type: "parameter.create",
          id: createParameterId(`param_pattern${suffix}_count${number}`),
          name: `pattern${suffix}Count${number}`,
          value: dimensionless(leg.count),
        },
        {
          type: "parameter.create",
          id: createParameterId(`param_pattern${suffix}_spacing${number}`),
          name: `pattern${suffix}Spacing${number}`,
          value: length(leg.spacingMm),
        },
      );
      legParameterIds.push(
        createParameterId(`param_pattern${suffix}_direction${number}`),
        createParameterId(`param_pattern${suffix}_count${number}`),
        createParameterId(`param_pattern${suffix}_spacing${number}`),
      );
    }
    for (const [index, skip] of specification.skips.entries()) {
      const number = String(index + 1);
      parameterCommands.push({
        type: "parameter.create",
        id: createParameterId(`param_pattern${suffix}_skip${number}`),
        name: `pattern${suffix}Skip${number}`,
        value: dimensionless(skip),
      });
      legParameterIds.push(
        createParameterId(`param_pattern${suffix}_skip${number}`),
      );
    }
    const committed = documentApi.applyTransaction({
      commands: [
        ...parameterCommands,
        {
          type: "body.create",
          id: bodyId,
          name: `patterned ${String(n)}`,
        },
        {
          type: "feature.create",
          id: featureId,
          kind: "patternFeature",
          inputs: [
            { kind: "feature", id: target.id },
            ...legParameterIds.map((id) => ({
              kind: "parameter" as const,
              id,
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
    bump("pattern", n);
    setActiveScene("patternFeature");
    return { ok: true };
  };

  // The Phase 43 path-pattern action: validate the numbers, resolve the
  // picked path sketch through the same path seam the executor bridge
  // rides (a doomed path never commits), then commit the count/spacing/
  // orientation parameters and the patternPath feature in ONE atomic
  // transaction. A refusal commits nothing.
  const handlePatternPath = (specification: {
    readonly sketchId: string;
    readonly count: number;
    readonly spacingMm: number;
    readonly orientation: number;
  }): FeatureFormOutcome => {
    const validation = validatePatternPathSubmission(specification);
    if (!validation.ok) return validation;
    const target = patternTargetFeatureOf(workbenchDocument);
    if (target === undefined) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "A path pattern needs a target solid: extrude a profile first (the thread's precedent).",
      };
    }
    const path = sketchPathResolverOf(workbenchDocument)(
      createSketchDocumentId(specification.sketchId),
    );
    if (!path.ok) {
      return {
        ok: false,
        code: path.error.code,
        message: path.error.message,
      };
    }
    const n = counters.patternPath + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_patternpath${suffix}`);
    const featureId = createFeatureId(`feat_patternpath${suffix}`);
    const countId = createParameterId(`param_patternpath_count${suffix}`);
    const spacingId = createParameterId(`param_patternpath_spacing${suffix}`);
    const orientationId = createParameterId(
      `param_patternpath_orientation${suffix}`,
    );
    const committed = documentApi.applyTransaction({
      commands: [
        {
          type: "parameter.create",
          id: countId,
          name: `pathCount${suffix}`,
          value: dimensionless(specification.count),
        },
        {
          type: "parameter.create",
          id: spacingId,
          name: `pathSpacing${suffix}`,
          value: length(specification.spacingMm),
        },
        {
          type: "parameter.create",
          id: orientationId,
          name: `pathOrientation${suffix}`,
          value: dimensionless(specification.orientation),
        },
        {
          type: "body.create",
          id: bodyId,
          name: `path patterned ${String(n)}`,
        },
        {
          type: "feature.create",
          id: featureId,
          kind: "patternPath",
          inputs: [
            { kind: "feature", id: target.id },
            {
              kind: "sketch",
              id: createSketchDocumentId(specification.sketchId),
            },
            { kind: "parameter", id: countId },
            { kind: "parameter", id: spacingId },
            { kind: "parameter", id: orientationId },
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
    bump("patternPath", n);
    setActiveScene("patternPath");
    return { ok: true };
  };

  // The Phase 43 mirror action: validate the merge option, then commit
  // the merge parameter and the mirror feature (the picked datum plane,
  // targeting the document's LAST EXTRUDE) in ONE atomic transaction. A
  // refusal commits nothing.
  const handleMirror = (specification: {
    readonly datumPlaneId: string;
    readonly merge: number;
  }): FeatureFormOutcome => {
    const validation = validateMirrorSubmission({ merge: specification.merge });
    if (!validation.ok) return validation;
    const target = patternTargetFeatureOf(workbenchDocument);
    if (target === undefined) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "A mirror needs a target solid: extrude a profile first (the thread's precedent).",
      };
    }
    const n = counters.mirror + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_mirror${suffix}`);
    const featureId = createFeatureId(`feat_mirror${suffix}`);
    const mergeId = createParameterId(`param_mirror_merge${suffix}`);
    const committed = documentApi.applyTransaction({
      commands: [
        {
          type: "parameter.create",
          id: mergeId,
          name: `mirrorMerge${suffix}`,
          value: dimensionless(specification.merge),
        },
        { type: "body.create", id: bodyId, name: `mirrored ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "mirror",
          inputs: [
            { kind: "feature", id: target.id },
            { kind: "datum", id: createDatumId(specification.datumPlaneId) },
            { kind: "parameter", id: mergeId },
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
    bump("mirror", n);
    setActiveScene("mirror");
    return { ok: true };
  };

  return {
    handlePattern,
    handlePatternPath,
    handleMirror,
  };
}
