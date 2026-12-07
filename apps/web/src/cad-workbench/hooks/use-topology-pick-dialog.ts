/**
 * The topology pick surface, as ONE hook: the pick `useState` cluster, the
 * on-demand topology query effect, the resolved-picks memo, and the canvas
 * pick gesture — carved verbatim from the complete workbench composition
 * (the fillet/chamfer/shell and face-op dialogs' shared machinery).
 *
 * The composition calls this exactly where the query effect used to sit:
 * its internal effect keeps its old position in the composition's effect
 * sequence (after the sketch-hint effects, before the scene-fallback
 * effect), and nothing between the old `useState` cluster and this block
 * ever read the pick state.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { PointerEvent } from "react";
import type { RenderCamera } from "@slopcad/cad-core";
import type { WorkbenchEngine } from "../workbench-engine";
import type {
  FeatureDialogKind,
  FeatureModalKind,
} from "../feature-dialog-host";
import type { CadTopologyPickSelection } from "../feature-forms";
import type { CadTopologyPickTargetOption } from "../feature-forms";

import { sceneOperandOfBody } from "../extrude";
import { isFaceOpKind } from "../face-op-pick";
import {
  isTopologyCutKind,
  type TopologyPicks,
  type TopologyPickVerb,
  nearestTopologyAnchor,
  nextTopologyPicks,
  topologyPickOptionsOf,
  topologyTargetAnchorsOf,
} from "../topology-pick";

/** Everything the pick surface reads (all of it engine or session state). */
export interface TopologyPickDialogInput {
  /** The open feature dialog kind, or `null` (the pick verbs' gate). */
  readonly featureDialog: FeatureDialogKind | null;
  /** The applied render state, or `null` before the first settle. */
  readonly applied: WorkbenchEngine["applied"];
  /** Whether the settled frame rendered THIS document (the query's gate). */
  readonly settled: boolean;
  /** The engine's on-demand topology query. */
  readonly documentTopology: WorkbenchEngine["documentTopology"];
  /** The live document (the body pool the targets pair snapshots with). */
  readonly workbenchDocument: WorkbenchEngine["documentApi"]["document"];
  /** The session's user camera overlay (the pick anchors project through). */
  readonly userCamera: RenderCamera | null;
}

/** What {@link useTopologyPickDialog} returns. */
export interface TopologyPickDialogApi {
  /** The open pick verb, or `null` while no pick dialog is open. */
  readonly topologyPickDialog: TopologyPickVerb | null;
  /**
   * The open feature dialog when it is NOT a pick verb, or `null` — the
   * modal dialog's mount condition (exactly the old
   * `featureDialog !== null && topologyPickDialog === null`, derived once
   * from the same predicate so the two can never disagree).
   */
  readonly modalFeatureDialog: FeatureModalKind | null;
  /** The offered pick targets, `null` while the query is in flight. */
  readonly topologyPickTargets: readonly CadTopologyPickTargetOption[] | null;
  /** The failure text of a topology query that rejected, or `null`. */
  readonly topologyPickQueryError: string | null;
  /** The viewport picks of the open topology verb, or `null`. */
  readonly topologyPicks: TopologyPicks | null;
  /** The camera the anchors project through (session over settled scene). */
  readonly topologyPickCamera: RenderCamera | null;
  /** The picks resolved against the offered targets, or `null`. */
  readonly topologyPickSelection: CadTopologyPickSelection | null;
  /** The viewport pick gesture (the chain's `pickEdgeAt`). */
  readonly handleTopologyPickPointer: (
    event: PointerEvent<HTMLDivElement>,
  ) => void;
}

/**
 * The topology pick surface: while a fillet/chamfer/shell or a face-op
 * dialog is open, query the SETTLED scene's topology on demand (never
 * per render) and offer every computed body whose snapshot the kernel
 * can name for the verb's entity kind. The query is tied to the applied
 * scene: before the first settle the dialog stays loading, and every
 * settle (the boot, or the pass a document edit dispatches) re-reads
 * it, so the picks always come from the scene that settled last. A
 * closed dialog or a superseded query never writes.
 */
export function useTopologyPickDialog({
  applied,
  documentTopology,
  featureDialog,
  settled,
  userCamera,
  workbenchDocument,
}: TopologyPickDialogInput): TopologyPickDialogApi {
  // The pick dialogs' surface: the computed bodies whose VISIBLE solid the
  // kernel can name (persistent topology), each with its on-demand
  // snapshot — `null` while the query is in flight.
  const [topologyPickTargets, setTopologyPickTargets] = useState<
    readonly CadTopologyPickTargetOption[] | null
  >(null);
  // The failure text of a topology query that rejected (the worker died,
  // or the kernel threw) — a terminal state, so the dialog never hangs on
  // loading; `null` while no query has failed.
  const [topologyPickQueryError, setTopologyPickQueryError] = useState<
    string | null
  >(null);
  // The viewport picks of the open topology verb: ONE target body and the
  // snapshot ordinals clicked on it (the chain's anchor gesture) — reset
  // whenever the offered snapshots are re-read, so a pick always
  // addresses the snapshot it was clicked on.
  const [topologyPicks, setTopologyPicks] = useState<TopologyPicks | null>(
    null,
  );
  const topologyPickDialog: TopologyPickVerb | null =
    featureDialog !== null &&
    (isTopologyCutKind(featureDialog) || isFaceOpKind(featureDialog))
      ? featureDialog
      : null;
  const modalFeatureDialog: FeatureModalKind | null =
    featureDialog !== null &&
    !isTopologyCutKind(featureDialog) &&
    !isFaceOpKind(featureDialog)
      ? featureDialog
      : null;
  useEffect(() => {
    if (topologyPickDialog === null) return;
    setTopologyPickTargets(null);
    setTopologyPickQueryError(null);
    setTopologyPicks(null);
    // Only a scene settled on THIS document may be queried: while an edit's
    // pass is in flight the visible scene is still the previous document's,
    // and its snapshots would pair with the edited bodies. Picking stays
    // disabled (no targets) until the matching scene is visible.
    if (applied === null || !settled) return;
    const queriedRevision = applied.revision;
    let current = true;
    void documentTopology().then(
      (inventory) => {
        if (!current) return;
        if (inventory !== null && inventory.revision !== queriedRevision) {
          return;
        }
        setTopologyPickTargets(
          workbenchDocument.bodies.flatMap((body) => {
            const snapshot = inventory?.snapshots.get(body.id);
            return snapshot !== undefined &&
              sceneOperandOfBody(workbenchDocument, body.id) !== null &&
              topologyPickOptionsOf(snapshot, topologyPickDialog).length > 0
              ? [{ bodyId: body.id, name: body.name, snapshot }]
              : [];
          }),
        );
      },
      (error: unknown) => {
        if (!current) return;
        setTopologyPickQueryError(
          error instanceof Error ? error.message : String(error),
        );
      },
    );
    return () => {
      current = false;
    };
  }, [
    applied,
    documentTopology,
    settled,
    topologyPickDialog,
    workbenchDocument,
  ]);
  // The camera the anchors project through: the one the canvas renders
  // (the session's user camera over the settled scene's own).
  const topologyPickCamera =
    applied === null ? null : (userCamera ?? applied.state.projection.camera);
  // The picks resolved against the offered targets: the picked target
  // (its snapshot is the one the ordinals address) and its ordinals.
  const topologyPickSelection: CadTopologyPickSelection | null = useMemo(() => {
    if (topologyPicks === null || topologyPickTargets === null) return null;
    const target = topologyPickTargets.find(
      (option) => option.bodyId === topologyPicks.bodyId,
    );
    return target === undefined
      ? null
      : { target, ordinals: topologyPicks.ordinals };
  }, [topologyPicks, topologyPickTargets]);
  // The viewport pick gesture (the chain's `pickEdgeAt`): a pointer-down
  // ON THE CANVAS selects the nearest projected anchor within the shared
  // radius and folds it into the picks; a miss changes nothing, and a
  // press on the floating panel or the view tools never picks.
  const handleTopologyPickPointer = useCallback(
    (event: PointerEvent<HTMLDivElement>): void => {
      if (
        topologyPickDialog === null ||
        topologyPickTargets === null ||
        topologyPickCamera === null ||
        !(event.target instanceof HTMLCanvasElement)
      ) {
        return;
      }
      const frame = event.currentTarget.getBoundingClientRect();
      const hit = nearestTopologyAnchor(
        topologyTargetAnchorsOf(topologyPickTargets, topologyPickDialog, {
          camera: topologyPickCamera,
          width: frame.width,
          height: frame.height,
        }),
        event.clientX - frame.left,
        event.clientY - frame.top,
      );
      if (hit === null) return;
      setTopologyPicks((current) =>
        nextTopologyPicks(current, hit, topologyPickDialog),
      );
    },
    [topologyPickCamera, topologyPickDialog, topologyPickTargets],
  );
  return {
    handleTopologyPickPointer,
    modalFeatureDialog,
    topologyPickCamera,
    topologyPickDialog,
    topologyPickQueryError,
    topologyPickSelection,
    topologyPickTargets,
    topologyPicks,
  };
}
