/**
 * The workbench engine (Phase 28): the data plane BOTH composed workbench
 * pages run on — the Phase 15/20/26/27 orchestration extracted verbatim
 * from the Phase 15 page so the established workbench and the Phase 28
 * complete composition stay one derivation apart from zero, exactly the
 * module discipline `workbench-extended-document.ts` set for the document
 * side. The engine owns NO markup: it returns the store (via
 * {@link useWorkbenchStore}, called ABOVE the `CadProvider`), the public
 * hook surfaces, the threaded regeneration state, the applied render
 * state, the timeline derivation, the inspection readouts, and the
 * create/rollback/suppression actions — each page renders its own layout
 * from those.
 *
 * ## What lives where (verbatim, per concern)
 *
 * - The store composition ({@link useWorkbenchStore}): one store over the
 *   workbench session with the select/measure/rotate tools registered.
 * - The Phase 20 threaded regeneration loop: on every document /
 *   suppression / rollback change it diffs the previous document into
 *   changed graph nodes, marks exactly those stale, and runs one
 *   `regenerate` pass with the executor stand-in
 *   (`./engine/regeneration-loop.ts`).
 * - The session boot: the SELECT tool armed through the hook layer and the
 *   fixture worker session writing its settle surface into the ids the
 *   page names ({@link WorkbenchEngineSurface}) — the boot → sync →
 *   dispatch → projection → ResizeObserver effect run
 *   (`./engine/session-boot.ts`).
 * - The scene dispatch: whichever computation the active scene names
 *   follows the DOCUMENT — plate (hole diameter), extrude, revolve, hole.
 * - The create actions (the sketch → solid UX bridges and every later
 *   feature family): Carve Batch 4 moved them into
 *   `./engine/actions/` — one hook per family, every free read arriving
 *   through the shared action context (`./engine/action-context.ts`).
 *   This module is the composition barrel: it builds the context,
 *   invokes each family hook, and assembles the identical engine return.
 * - The readouts: selection key, face anchors, measure/distance/bounds/
 *   radius/mass-properties inspection states (`./engine/inspection.ts`),
 *   and the machine timeline JSON (kept here — it consumes only the
 *   regeneration loop).
 * - The Phase 61d sim committed-application counters: the surfaced sim
 *   worker client's notifications applied through the law-S6 ledger
 *   (`./sim-application-ledger`), stamped synchronously as the
 *   `data-sim-*` attribute family on the settle root.
 *
 * The host pushes the CURRENT projection into the store (the projection
 * access the active tool reads) — kept here, host-side state push, not
 * mirrored state.
 */

import { useCallback, useMemo } from "react";
import {
  useCadDocument,
  useCadHistory,
  useCadSelection,
  useCadStore,
  useCadTools,
} from "@slopcad/cad-react";
import type { WorkbenchActionContext } from "./engine/action-context";
import type {
  WorkbenchEngine,
  WorkbenchEngineSurface,
} from "./engine/engine-types";

import { useWorkbenchBodyActions } from "./engine/actions/body-actions";
import { useWorkbenchCurveSketchFeatures } from "./engine/actions/curve-sketch-features";
import { useWorkbenchDatumsCurvesActions } from "./engine/actions/datums-curves-actions";
import { useWorkbenchHelixThreadActions } from "./engine/actions/helix-thread-actions";
import { useWorkbenchHoleActions } from "./engine/actions/hole-actions";
import { useWorkbenchModifyActions } from "./engine/actions/modify-actions";
import { useWorkbenchPatternActions } from "./engine/actions/pattern-actions";
import { useWorkbenchSketchActions } from "./engine/actions/sketch-actions";
import { useWorkbenchSurfaceActions } from "./engine/actions/surface-actions";
import { useWorkbenchAuthoringCounters } from "./engine/authoring-counters-state";
import { useWorkbenchConfigurations } from "./engine/configuration";
import { useWorkbenchFrameLedger } from "./engine/frame-ledger";
import { useWorkbenchInspection } from "./engine/inspection";
import { useWorkbenchRegeneration } from "./engine/regeneration-loop";
import {
  useSceneFeatureFailure,
  useWorkbenchSessionBoot,
} from "./engine/session-boot";
import { holeDiameterMm } from "../workbench-fixture/workbench-document";

/**
 * The engine's type surface, the scene-verdict join, the store
 * composition, and the extracted state hooks (the frame ledger, the
 * authoring counters, the regeneration loop, the session boot, the
 * inspection readouts, the configuration switch — and, Carve Batch 4, the
 * action families under `./engine/actions/`) now live beside the engine
 * as leaves (`./engine/`) — re-exported here so every importer of the
 * engine module keeps its exact surface:
 */
export type {
  AppliedRenderState,
  DerivationPrevious,
  FeatureFormOutcome,
  SceneFeatureFailure,
  WorkbenchEngine,
  WorkbenchEngineSurface,
  WorkbenchMode,
  WorkbenchRunState,
  WorkbenchSceneKind,
} from "./engine/engine-types";
export { sceneVerdictAdjustedStates } from "./engine/scene-verdict";
export {
  useWorkbenchStore,
  WorkbenchStoreProvider,
} from "./engine/engine-store";

/**
 * Runs the workbench engine below a `CadProvider`: the store's public hook
 * surfaces, the threaded regeneration loop, the booted worker session
 * writing its settle surface into `surface`, the scene dispatch, the
 * create actions, and the inspection readouts.
 */
export function useWorkbenchEngine(
  surface: WorkbenchEngineSurface,
): WorkbenchEngine {
  const {
    rootId,
    statusId,
    volumeId,
    errorId,
    backend,
    viewportId,
    simClient,
  } = surface;
  const store = useCadStore("useWorkbenchEngine");
  const documentApi = useCadDocument();
  const selectionApi = useCadSelection();
  const toolsApi = useCadTools();
  const historyApi = useCadHistory();
  const { arm } = toolsApi;
  const { beginRegeneration } = selectionApi;

  // HOOK-ORDER PINNING — the extracted state hooks and the Carve Batch 4
  // action families are behavior, not layout: every hook below is invoked
  // so the engine's hook and EFFECT sequence is identical to the
  // pre-carve engine's pinned order:
  //   1. useWorkbenchFrameLedger      (the applied/renderedFrames states +
  //      the sim ledger — its notification subscription stays this
  //      engine's FIRST effect)
  //   2. useWorkbenchAuthoringCounters (the per-verb counter cluster)
  //   3. useSceneFeatureFailure       (the scene verdict capture — hoisted
  //      into ./engine/session-boot.ts; still before the loop that
  //      consumes the verdict)
  //   4. useWorkbenchRegeneration     (the suppressed/rollback/runState
  //      block — its derivation effect stays the SECOND effect)
  //      — then the adoption door's reseedAuthoringCounters
  //      useCallback, between the loop and the boot exactly as pre-carve
  //   5. useWorkbenchSessionBoot      (the boot effect and the sync →
  //      dispatch → projection → ResizeObserver run — effects 3–7)
  //   6. THE ACTION FAMILIES (./engine/actions/): useWorkbenchSketchActions,
  //      useWorkbenchHoleActions, useWorkbenchCurveSketchFeatures,
  //      useWorkbenchSurfaceActions, useWorkbenchHelixThreadActions,
  //      useWorkbenchModifyActions, useWorkbenchPatternActions,
  //      useWorkbenchBodyActions — callbacks and memos ONLY (the
  //      mode/sketchAnchor cells live in the sketch family; the holeBase/
  //      curvesJson/datumsJson memos in theirs), NO effects, so they
  //      cannot disturb the effect sequence. One forced move: the
  //      mode/sketchAnchor cells LED this function pre-carve, but the
  //      families' shared context (documentApi, the counters, applied,
  //      computedFaces, setActiveScene) only exists after the session
  //      boot — the sketch family lands at the earliest position where
  //      its whole context exists, directly after the boot. Those cells
  //      are plain state no effect reads between the old and new slots,
  //      so behavior is unchanged.
  //   7. useWorkbenchInspection       (the readout consts — no hooks, no
  //      effects)
  //      — then the timelineJson memo, kept IN this barrel: it consumes
  //      only the regeneration loop's rollback/timeline/runState, no
  //      action-family member (its original slot, between the readouts
  //      and the datums family)
  //   8. useWorkbenchDatumsCurvesActions (the datum/curve handlers + the
  //      curvesJson/datumsJson memos — its exact original slot, after
  //      the timeline JSON)
  //   9. useWorkbenchConfigurations   (the Phase 57 switch — its
  //      honest-marker effect stays this engine's LAST effect)
  // Do not reorder these calls, and do not insert effects ahead of them.
  const { applied, setApplied, renderedFrames, noteRenderedFrame, simApplied } =
    useWorkbenchFrameLedger(rootId, simClient);

  // The executor stand-in: the document's hole parameter is the source of
  // truth; the worker computation follows it (the same pipeline as the
  // /render and Phase 14 fixtures).
  const storedHole = holeDiameterMm(documentApi.document);

  const {
    counters,
    bump,
    reseed: reseedCounters,
  } = useWorkbenchAuthoringCounters();

  // The active scene feature's worker refusal (Phase 38 capability
  // honesty): the session reports every feature-backed dispatch's verdict,
  // and a refusal maps onto the owning feature's timeline status — the
  // chip reads Failed beside the error surface that carries the refusal,
  // never Valid. A successful dispatch clears it, so a re-drive that
  // builds recovers the chip. The capture lives with the session outcome
  // seam (`./engine/session-boot.ts`); this invocation sits at the
  // capture's exact original position, BEFORE the regeneration loop below,
  // which consumes the verdict as a parameter.
  const { sceneFeatureFailure, onSceneOutcome } = useSceneFeatureFailure();

  const workbenchDocument = documentApi.document;

  // The Phase 20 threaded regeneration loop: suppressed set, rollback
  // marker, run state, the derivation pass, and the joined timeline — the
  // extracted hook at this block's exact original position (the pinning
  // note above). The scene verdict (`sceneFeatureFailure`, declared above)
  // is the loop's parameter: the capture lives with the session outcome
  // seam, the loop only consumes it for the timeline's verdict join.
  const {
    suppressed,
    setSuppressed,
    rollback,
    setRollback,
    toggleSuppressed,
    runState,
    regenerationIssue,
    timeline,
  } = useWorkbenchRegeneration(workbenchDocument, sceneFeatureFailure);

  // The whole-document adoption door's reseed (the review fix for the
  // imported-id collision): a session swapped in over THIS engine instance
  // (`store.replaceSession` — the TSX import path, a document open) can
  // already carry ids the per-mount counters would re-mint — the TSX
  // exporter emits the document's literal ids as explicit props, so every
  // export round-trip adopts ids like `skd_extrude`/`feat_extrude` and the
  // next extrude would re-mint the same id, get refused by the atomic id
  // guard, and (before the outcome channel) die silently. The scan and the
  // counter advances live with the counters (`./engine/`); the scan reads
  // the store's LIVE getter — the React document snapshot is one commit
  // stale inside the very event that swapped the session.
  const reseedAuthoringCounters = useCallback((): void => {
    reseedCounters(store);
  }, [reseedCounters, store]);

  // The session boot (Carve Batch 3): the booted worker session
  // (`sessionRef`), the on-demand topology query, the scene state, the
  // section display state, the computed-face source, and the boot → sync
  // → dispatch → projection → ResizeObserver effect run — the extracted
  // hook at this block's exact original position (the pinning note above):
  // AFTER the regeneration loop, so the mount dispatch pass runs with the
  // session already booted and the engine's effect sequence is unchanged.
  // The create actions read its outputs through the action context below
  // (Carve Batch 4): what the pre-carve closures late-bound over TDZ —
  // `setActiveScene`, `computedFaces` — is now an explicit input.
  const {
    documentTopology,
    activeScene,
    setActiveScene,
    sectionClipped,
    sectionViewMode,
    toggleSectionClipped,
    toggleSectionViewMode,
    computedFaces,
    faceAnchors,
  } = useWorkbenchSessionBoot({
    rootId,
    statusId,
    volumeId,
    errorId,
    viewportId,
    backend,
    arm,
    beginRegeneration,
    setApplied,
    store,
    applied,
    workbenchDocument,
    storedHole,
    counters,
    suppressed,
    rollback,
    onSceneOutcome,
  });

  // The action context (Carve Batch 4): everything the action-handler
  // families' handlers closed over in the pre-carve barrel — the document
  // surface, the live document snapshot, the applied render state, the
  // computed-face source, the authoring counters with their `bump`, and
  // the scene switch (see `./engine/action-context.ts` for the shape's
  // provenance). Built once every render after its last member
  // (`setActiveScene`/`computedFaces`, from the boot above) exists, then
  // handed identically to every family: a family never reaches back into
  // this barrel.
  const actionContext: WorkbenchActionContext = {
    documentApi,
    workbenchDocument,
    applied,
    computedFaces,
    counters,
    bump,
    setActiveScene,
  };

  // The action families (Carve Batch 4), invoked in their original
  // first-member order. The sketch family is the cohesion unit — the
  // mode state, the sketch-on-face anchor, the wrapper that clears it,
  // and the four sketch → solid bridges land together (its module doc);
  // every other family follows its handlers' original order.
  const {
    mode,
    setMode: wrappedSetMode,
    handleExtrude,
    handleSketchOnFace,
    handleRevolve,
    handleSaveSketch,
    sketchBootWorkplane,
  } = useWorkbenchSketchActions(actionContext);

  const { holeBase, handleHole, handleStructuredHole } =
    useWorkbenchHoleActions(actionContext);

  const { handleSweep, handleLoft } =
    useWorkbenchCurveSketchFeatures(actionContext);

  const {
    handleCreateSheet,
    handleTrimSurface,
    handleThickenSurface,
    handleKnitSurface,
    handleOffsetSurface,
  } = useWorkbenchSurfaceActions(actionContext);

  const { handleHelix, handleThread } =
    useWorkbenchHelixThreadActions(actionContext);

  const { handleDraft, handleRib, handleScale, handleThicken, handleSplit } =
    useWorkbenchModifyActions(actionContext);

  const { handlePattern, handlePatternPath, handleMirror } =
    useWorkbenchPatternActions(actionContext);

  const {
    handleBoolean,
    handlePrimitive,
    handleTopologyCut,
    handleFaceOp,
    handleMoveBody,
    handleDuplicate,
    handleBodyRename,
    handleBodyAppearance,
    handleBodyVisibility,
    handleBodyIsolate,
  } = useWorkbenchBodyActions(actionContext);

  // The inspection readouts (Carve Batch 3): the measure completion, the
  // per-body measurements, and the bounds/distance/radius/section/
  // mass-properties readouts — the extracted hook at this block's exact
  // original position (pure per-render derivations; no hooks, no effects).
  const {
    measureText,
    boundsState,
    referenceDistance,
    radiusState,
    sectionState,
    massPropertiesState,
  } = useWorkbenchInspection({
    toolsApi,
    selectionApi,
    applied,
    backend,
    workbenchDocument,
  });

  // The machine timeline JSON — Carve Batch 4's stay-or-move call: STAYS
  // in the barrel. It consumes only the regeneration loop's rollback
  // marker, joined timeline, and run state — no action-family member — so
  // it composes with the loop that produces its inputs, at its exact
  // original slot (between the readouts and the datums family).
  const timelineJson = useMemo(
    () =>
      JSON.stringify({
        rollback:
          rollback === null
            ? null
            : { afterFeatureId: rollback.afterFeatureId },
        entries: timeline ?? [],
        executed: runState === null ? [] : runState.executed,
      }),
    [rollback, timeline, runState],
  );

  // The datums & curves family (Carve Batch 4): the datum/curve creation
  // actions and the curvesJson/datumsJson memos — at its exact original
  // slot (after the machine timeline JSON, before the configuration
  // switch).
  const { handleCreateDatum, handleCreateCurve, curvesJson, datumsJson } =
    useWorkbenchDatumsCurvesActions(actionContext);

  // The Phase 57 configuration switch (Carve Batch 3): the active
  // configuration session state, the anchor-refs, the honest-marker
  // effect, and the apply/create/delete/CSV actions — the extracted hook
  // at this block's exact original position (the pinning note above), so
  // the honest-marker effect stays this engine's LAST effect. The
  // configAnchorRef triad moves ATOMICALLY with the actions: every
  // baseline read/write and every live `store.getDocument()` re-anchor
  // lives in `./engine/configuration.ts`.
  const {
    activeConfigurationId,
    configurationNotice,
    applyConfiguration,
    createConfiguration,
    deleteConfiguration,
    exportParameterTableCsv,
    importParameterTableCsv,
    configurationsJson,
  } = useWorkbenchConfigurations({
    documentApi,
    store,
    workbenchDocument,
    setSuppressed,
  });

  return {
    mode,
    setMode: wrappedSetMode,
    store,
    documentApi,
    selectionApi,
    toolsApi,
    historyApi,
    applied,
    documentTopology,
    renderedFrames,
    noteRenderedFrame,
    simApplied,
    suppressed,
    rollback,
    setRollback,
    toggleSuppressed,
    // The raw state dispatch: its updater-function arm is wider than the
    // interface's bulk-restore signature needs, exactly like `setRollback`.
    setSuppressed,
    regenerationStates: runState === null ? null : runState.states,
    timeline,
    executed: runState === null ? [] : runState.executed,
    regenerationIssue,
    holeBase,
    storedHole,
    activeScene,
    setActiveScene,
    faceAnchors,
    measureText,
    boundsState,
    referenceDistance,
    radiusState,
    massPropertiesState,
    sectionClipped,
    sectionViewMode,
    toggleSectionClipped,
    toggleSectionViewMode,
    sectionState,
    timelineJson,
    configurationsJson,
    activeConfigurationId,
    configurationNotice,
    applyConfiguration,
    createConfiguration,
    deleteConfiguration,
    exportParameterTableCsv,
    importParameterTableCsv,
    handleExtrude,
    handleRevolve,
    handleHole,
    handleStructuredHole,
    handleSaveSketch,
    handleSweep,
    handleCreateSheet,
    handleTrimSurface,
    handleThickenSurface,
    handleKnitSurface,
    handleOffsetSurface,
    handleLoft,
    handleHelix,
    handleThread,
    handleDraft,
    handleRib,
    handleScale,
    handleThicken,
    handleSplit,
    handlePattern,
    handlePatternPath,
    handleMirror,
    handleBoolean,
    handlePrimitive,
    handleTopologyCut,
    handleFaceOp,
    handleMoveBody,
    handleDuplicate,
    handleBodyRename,
    handleBodyAppearance,
    handleBodyVisibility,
    handleBodyIsolate,
    handleSketchOnFace,
    sketchBootWorkplane,
    datumsJson,
    handleCreateDatum,
    handleCreateCurve,
    curvesJson,
    reseedAuthoringCounters,
  };
}
