/**
 * The workbench engine's threaded regeneration loop (Phase 20): the
 * page-level authoring state (the suppressed set, the rollback marker, the
 * run state), the diff → markStale → regenerate derivation effect, the
 * joined timeline derivation, and the suppression toggle. The scene
 * feature's worker refusal (`sceneFeatureFailure`) is a PARAMETER — the
 * capture lives with the session boot; this loop only consumes it for the
 * timeline's verdict join. `../workbench-engine.tsx` composes this hook at
 * the exact barrel position the original blocks occupied (see the
 * hook-order pinning note there) — the derivation effect must stay the
 * engine's SECOND effect, behind only the frame ledger's notification
 * subscription.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
  documentChangeInvalidations,
  featureTimeline,
  type CadDocument,
  type FeatureId,
  type FeatureRollbackPoint,
  type FeatureTimelineEntry,
  initialRegenerationStates,
  markStale,
  regenerate,
} from "@slopcad/cad-react";
import { parseParameterId } from "@slopcad/cad-core";
import type {
  DerivationPrevious,
  SceneFeatureFailure,
  WorkbenchRunState,
} from "./engine-types";

import { sketchIdsBoundToParameters } from "../extrude";
import { workbenchExecutor } from "../../workbench-fixture/workbench-extended-document";
import { clampedRollbackMarker, rollbackMarkerKey } from "../rollback-marker";
import { sceneVerdictAdjustedStates } from "./scene-verdict";

export interface WorkbenchRegenerationLoop {
  /** The suppressed feature ids (page-level authoring state). */
  readonly suppressed: ReadonlySet<FeatureId>;
  /** The raw suppression dispatch (the configuration bulk-restore path). */
  readonly setSuppressed: (next: ReadonlySet<FeatureId>) => void;
  /** The parked rollback marker, or `null` at start-of-timeline. */
  readonly rollback: FeatureRollbackPoint | null;
  /** The raw rollback dispatch (the timeline strip's park action). */
  readonly setRollback: (rollback: FeatureRollbackPoint | null) => void;
  /** Toggles one feature's suppression (the timeline chip's action). */
  readonly toggleSuppressed: (id: FeatureId) => void;
  /** The threaded loop's durable state (statuses/results/executed). */
  readonly runState: WorkbenchRunState | null;
  /** The last regenerate pass's refusal message, or `null` when it ran. */
  readonly regenerationIssue: string | null;
  /** The joined timeline entries, or `null` before the first run. */
  readonly timeline: readonly FeatureTimelineEntry[] | null;
}

/**
 * Runs the Phase 20 threaded regeneration loop over `workbenchDocument`:
 * on every document / suppression / rollback change it diffs the previous
 * document into changed graph nodes, marks exactly those stale, and runs
 * one `regenerate` pass with the executor stand-in. `sceneFeatureFailure`
 * joins into the timeline derivation only (the chip's verdict seam).
 */
export function useWorkbenchRegeneration(
  workbenchDocument: CadDocument,
  sceneFeatureFailure: SceneFeatureFailure | null,
): WorkbenchRegenerationLoop {
  // Page-level authoring state: the suppressed set and the rollback marker
  // are authoring data (not document data), so they live here and ride into
  // every regenerate pass — and both persist through the native envelope's
  // optional fields (the persistence bridge), so a reopened document
  // restores them.
  const [suppressed, setSuppressed] = useState<ReadonlySet<FeatureId>>(
    () => new Set(),
  );
  const [rollback, setRollback] = useState<FeatureRollbackPoint | null>(null);
  const [runState, setRunState] = useState<WorkbenchRunState | null>(null);
  const [regenerationIssue, setRegenerationIssue] = useState<string | null>(
    null,
  );
  const previousRef = useRef<DerivationPrevious | null>(null);

  const suppressedKey = useMemo(
    () =>
      [...suppressed]
        .map((id) => String(id))
        .sort()
        .join(","),
    [suppressed],
  );
  const rollbackKey = rollbackMarkerKey(rollback);

  useEffect(() => {
    const previous = previousRef.current;
    if (
      previous !== null &&
      previous.document === workbenchDocument &&
      previous.suppressedKey === suppressedKey &&
      previous.rollbackKey === rollbackKey
    ) {
      return;
    }
    const features = workbenchDocument.features;
    // The stale-marker clamp: a marker whose anchor the document no longer
    // declares (an undo removed the anchored feature, an older version was
    // opened) clears itself and this pass runs the FULL timeline instead of
    // hard-failing every future pass on the dead anchor. Start-of-timeline
    // markers ({afterFeatureId: null}) never go stale; valid markers keep
    // today's parking semantics exactly.
    const rollbackPoint = clampedRollbackMarker(features, rollback);
    if (rollbackPoint === null && rollback !== null) {
      setRollback(null);
    }
    const changedNodes =
      previous === null || previous.document === workbenchDocument
        ? []
        : documentChangeInvalidations(previous.document, workbenchDocument);
    // The parameter-bound-sketch edge: a feature consumes its sketch
    // record, not the sketch's bindings, so the graph cannot see a changed
    // parameter through it. Expand the changed-node set with every sketch
    // bound to a changed parameter — the existing sketch→feature edges
    // then invalidate exactly the consuming features, and the next
    // regenerate re-executes them against the new parameter values.
    const changedParameterIds = new Set(
      changedNodes.flatMap((node) => {
        const parsed = parseParameterId(node);
        return parsed.ok ? [parsed.value] : [];
      }),
    );
    const boundSketchIds = sketchIdsBoundToParameters(
      workbenchDocument,
      changedParameterIds,
    );
    const states =
      previous === null
        ? initialRegenerationStates(features)
        : markStale(features, previous.states, [
            ...changedNodes,
            ...boundSketchIds,
          ]);
    const applied = regenerate({
      features,
      states,
      suppressed: [...suppressed],
      execute: workbenchExecutor(workbenchDocument),
      rollbackPoint,
      results: previous?.results,
    });
    if (!applied.ok) {
      setRegenerationIssue(applied.error.message);
      return;
    }
    setRegenerationIssue(null);
    setRunState({
      states: applied.value.states,
      results: applied.value.results,
      executed: applied.value.executed,
    });
    previousRef.current = {
      document: workbenchDocument,
      suppressedKey,
      // The CLAMPED key: the pass above ran with this marker, so the diff
      // baseline must say so — the state update that clears the stale
      // marker then lands as a no-op instead of a second pass.
      rollbackKey: rollbackMarkerKey(rollbackPoint),
      states: applied.value.states,
      results: applied.value.results,
    };
  }, [workbenchDocument, suppressed, suppressedKey, rollback, rollbackKey]);

  const timeline: readonly FeatureTimelineEntry[] | null = useMemo(() => {
    if (runState === null) return null;
    // The worker's verdict outranks the document-data executor's "valid"
    // for the ONE feature whose build the kernel refused — a refusal the
    // error surface carries must not read "valid" on the chip.
    const states =
      sceneFeatureFailure === null
        ? runState.states
        : sceneVerdictAdjustedStates(
            runState.states,
            workbenchDocument,
            sceneFeatureFailure,
          );
    const joined = featureTimeline({
      features: workbenchDocument.features,
      states,
      rollback,
      suppressed: [...suppressed],
    });
    return joined.ok ? joined.value : null;
  }, [workbenchDocument, runState, rollback, suppressed, sceneFeatureFailure]);

  const toggleSuppressed = (id: FeatureId): void => {
    setSuppressed((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  return {
    suppressed,
    setSuppressed,
    rollback,
    setRollback,
    toggleSuppressed,
    runState,
    regenerationIssue,
    timeline,
  };
}
