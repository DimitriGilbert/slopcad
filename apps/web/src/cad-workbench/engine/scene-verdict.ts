/**
 * The scene-verdict join: the worker's structured refusal marked into the
 * regeneration states the timeline reads. `../workbench-engine.tsx`
 * re-exports it — this module is the pure leaf the engine calls.
 */

import {
  DIAGNOSTIC_CODES,
  type CadDocument,
  type RegenerationStateMap,
} from "@slopcad/cad-react";
import type { SceneFeatureFailure } from "./engine-types";

/**
 * Joins the worker's build verdict into the regeneration states the
 * timeline reads: the feature that owns the refused dispatch's output body
 * is marked `failed` with the registered kernel-operation-failed code and
 * the error surface's exact text as its diagnostic message — the same
 * presentation a refused executor pass gets, so the chip follows the
 * existing failure conventions. The pass's own states are untouched
 * (suppression and rollback still win in the joined view), and a body the
 * document no longer declares — an undo removed the feature — resolves to
 * no override at all.
 */
export function sceneVerdictAdjustedStates(
  states: RegenerationStateMap,
  document: CadDocument,
  failure: SceneFeatureFailure,
): RegenerationStateMap {
  const feature = document.features.find((entry) =>
    entry.outputs.some((output) => output === failure.bodyId),
  );
  if (feature === undefined) return states;
  const adjusted = new Map(states);
  adjusted.set(feature.id, {
    state: "failed",
    diagnostics: [
      {
        severity: "error",
        code: DIAGNOSTIC_CODES.kernelOperationFailed,
        message: failure.text,
        location: { primary: feature.id },
      },
    ],
  });
  return adjusted;
}
