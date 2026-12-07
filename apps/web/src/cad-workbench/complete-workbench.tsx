/**
 * `CompleteCadWorkbench` (Phase 28): the COMPLETE workbench composition —
 * all eight surfaces the plan names, composed around one `CadProvider`
 * store and the shared workbench engine: the toolbar, the command menu,
 * the viewport, the model tree, the property panel, the parameter panel,
 * the history timeline, and the status bar, plus the import/export
 * dialogs and the measurement home.
 *
 * ## Component independence (the composition contract)
 *
 * The composition owns LAYOUT and DEFAULTS, never exclusivity: every
 * surface is a named SLOT in {@link CadWorkbenchSlots}, and a slot that is
 * a render function replaces that surface's default piece entirely —
 * receiving {@link CadWorkbenchSlotContext} (the public engine surfaces
 * and the IO adapter) so a replacement rebuilds the piece from the SAME
 * public state the default reads. Nothing reaches into internals: the
 * defaults are the `@slopcad/ui` CAD components (provider-driven where
 * they mirror the store), the extracted feature-timeline strip, and the
 * dialog primitives; every interaction rides the public hooks and the
 * command vocabulary exactly as the Phase 15 page's do.
 *
 * ## The carved cockpit leaves
 *
 * The composition wires; its heavyweight pieces live beside it as pure
 * leaves and element factories: the command catalog
 * (`./command-catalog` — the KernelSelector plug seam), the feature
 * dialog host and its submission dispatch (`./feature-dialog-host`), the
 * HUD corners (`./hud-corners`), the sketch-hint card
 * (`./zones/sketch-hint-card`), and the two state hooks
 * (`./hooks/use-view-session`, `./hooks/use-topology-pick-dialog`).
 * Element factories are called during THIS render (the
 * `zones/rail-slot-defaults` pattern), so hook order and per-render
 * identity at every call site are exactly what the inline bindings had.
 *
 * ## The import preview (honest imported geometry)
 *
 * While an imported mesh preview is active the viewport renders the
 * IMPORTED projection under a truth-telling chip ("geometry only, not in
 * the document") with a one-click way back; the settle stamp it writes is
 * the import surface's own (`data-cad-imported-volume`), never the
 * document's — an imported mesh never masquerades as the parametric
 * model, and its frames count separately (`data-imported-frames`).
 *
 * ## Machine-readable surface (`#workbench-complete-root`)
 *
 * The engine-derived attributes (`data-selection`, `data-selection-key`,
 * `data-tool-*`, `data-history`, `data-command-log`,
 * `data-feature-timeline`, `data-rendered-frames`, `data-scene-*`,
 * `data-hole-diameter`, `data-sketch-mode`, `data-curves`), the dialog state
 * (`data-command-menu-open`, `data-export-dialog-open`,
 * `data-import-dialog-open`, `data-export-held`, `data-export-error`),
 * and the import surface (`data-import-source`, `data-import-triangles`,
 * `data-import-volume`, `data-import-detail`, `data-import-error`,
 * `data-cad-imported-volume`, `data-imported-frames`,
 * `data-viewport-showing`) — all declared on the ROOT DIV below, which
 * owns them; they never move with the carved leaves.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import {
  serializeSelectionReference,
  selectionReferenceKey,
  MEASURE_TOOL_ID,
  SELECT_TOOL_ID,
} from "@slopcad/cad-react";
import {
  createConfigurationId,
  formatBoundsExtents,
  withBodyAppearances,
} from "@slopcad/cad-core";
import { lightRigById } from "@slopcad/cad-r3f";
import { Command } from "lucide-react";
import {
  CadCommandMenu,
  type CadCommandDescriptor,
} from "@slopcad/ui/components/cad/cad-command-menu";
import {
  CadExportDialog,
  CadImportDialog,
  type CadImportOutcome,
} from "@slopcad/ui/components/cad/cad-io-dialog";
import { CadToolbar } from "@slopcad/ui/components/cad/cad-toolbar";
import { CadViewport } from "@slopcad/ui/components/cad/cad-viewport";
import { ToolButton } from "@slopcad/ui/components/cockpit/tool-button";
import { ToolOptionsBar } from "@slopcad/ui/components/cockpit/tool-options-bar";
import type { RenderCamera } from "@slopcad/cad-core";
import { clippingPlanesOf } from "@slopcad/cad-r3f";
import type { AgentToolsSurface } from "@slopcad/ui/agent/tools";
import {
  createAgentChatSessionSlot,
  useAgentChatSession,
} from "@slopcad/ui/agent/chat/session-slot";
import type { HoleFormValues } from "./feature-forms";
import type { FeatureFormOutcome } from "./engine/engine-types";

import { useWorkbenchWebMcpTools } from "../webmcp/workbench-tools";
import { executeWebMcpTool } from "../webmcp/registry";
import { completionJson } from "../render-fixture/fixture-session";
import { useAgentChatView } from "../agent/chat/view-state";
import { useWorkbenchRailState } from "./rail-state";
import {
  configurationPanelSlotDefault,
  modelTreeSlotDefault,
  parameterPanelSlotDefault,
  propertyPanelSlotDefault,
} from "./zones/rail-slot-defaults";
import { describeArmedTool } from "./tool-options";
import { WorkbenchInspectorRail } from "./zones/workbench-inspector-rail";
import { WorkbenchModelRail } from "./zones/workbench-model-rail";
import { WorkbenchStatusBand } from "./zones/workbench-status-band";
import { WorkbenchTimelineBand } from "./zones/workbench-timeline-band";
import { WorkbenchViewport } from "./zones/workbench-viewport";
import {
  WorkbenchToolStrip,
  type WorkbenchStripAvailability,
  type WorkbenchStripIo,
} from "./zones/workbench-tool-strip";
import { duplicateSourceOptions } from "./duplicate";
import {
  captureViewportPng,
  downloadBlob,
  isometricSeriesCameras,
  SERIES_DOWNLOAD_SPACING_MS,
  turntableCameras,
  waitForRenderedFrame,
} from "./snapshot-export";
import { CadViewportViewTools } from "./viewport-view-tools";
import { WorkbenchMeasurementSection } from "./measurement-section";
import { honestSceneFallback } from "./scene-fallback";
import { SketchMode } from "./SketchMode";
import { useWorkbenchEngine } from "./workbench-engine";
import { CompleteWorkbenchStatusBar } from "./complete-status-bar";
import {
  VIEWPORT_CLASS,
  type CadWorkbenchIo,
  type CadWorkbenchSlotContext,
  type CompleteCadWorkbenchProps,
} from "./complete-workbench-types";
import {
  SKETCH_HINT_STORAGE_KEY,
  sketchHintStoredDismissal,
} from "./sketch-hint";
import {
  canAuthorSketchFeaturesOf,
  datumAxisOptionsOf,
  datumPlaneOptionsOf,
  featureProducedBodiesOf,
  hasExtrudeBaseOf,
  parameterNameOptionsOf,
  railDatumsOf,
  sheetOptionsOf,
  sketchOptionsOf,
} from "./document-pools";
import { useViewSession } from "./hooks/use-view-session";
import { useTopologyPickDialog } from "./hooks/use-topology-pick-dialog";
import { buildWorkbenchCommands } from "./command-catalog";
import {
  hudProjected as buildHudProjected,
  hudTopLeft as buildHudTopLeft,
  hudTopRight as buildHudTopRight,
} from "./hud-corners";
import { sketchHintCard } from "./zones/sketch-hint-card";
import {
  BodyRenameDialogHost,
  FeatureDialogHost,
  runFeatureDialogSubmission,
  type FeatureDialogKind,
} from "./feature-dialog-host";

/**
 * The composition's leaf types, default status strip, and hint storage
 * now live beside it as pure leaves — re-exported here so the importing
 * pages keep their exact surface:
 */
export type {
  CadImportPreview,
  CadWorkbenchIo,
  CadWorkbenchSlot,
  CadWorkbenchSlotContext,
  CadWorkbenchSlots,
  CompleteCadWorkbenchProps,
} from "./complete-workbench-types";
export { CompleteWorkbenchStatusBar } from "./complete-status-bar";

/**
 * The complete CAD workbench: all eight plan surfaces composed over the
 * shared engine, every piece replaceable by slot, every interaction routed
 * through the public CAD APIs.
 */
export function CompleteCadWorkbench({
  backend,
  io,
  onBackendChange,
  rootId = "workbench-complete-root",
  slots = {},
}: CompleteCadWorkbenchProps): ReactElement {
  const engine = useWorkbenchEngine({
    backend,
    rootId,
    statusId: "workbench-complete-status",
    volumeId: "workbench-complete-volume",
    errorId: "workbench-complete-error",
    // The fluid viewport: its canvas size follows the window, so the anchor
    // projection must read the LIVE frame (see the engine's viewportId).
    viewportId: "workbench-complete-viewport",
  });
  const {
    applied,
    historyApi,
    holeBase,
    mode,
    noteRenderedFrame,
    regenerationIssue,
    regenerationStates,
    rollback,
    selectionApi,
    setMode,
    setRollback,
    storedHole,
    timeline,
    timelineJson,
    toolsApi,
    toggleSuppressed,
    handleExtrude,
    handleHole,
    handleRevolve,
    handleSaveSketch,
    handleBodyAppearance,
    handleBodyRename,
    handleBodyVisibility,
    handleBodyIsolate,
    handleSketchOnFace,
    sketchBootWorkplane,
    datumsJson,
    curvesJson,
  } = engine;

  // Dialog + palette state: composition-owned UI state (replaced entirely
  // by the matching slot, which receives the io adapter and may own its own).
  const [commandMenuOpen, setCommandMenuOpen] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  // The configuration panel's CSV read failure (the engine never sees the
  // file — the read dies in the panel's file input, before any CSV text
  // exists). It rides the SAME notice region as the engine's configuration
  // refusals and clears on the panel's next user action, mirroring the
  // engine notice's own lifecycle.
  const [csvImportReadError, setCsvImportReadError] = useState<string | null>(
    null,
  );
  // The Phase 38 feature dialog: the sweep/loft create forms. One dialog,
  // kind-switched; the last submission's structured refusal rides here (the
  // parameter panel's apply-failure precedent) and clears on the next open.
  const [featureDialog, setFeatureDialog] = useState<FeatureDialogKind | null>(
    null,
  );
  // The Phase 44 body rename dialog: which body's rename form is open.
  const [renameBodyId, setRenameBodyId] = useState<string | null>(null);
  const [featureOutcome, setFeatureOutcome] =
    useState<FeatureFormOutcome | null>(null);
  // The hole dialog's LIVE values (the preview ghost's input): written by
  // the form's own change hook, cleared when the dialog closes.
  const [holeDialogValues, setHoleDialogValues] =
    useState<HoleFormValues | null>(null);
  const [importedFrames, setImportedFrames] = useState(0);
  // The settle lamp's honest state: the document whose pixels the last
  // settled frame actually rendered. A commit flips the lamp to "waiting"
  // the instant the document identity changes (the pixels now lag the
  // document) and back to "settled" when the regenerated scene's first
  // settled frame stamps. An import preview never settles the document.
  const [settledDocument, setSettledDocument] = useState<unknown>(null);
  // The two rails' own state (LEFT and RIGHT): collapsed-to-icon-width
  // per rail plus the disclosure of every rail section, persisted per
  // browser. This replaces the width-conditional drawer the docks used
  // to be — see ./rail-state for why width may pick a DEFAULT and never
  // the existence of a control.
  const rails = useWorkbenchRailState();
  // The dialog trigger buttons: the dialogs open from state (these buttons,
  // the palette's File commands), so the primitive cannot track the opener
  // itself — these refs are the documented focus-restoration points.
  const importTriggerRef = useRef<HTMLButtonElement | null>(null);
  const exportTriggerRef = useRef<HTMLButtonElement | null>(null);
  // The first-run sketch hint: visible until dismissed or until the user
  // actually enters sketch mode (either is the discovery win). Dismissal
  // persists per browser; the initial render shows the hint on server and
  // client alike (hydration-safe) and the stored dismissal applies in an
  // effect, so the markup never depends on storage at hydration time.
  const [sketchHintDismissed, setSketchHintDismissed] = useState(false);
  // The last import outcome the auto-close has seen (identity-tracked: the
  // builder-built io surface re-mints the outcome object every render).
  const seenOutcomeRef = useRef<CadImportOutcome | null>(null);
  // The Phase 45 viewport view session (./hooks/use-view-session): the
  // user-camera overlay, display mode, and angle convention — session
  // state only, never serialized
  // (ADR: docs/architecture/adr-user-camera-overlay.md). Every writer is
  // a user action: the strip's commands and the gesture commits that
  // arrive through the viewport's onUserCamera.
  const {
    session: viewSession,
    handleUserCamera: handleViewUserCamera,
    handleDisplayMode: handleViewDisplayMode,
    handleConvention: handleViewConvention,
    handleLightRig: handleViewLightRig,
    handleRenderQuality: handleViewRenderQuality,
  } = useViewSession();
  const ioSurface: CadWorkbenchIo = useMemo(
    () =>
      io === undefined
        ? {
            exportFormats: [],
            exportEntries: [],
            exportPendingFormatId: null,
            exportError: "",
            onExport: () => {},
            importFormats: [],
            onImportFiles: () => {},
            importHeld: [],
            importPending: false,
            importError: "",
            importOutcome: null,
            preview: null,
            onClearPreview: () => {},
          }
        : typeof io === "function"
          ? io(engine)
          : io,
    [io, engine],
  );

  const context: CadWorkbenchSlotContext = useMemo(
    () => ({ engine, io: ioSurface }),
    [engine, ioSurface],
  );

  const showingPreview = ioSurface.preview !== null;
  // The Phase 59 appearance resolution: the document's body records ride
  // their display data onto the applied projection at the host seam —
  // pure data, identity fast path when no record exists (the boot state's
  // bytes and memoization stay untouched).
  const appearedProjection = useMemo(
    () =>
      applied === null
        ? null
        : withBodyAppearances(
            applied.state.projection,
            engine.documentApi.document.bodies,
          ),
    [applied, engine],
  );
  const documentVolumeText =
    applied === null ? null : applied.state.measurement.volume.toFixed(3);
  // The Phase 59 snapshot exports: the PNG snapshot captures the settled
  // canvas directly; the series drive each camera through the session
  // overlay (a user command's writes, restored afterwards), capture one
  // frame-verified shot per step, and restore the previous overlay.
  const viewportCanvas = useCallback(
    (): HTMLCanvasElement | null =>
      document.querySelector<HTMLCanvasElement>(
        "#workbench-complete-viewport canvas",
      ),
    [],
  );
  const exportSnapshotPng = useCallback(async (): Promise<void> => {
    const canvas = viewportCanvas();
    if (canvas === null) return;
    const blob = await captureViewportPng(canvas);
    if (blob !== null) downloadBlob(blob, "slopcad-snapshot.png");
  }, [viewportCanvas]);
  const exportCameraSeries = useCallback(
    async (cameras: readonly RenderCamera[], prefix: string): Promise<void> => {
      const framesAtStart = engine.renderedFrames;
      const previous = viewSession.userCamera;
      const shots: { readonly blob: Blob; readonly name: string }[] = [];
      for (const [index, camera] of cameras.entries()) {
        handleViewUserCamera(camera);
        await waitForRenderedFrame(rootId, framesAtStart + index + 1);
        const canvas = viewportCanvas();
        if (canvas === null) continue;
        const blob = await captureViewportPng(canvas);
        if (blob !== null) {
          shots.push({ blob, name: `${prefix}-${String(index)}.png` });
        }
      }
      handleViewUserCamera(previous);
      for (const shot of shots) {
        downloadBlob(shot.blob, shot.name);
        // Paced, not batched: a browser starts programmatic anchor
        // downloads asynchronously, and a synchronous loop of clicks can
        // collapse them onto the first download's entry (name and bytes).
        // A short gap lets each file start under its own name.
        await new Promise((resolve) => {
          setTimeout(resolve, SERIES_DOWNLOAD_SPACING_MS);
        });
      }
    },
    [
      engine,
      handleViewUserCamera,
      rootId,
      viewportCanvas,
      viewSession.userCamera,
    ],
  );
  const exportTurntableSeries = useCallback(
    async (base: RenderCamera): Promise<void> => {
      await exportCameraSeries(
        turntableCameras(base, 8, 45),
        "slopcad-turntable",
      );
    },
    [exportCameraSeries],
  );
  const exportIsometricSeries = useCallback(async (): Promise<void> => {
    const bounds =
      applied === null || showingPreview
        ? null
        : applied.state.measurement.bounds;
    if (bounds === null) return;
    await exportCameraSeries(
      isometricSeriesCameras(bounds, viewSession.convention),
      "slopcad-iso",
    );
  }, [applied, exportCameraSeries, showingPreview, viewSession.convention]);
  // Settled = the last settled frame rendered THIS document (and no
  // import preview is on the stage — a preview's pixels are never the
  // document's).
  const settled =
    !showingPreview &&
    settledDocument !== null &&
    settledDocument === engine.documentApi.document;

  // A successful import closes the dialog: the result IS the preview, now
  // visible in the viewport under its truth-telling chip. A failed import
  // keeps the dialog open with its structured error.
  useEffect(() => {
    const outcome = ioSurface.importOutcome;
    if (outcome !== null && seenOutcomeRef.current !== outcome) {
      setImportDialogOpen(false);
    }
    seenOutcomeRef.current = outcome;
  }, [ioSurface.importOutcome]);

  const clearSelection = useCallback(() => {
    selectionApi.clear();
  }, [selectionApi]);

  const dismissSketchHint = useCallback(() => {
    setSketchHintDismissed(true);
    try {
      window.localStorage.setItem(SKETCH_HINT_STORAGE_KEY, "1");
    } catch {
      // A stripped context cannot persist; dismissal still holds for the
      // session (the state above), which is the honest best effort.
    }
  }, []);

  // The stored dismissal (and the mode switch's own) apply after
  // hydration: the first-run hint never depends on storage at render time.
  useEffect(() => {
    if (sketchHintStoredDismissal()) {
      setSketchHintDismissed(true);
    }
  }, []);

  useEffect(() => {
    if (mode === "sketch") {
      dismissSketchHint();
    }
  }, [dismissSketchHint, mode]);

  // The honest scene fallback: an authoring action that REMOVES document
  // data (a feature deletion through the property panel, an undo) can
  // invalidate the active scene's request — the scene readers then return
  // null, and leaving the old pixels up would be fabrication. When the
  // active scene no longer resolves, the dispatch falls back to the
  // deepest scene the document still resolves (the create actions'
  // precedence: hole over loft over sweep over revolve over extrude, then
  // the plate). The effect only ever FALLS BACK — a newly created deeper
  // scene wins through its action's own setActiveScene, never through
  // this effect.
  const activeScene = engine.activeScene;
  const workbenchDocument = engine.documentApi.document;

  // The authoring pools: each a pure reader of the document (see
  // `./document-pools` for each pool's contract).
  const sketchOptions = sketchOptionsOf(workbenchDocument);
  const canAuthorSketchFeatures = canAuthorSketchFeaturesOf(workbenchDocument);
  const hasExtrudeBase = hasExtrudeBaseOf(workbenchDocument);
  const datumAxisOptions = datumAxisOptionsOf(workbenchDocument);
  const datumPlaneOptions = datumPlaneOptionsOf(workbenchDocument);
  const railDatums = railDatumsOf(workbenchDocument);
  const sheetOptions = sheetOptionsOf(workbenchDocument);
  const parameterNameOptions = parameterNameOptionsOf(workbenchDocument);
  const featureProducedBodies = featureProducedBodiesOf(workbenchDocument);
  // The duplicate dialog's source pool (Phase 60): the SAME computable-body
  // predicate, read through the duplicate module's own reader — a copy of
  // a copy is legal input, the verb's iterative use.
  const duplicateBodies = duplicateSourceOptions(workbenchDocument);
  // The topology pick surface (./hooks/use-topology-pick-dialog): the
  // pick state, the on-demand topology query, and the canvas pick
  // gesture — called at the query effect's exact pre-carve position, so
  // the composition's effect sequence is unchanged. `modalFeatureDialog`
  // is the open dialog when it is NOT a pick verb — the feature dialog
  // host's mount condition.
  const {
    handleTopologyPickPointer,
    modalFeatureDialog,
    topologyPickCamera,
    topologyPickDialog,
    topologyPickQueryError,
    topologyPickSelection,
    topologyPickTargets,
    topologyPicks,
  } = useTopologyPickDialog({
    applied,
    documentTopology: engine.documentTopology,
    featureDialog,
    settled,
    userCamera: viewSession.userCamera,
    workbenchDocument,
  });
  // The body the rename dialog is renaming (its current name seeds the form).
  const renameBody =
    renameBodyId === null
      ? null
      : (workbenchDocument.bodies.find((body) => body.id === renameBodyId) ??
        null);

  /**
   * Runs one feature-form submission, surfacing the refusal and closing
   * on success — the ONE shared body of the pre-carve `submit*` wrappers
   * (all 25 were identical down to these three lines; their per-verb
   * handler calls now live in `runFeatureDialogSubmission`). The body
   * rename submission stays explicit below: its success closes the RENAME
   * dialog and clears the outcome region.
   */
  const submitFeatureForm = (run: () => FeatureFormOutcome): void => {
    const outcome = run();
    setFeatureOutcome(outcome);
    if (outcome.ok) setFeatureDialog(null);
  };

  /**
   * Opens one feature dialog with its outcome region reset. The hole dialog
   * additionally resets the preview ghost's live values (a fresh form mount
   * re-seeds them through its change hook).
   */
  const openFeatureDialog = useCallback((kind: FeatureDialogKind): void => {
    setFeatureOutcome(null);
    if (kind === "hole") {
      setHoleDialogValues(null);
    }
    setFeatureDialog(kind);
  }, []);
  // The sketch-on-face refusal (a curved face, an unsettled scene): the
  // last attempt's message, surfaced as the viewport's honest status chip.
  const [sketchOnFaceNote, setSketchOnFaceNote] = useState<string | null>(null);

  /** Runs the sketch-on-face pick for the currently selected face. */
  const sketchOnSelectedFace = useCallback(() => {
    const faceRef = selectionApi.selected.find(
      (reference) => reference.kind === "face",
    );
    if (faceRef === undefined || faceRef.kind !== "face") return;
    const outcome = handleSketchOnFace(faceRef);
    setSketchOnFaceNote(outcome.ok ? null : outcome.message);
  }, [handleSketchOnFace, selectionApi.selected]);

  // The selection holds exactly one synthetic face reference when a face
  // pick is live — the sketch-on-face verb's enablement.
  const hasFaceSelection =
    selectionApi.selected.length === 1 &&
    selectionApi.selected[0]?.kind === "face";

  useEffect(() => {
    // The shared, sweep/loft-aware fallback decision (./scene-fallback):
    // `null` while the active scene still resolves.
    const fallback = honestSceneFallback(workbenchDocument, activeScene);
    if (fallback === null) return;
    engine.setActiveScene(fallback);
  }, [activeScene, engine, workbenchDocument]);

  // The agent chat view state (PLAN-AGENT-CHAT Phase 4.4, D16): the right
  // sidebar's chat ↔ panels switch, persisted per browser — ONE source
  // shared by the Phase 4.5 sidebar mount and the palette commands below.
  const { setView: setAgentChatView, view: agentChatView } = useAgentChatView();
  // The live agent session slot: the chat panel reports its surface once
  // the Phase 4.5 mount renders it; until then the session-scoped agent
  // commands stay honestly disabled instead of dispatching into nothing.
  const agentChatSessionSlot = useMemo(() => createAgentChatSessionSlot(), []);
  const agentChatSession = useAgentChatSession(agentChatSessionSlot);

  // The command list is derived once per relevant state identity; every
  // run() routes through a public surface (the hooks and page actions).
  // The catalog itself is the pure builder (./command-catalog — the
  // KernelSelector plug seam); the dep list below is the memo's EXACT
  // pre-carve list, so the same inputs yield the same catalog.
  const commands = useMemo<readonly CadCommandDescriptor[]>(
    () =>
      buildWorkbenchCommands({
        agentChatSession,
        agentChatView,
        applied,
        backend,
        canAuthorSketchFeatures,
        clearSelection,
        datumPlaneCount: datumPlaneOptions.length,
        duplicateBodyCount: duplicateBodies.length,
        exportIsometricSeries,
        exportSnapshotPng,
        exportTurntableSeries,
        featureProducedBodyCount: featureProducedBodies.length,
        handleHole,
        hasExtrudeBase,
        hasFaceSelection,
        hasIo: io !== undefined,
        historyApi,
        holeBase,
        onBackendChange,
        openFeatureDialog,
        previewCamera: ioSurface.preview?.projection.camera ?? null,
        rollback,
        selectionCount: selectionApi.selected.length,
        setAgentChatView,
        setExportDialogOpen,
        setImportDialogOpen,
        setMode,
        setRollback,
        sheetCount: sheetOptions.length,
        showingPreview,
        sketchOnSelectedFace,
        toolsApi,
        userCamera: viewSession.userCamera,
      }),
    [
      agentChatSession,
      agentChatView,
      applied,
      backend,
      canAuthorSketchFeatures,
      clearSelection,
      duplicateBodies.length,
      exportIsometricSeries,
      exportSnapshotPng,
      exportTurntableSeries,
      featureProducedBodies.length,
      handleHole,
      hasExtrudeBase,
      datumPlaneOptions.length,
      sheetOptions.length,
      hasFaceSelection,
      historyApi,
      holeBase,
      io,
      ioSurface.preview?.projection.camera,
      onBackendChange,
      openFeatureDialog,
      rollback,
      selectionApi.selected.length,
      setAgentChatView,
      setMode,
      setRollback,
      showingPreview,
      sketchOnSelectedFace,
      toolsApi,
      viewSession.userCamera,
    ],
  );

  // The WebMCP binding (Phase 7 + the Phase 2.1 capture tool + the site's
  // authoring skill): the twelve workbench tools registered for the page's
  // lifetime — always in the
  // internal registry, mirrored to `document.modelContext` when the browser
  // exposes the agent surface. The capture tool drives the page's own
  // camera-overlay writer, frame ledger, and live canvas — the same
  // machinery the snapshot-export commands run.
  const webMcpEntries = useWorkbenchWebMcpTools({
    capture: {
      canvas: viewportCanvas,
      convention: () => viewSession.convention,
      renderedFrames: () => engine.renderedFrames,
      rootId,
      setUserCamera: handleViewUserCamera,
      userCamera: () => viewSession.userCamera,
    },
    commands,
    engine,
  });
  // The agent chat's tools surface (Phase 4.5, M2): the page's own bound
  // tool set plus the registry executor — the same binding the WebMCP
  // mirror serves, never a second tool set.
  const agentToolsSurface = useMemo<AgentToolsSurface>(
    () => ({ execute: executeWebMcpTool, tools: webMcpEntries }),
    [webMcpEntries],
  );

  // -- Default pieces (each exactly what its slot replaces) -----------------

  // Left-drag-orbit yields only to an armed tool whose gesture vocabulary
  // owns model drags (rotate). The armed-at-rest click tools — select and
  // measure — coexist with orbiting: the drag threshold separates a camera
  // gesture from a pick.
  const cameraOrbitDragAvailable =
    toolsApi.phase !== "active" ||
    toolsApi.activeToolId === null ||
    toolsApi.activeToolId === SELECT_TOOL_ID ||
    toolsApi.activeToolId === MEASURE_TOOL_ID;

  const defaultToolbar = <CadToolbar className="border-0 bg-transparent p-0" />;

  /*
   * The getting-started card's ONE visibility truth.
   *
   * It used to be `!dismissed` alone, which meant the first-run card
   * floated over the bottom of the stage for the whole session — over a
   * finished body, over a selection, over the view strip — teaching a
   * first step the operator had already taken. A hint that outstays its
   * question is chrome, not help.
   *
   * It now retires the moment the document carries a feature: the card has
   * been answered. Dismissal (and entering sketch mode) still retire it
   * the same way, still persist per browser, and every trigger keeps its
   * testid — `data-sketch-hint` simply publishes this same truth, so the
   * attribute and the pixels can never disagree.
   */
  const sketchHintOpen =
    !showingPreview && !sketchHintDismissed && (timeline?.length ?? 0) === 0;

  const defaultHistoryTimeline = (
    <WorkbenchTimelineBand
      entries={timeline}
      issue={regenerationIssue}
      onRollback={setRollback}
      onToggleSuppressed={toggleSuppressed}
      rollback={rollback}
    />
  );

  const defaultCommandMenu = (
    <>
      {/* The palette's trigger is a strip control like any other: the mark
          carries it at every width, the accessible name is unchanged, and
          the binding is published as `aria-keyshortcuts` instead of as a
          key cap the row then had to hide below `xl`. */}
      <ToolButton
        aria-keyshortcuts="Control+K"
        aria-label="Open the command menu (Ctrl+K)"
        data-testid="complete-command-menu-trigger"
        onClick={() => {
          setCommandMenuOpen(true);
        }}
        size="icon"
        title="Open the command menu (Ctrl+K)"
      >
        <Command aria-hidden="true" />
      </ToolButton>
      <CadCommandMenu
        commands={commands}
        onOpenChange={setCommandMenuOpen}
        open={commandMenuOpen}
      />
    </>
  );

  // The document's first section record (Phase 46): the persisted plane the
  // clip and view toggles act on — absent when the document carries none.
  const engineSectionRecord = workbenchDocument.sections[0];

  // CENTER's HUD, by named corner (see `CadViewportHud`). Each corner is
  // host CONTENT; the zone owns where it sits and the pointer discipline.
  // The corner elements are the ./hud-corners factories, called during
  // THIS render (the rail-slot-defaults pattern).

  // The camera-projected overlays: pure functions of the document and the
  // projection, never serialized, covering the whole frame.
  const hudProjected = buildHudProjected({
    applied,
    datumPlanes: datumPlaneOptions,
    document: workbenchDocument,
    featureDialog,
    featureOutcome,
    holeDialogValues,
    onCancelPick: () => {
      setFeatureDialog(null);
      setFeatureOutcome(null);
    },
    onFaceOp: (submission) => {
      submitFeatureForm(() => engine.handleFaceOp(submission));
    },
    onTopologyCut: (submission) => {
      submitFeatureForm(() => engine.handleTopologyCut(submission));
    },
    showingPreview,
    topologyPickCamera,
    topologyPickDialog,
    topologyPickQueryError,
    topologyPickSelection,
    topologyPickTargets,
    topologyPicks,
  });

  // TOP LEFT: what the stage is showing. The import preview is the one
  // state where the stage is not the document.
  const hudTopLeft = buildHudTopLeft({
    onClearPreview: ioSurface.onClearPreview,
    previewSource: ioSurface.preview?.source ?? null,
    showingPreview,
  });

  // TOP RIGHT: what the last action has to say about itself.
  const hudTopRight = buildHudTopRight(sketchOnFaceNote);

  // The HUD's self-positioning LAYER: the Phase 45 navigation/display
  // strip — view cube, standard views, projection toggle, display modes,
  // fit, zoom window, look-at, reset. Every command writes the session
  // overlay, never the document. It pins its own panel bottom-right and
  // owns a full-frame drag surface for the zoom window, so it takes the
  // HUD's layer slot rather than a corner box (see `CadViewportHud`).
  const hudViewTools = (
    <CadViewportViewTools
      bounds={
        showingPreview || applied === null
          ? null
          : applied.state.measurement.bounds
      }
      currentCamera={
        viewSession.userCamera ??
        (showingPreview
          ? (ioSurface.preview?.projection.camera ?? null)
          : applied === null
            ? null
            : applied.state.projection.camera)
      }
      onConvention={handleViewConvention}
      onDisplayMode={handleViewDisplayMode}
      onLightRig={handleViewLightRig}
      onRenderQuality={handleViewRenderQuality}
      onUserCamera={handleViewUserCamera}
      projection={
        showingPreview
          ? (ioSurface.preview?.projection ?? null)
          : applied === null
            ? null
            : appearedProjection
      }
      selection={selectionApi.selected}
      session={viewSession}
    />
  );

  // BOTTOM CENTER: the one transient teaching card
  // (./zones/sketch-hint-card).
  const hudBottomCenter = !sketchHintOpen
    ? null
    : sketchHintCard({
        onAddBox: () => {
          openFeatureDialog("box");
        },
        onDismiss: dismissSketchHint,
        onEnterSketch: () => {
          setMode("sketch");
        },
      });

  const defaultViewport = (
    <WorkbenchViewport
      dro={{
        armedToolId: toolsApi.phase === "active" ? toolsApi.activeToolId : null,
        selectionCount: selectionApi.selected.length,
        showingPreview,
      }}
      onFramePointerDown={handleTopologyPickPointer}
      topologyPickingVerb={topologyPickDialog ?? undefined}
    >
      <CadViewport
        cameraControls
        cameraOrbitDragEnabled={cameraOrbitDragAvailable}
        clippingPlanes={
          engine.sectionClipped && !engine.sectionViewMode
            ? clippingPlanesOf([
                {
                  origin: engineSectionRecord?.origin ?? [0, 0, 0],
                  normal: engineSectionRecord?.normal ?? [0, 0, 1],
                  keepSide: engineSectionRecord?.keepSide ?? 1,
                },
              ])
            : undefined
        }
        className={VIEWPORT_CLASS}
        displayMode={viewSession.displayMode}
        hud={{
          bottomCenter: hudBottomCenter,
          layer: hudViewTools,
          projected: hudProjected,
          topLeft: hudTopLeft,
          topRight: hudTopRight,
        }}
        lightRig={lightRigById(viewSession.lightRig)}
        renderQuality={viewSession.renderQuality}
        onUserCamera={handleViewUserCamera}
        projection={
          showingPreview
            ? (ioSurface.preview?.projection ?? null)
            : applied === null
              ? null
              : appearedProjection
        }
        userCamera={viewSession.userCamera}
        onCameraSettled={() => {
          // The camera-commit frame: a committed overlay state (a series
          // step, a standard view, a restored spec) reached its first
          // rendered frame. Count it on the rendered-frames ledger —
          // COUNT ONLY: the settle-volume surface stays
          // document-settle-anchored (a camera application is not a
          // document action). Gesture commits are the only source (a drag
          // never re-renders per pointer move), so the ledger advances
          // exactly once per rendered camera state.
          noteRenderedFrame(null);
        }}
        onSettled={() => {
          if (showingPreview) {
            // The imported frame stamps the IMPORT surface, never the
            // document's — an imported mesh is not the parametric model.
            document
              .getElementById(rootId)
              ?.setAttribute(
                "data-cad-imported-volume",
                ioSurface.preview?.volumeText ?? "",
              );
            setImportedFrames((frames) => frames + 1);
            return;
          }
          // Settle protocol: pixels may be compared only once this stamp
          // agrees with the settled volume, written synchronously. The
          // settle lamp reads the same agreement: this frame rendered THIS
          // document.
          noteRenderedFrame(documentVolumeText);
          setSettledDocument(engine.documentApi.document);
        }}
        onSelectionRendered={(key) => {
          document
            .getElementById(rootId)
            ?.setAttribute("data-cad-selection-frame", key);
        }}
      />
    </WorkbenchViewport>
  );

  // The rails' default content (see ./zones/rail-slot-defaults): the slot
  // contract is unchanged — a host function slot still replaces any of
  // these wholesale — but the ELEMENTS are zone content and now live with
  // the zones.
  const defaultModelTree = modelTreeSlotDefault({
    document: workbenchDocument,
    onBodyAppearance: handleBodyAppearance,
    onBodyIsolate: handleBodyIsolate,
    onBodyVisibility: handleBodyVisibility,
    onRenameBody: setRenameBodyId,
    regenerationStates,
  });
  const defaultPropertyPanel = propertyPanelSlotDefault(regenerationStates);
  const defaultParameterPanel = parameterPanelSlotDefault();
  const defaultConfigurationPanel = configurationPanelSlotDefault({
    activeConfigurationId: engine.activeConfigurationId,
    document: workbenchDocument,
    notice: csvImportReadError ?? engine.configurationNotice,
    onClearReadError: () => {
      setCsvImportReadError(null);
    },
    onCreate: engine.createConfiguration,
    onDelete: (id) => {
      engine.deleteConfiguration(createConfigurationId(id));
    },
    onExportCsv: engine.exportParameterTableCsv,
    onImportCsv: engine.importParameterTableCsv,
    onReadError: setCsvImportReadError,
    onSwitch: (id) => {
      engine.applyConfiguration(id === null ? null : createConfigurationId(id));
    },
  });

  // The band owns the bottom rule and the surface, so the strip inside it
  // renders transparent and borderless (the contract documented on the
  // `statusBar` slot).
  const defaultStatusBar = (
    <CompleteWorkbenchStatusBar className="min-w-0 flex-1 border-t-0 bg-transparent px-0" />
  );

  const hasIo = io !== undefined;
  const defaultIoDialogs = !hasIo ? null : (
    <>
      <CadExportDialog
        entries={ioSurface.exportEntries}
        error={ioSurface.exportError}
        finalFocus={exportTriggerRef}
        formats={ioSurface.exportFormats}
        onExport={ioSurface.onExport}
        onOpenChange={setExportDialogOpen}
        open={exportDialogOpen}
        pendingFormatId={ioSurface.exportPendingFormatId}
      />
      <CadImportDialog
        error={ioSurface.importError}
        finalFocus={importTriggerRef}
        formats={ioSurface.importFormats}
        held={ioSurface.importHeld}
        onImportFiles={ioSurface.onImportFiles}
        onOpenChange={setImportDialogOpen}
        open={importDialogOpen}
        outcome={ioSurface.importOutcome}
        pending={ioSurface.importPending}
      />
    </>
  );

  // -- Slot resolution: a function slot replaces its default entirely -------

  const barNode = slots.bar?.(context);
  const toolbar = slots.toolbar?.(context) ?? defaultToolbar;
  const historyTimeline =
    slots.historyTimeline?.(context) ?? defaultHistoryTimeline;
  const commandMenu = slots.commandMenu?.(context) ?? defaultCommandMenu;
  const viewport = slots.viewport?.(context) ?? defaultViewport;
  const modelTree = slots.modelTree?.(context) ?? defaultModelTree;
  const propertyPanel = slots.propertyPanel?.(context) ?? defaultPropertyPanel;
  const parameterPanel =
    slots.parameterPanel?.(context) ?? defaultParameterPanel;
  const configurationPanel =
    slots.configurationPanel?.(context) ?? defaultConfigurationPanel;
  const statusBar = slots.statusBar?.(context) ?? defaultStatusBar;
  const ioDialogs = slots.ioDialogs?.(context) ?? defaultIoDialogs;

  // -- The TOP zones' inputs ------------------------------------------------

  // The document facts every strip verb's enablement reads. The strip
  // states each verb's precondition in its own title; the composition only
  // says what is true of the document.
  const stripAvailability: WorkbenchStripAvailability = {
    canAuthorSketchFeatures,
    bodyCount: featureProducedBodies.length,
    datumPlaneCount: datumPlaneOptions.length,
    hasExtrudeBase,
    hasFaceSelection,
    hasQuickHoleBase: holeBase !== undefined,
    sheetCount: sheetOptions.length,
    sketchCount: sketchOptions.length,
  };

  // The file cluster exists only when the host wired adapters — the strip
  // never pretends to exchange files it has none for.
  const stripIo: WorkbenchStripIo | null = !hasIo
    ? null
    : {
        canExport: applied !== null,
        exportTriggerRef,
        importTriggerRef,
        onExport: () => {
          setExportDialogOpen(true);
        },
        onImport: () => {
          setImportDialogOpen(true);
        },
      };

  // TOP′: the armed tool's options, or null while nothing is armed.
  const armedToolOptions = describeArmedTool({
    onCancel: toolsApi.cancel,
    onClearSelection: selectionApi.clear,
    phase: toolsApi.phase,
    selectionCount: selectionApi.selected.length,
    toolId: toolsApi.activeToolId,
  });

  // The measurement readouts (the same engine derivations the Phase 15
  // page shows; see ./measurement-section).
  const measureText = engine.measureText;
  const referenceDistance = engine.referenceDistance;
  const distanceText =
    referenceDistance.text ??
    (measureText === null ? null : `${measureText} mm`);
  const distanceSource =
    referenceDistance.text !== null
      ? referenceDistance.source
      : measureText !== null
        ? "point pair"
        : null;

  const heldExportsJson = JSON.stringify(
    Object.fromEntries(
      ioSurface.exportEntries.map((entry) => [entry.formatId, entry.byteCount]),
    ),
  );

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-x-clip"
      data-command-log={JSON.stringify(engine.store.commandLog)}
      data-command-menu-open={String(commandMenuOpen)}
      data-export-dialog-open={String(exportDialogOpen)}
      data-export-error={ioSurface.exportError}
      data-export-held={heldExportsJson}
      data-curve-count={String(workbenchDocument.curves.length)}
      data-curves={curvesJson}
      data-configurations={engine.configurationsJson}
      data-datum-count={String(
        (datumsJson === "[]" ? [] : (JSON.parse(datumsJson) as unknown[]))
          .length,
      )}
      data-datums={datumsJson}
      data-face-anchors={engine.faceAnchors}
      data-feature-dialog-kind={featureDialog ?? ""}
      data-feature-dialog-open={String(featureDialog !== null)}
      data-feature-timeline={timelineJson}
      data-history={JSON.stringify({
        canUndo: historyApi.canUndo,
        canRedo: historyApi.canRedo,
        cursor: historyApi.cursor,
        depth: historyApi.depth,
      })}
      data-hole-diameter={storedHole === null ? "" : String(storedHole)}
      data-import-dialog-open={String(importDialogOpen)}
      data-import-error={ioSurface.importError}
      data-import-source={ioSurface.preview?.source ?? ""}
      data-import-triangles={
        ioSurface.preview === null ? "" : String(ioSurface.preview.triangles)
      }
      data-import-volume={ioSurface.preview?.volumeText ?? ""}
      data-import-detail={ioSurface.preview?.detailJson ?? ""}
      data-imported-frames={String(importedFrames)}
      data-kernel={backend ?? "springrep"}
      data-rendered-frames={String(engine.renderedFrames)}
      data-scene-kind={engine.activeScene}
      data-scene-extents={
        applied === null
          ? ""
          : formatBoundsExtents(applied.state.measurement.bounds)
      }
      data-selection={JSON.stringify(
        selectionApi.selected.map(serializeSelectionReference),
      )}
      data-selection-key={selectionApi.selected
        .map(selectionReferenceKey)
        .join(";")}
      data-selection-regeneration={String(selectionApi.regeneration)}
      data-sketch-hint={sketchHintOpen ? "open" : "dismissed"}
      data-sketch-mode={mode}
      data-tool-completion={
        toolsApi.completion === null ? "" : completionJson(toolsApi.completion)
      }
      data-tool-failure={
        toolsApi.failure === null ? "" : JSON.stringify(toolsApi.failure)
      }
      data-tool-id={toolsApi.activeToolId ?? ""}
      data-tool-phase={toolsApi.phase}
      data-tool-state={JSON.stringify(toolsApi.toolState)}
      data-viewport-showing={showingPreview ? "import" : "document"}
      data-viewport-camera-source={
        viewSession.userCamera === null ? "spec" : "user"
      }
      data-viewport-display-mode={viewSession.displayMode}
      data-viewport-convention={viewSession.convention}
      id={rootId}
    >
      {/* The host's page-level bar (the document route's persistence
          chrome) when a slot supplies one; the bare route renders nothing
          here, keeping its DOM unchanged. Same wrapper band the shared
          WorkbenchLayout wraps its bar in. */}
      {barNode === undefined ? null : (
        <div className="shrink-0 border-b border-rule bg-chrome">{barNode}</div>
      )}
      {/* TOP — the icon tool strip. The nineteen text verbs, the three
          tiers of width-conditional hiding and the hand-rolled group
          dividers are gone: the zone owns the strip, and this composition
          owns only the document facts the verbs read and the operations
          they run. In sketch mode it yields to the sketch editor's own
          command row; the model surfaces stay MOUNTED but hidden so the
          session's surface writer keeps their ids. */}
      <WorkbenchToolStrip
        availability={stripAvailability}
        canRedo={historyApi.canRedo}
        canUndo={historyApi.canUndo}
        commandMenu={commandMenu}
        hidden={mode === "sketch"}
        io={stripIo}
        onEnterSketch={() => {
          setMode("sketch");
        }}
        onFeatureDialog={openFeatureDialog}
        onQuickHole={handleHole}
        onRedo={historyApi.redo}
        onSketchOnFace={sketchOnSelectedFace}
        onUndo={historyApi.undo}
        toolbar={toolbar}
      />
      {/* TOP′ — the armed tool's own options strip, SECOND to the
          inspector rail's `ToolOptionsPanel`: one descriptor, one surface,
          never printed twice. The bar renders only while the inspector
          rail is collapsed — the expanded rail already hosts the same
          options in the Selection/armed section, and a second surface 60px
          away is the same fact told twice. In sketch mode the rail's whole
          workspace is hidden and the sketch editor carries its own strip,
          so the bar yields there too. */}
      {mode === "sketch" || !rails.isCollapsed("inspector") ? null : (
        <ToolOptionsBar descriptor={armedToolOptions} />
      )}
      {mode === "sketch" ? (
        <SketchMode
          bootWorkplane={sketchBootWorkplane ?? undefined}
          key={
            sketchBootWorkplane === null ? "xy" : sketchBootWorkplane.origin.x
          }
          onExit={() => {
            setMode("model");
          }}
          onExtrude={handleExtrude}
          importSketchFiles
          onRevolve={handleRevolve}
          onSaveSketch={handleSaveSketch}
          parameters={workbenchDocument.parameters}
        />
      ) : null}
      {/* The workspace: an edge-to-edge machine bed. LEFT rail flush
          left, the viewport owning every remaining pixel, RIGHT rail
          flush right — regions divided by hairlines, not floating cards.
          Both rails are real zone components now, in the flex flow at
          every width, each with its own collapse state; the off-canvas
          drawer, the `xl:hidden` scrim and the `invisible` tab-order
          dance are deleted. Hidden (not unmounted) in sketch mode. */}
      <div
        className={`relative min-h-0 flex-1 overflow-hidden ${
          mode === "sketch" ? "hidden" : "flex"
        }`}
      >
        <WorkbenchModelRail
          collapsed={rails.isCollapsed("model")}
          datums={railDatums}
          isSectionOpen={rails.isSectionOpen}
          modelTree={modelTree}
          onSectionOpenChange={rails.setSectionOpen}
          onToggleCollapsed={() => {
            rails.toggleCollapsed("model");
          }}
          sketches={sketchOptions}
        />
        {viewport}
        <WorkbenchInspectorRail
          armedTool={armedToolOptions}
          collapsed={rails.isCollapsed("inspector")}
          configurationPanel={configurationPanel}
          document={workbenchDocument}
          isSectionOpen={rails.isSectionOpen}
          measurementSection={
            <WorkbenchMeasurementSection
              boundsState={engine.boundsState}
              distanceSource={distanceSource}
              distanceText={distanceText}
              hideHeader
              massPropertiesState={engine.massPropertiesState}
              radiusState={engine.radiusState}
              sectionClipped={engine.sectionClipped}
              sectionState={engine.sectionState}
              sectionViewMode={engine.sectionViewMode}
              onToggleSectionClipped={engine.toggleSectionClipped}
              onToggleSectionViewMode={engine.toggleSectionViewMode}
            />
          }
          mode={mode}
          onSectionOpenChange={rails.setSectionOpen}
          onToggleCollapsed={() => {
            rails.toggleCollapsed("inspector");
          }}
          onViewChange={setAgentChatView}
          parameterPanel={parameterPanel}
          propertyPanel={propertyPanel}
          selection={selectionApi.selection}
          selectionCount={selectionApi.selected.length}
          sessionSlot={agentChatSessionSlot}
          toolsSurface={agentToolsSurface}
          view={agentChatView}
        />
      </div>
      {/* The feature band: the document's history as its own full-width
          row between the workspace and the status bar (hidden, like every
          model surface, in sketch mode). The timeline's chips and health
          counter are the same joined-status surfaces as ever — only their
          host row changed. */}
      <div className={mode === "sketch" ? "hidden" : "contents"}>
        {historyTimeline}
      </div>
      {/* BOTTOM — the status band: the settle lamp as a real StatusDot in
          normal flow (the `[&_[data-slot='cad-status-bar']]:pl-9`
          reach-in is deleted), the document plate brought down from the
          tool strip, and the statusBar slot's node. */}
      <WorkbenchStatusBand
        extentsText={
          applied === null
            ? null
            : formatBoundsExtents(applied.state.measurement.bounds)
        }
        featureCount={timeline === null ? null : timeline.length}
        hidden={mode === "sketch"}
        preview={
          ioSurface.preview === null
            ? null
            : {
                source: ioSurface.preview.source,
                triangles: String(ioSurface.preview.triangles),
                volumeText: ioSurface.preview.volumeText,
              }
        }
        sceneKind={showingPreview ? "import" : engine.activeScene}
        settled={settled}
        statusBar={statusBar}
        triangles={
          applied === null ? null : String(applied.state.measurement.triangles)
        }
      />
      {ioDialogs}
      {/* The Phase 38 feature dialog (./feature-dialog-host): one
          kind-switched surface hosting the Formedible feature forms; a
          structured refusal surfaces verbatim in the error region and the
          dialog stays open (the import dialog's failure discipline). The
          dialog MOUNTS ONLY WHEN OPEN — the io dialogs' `if (!open) return
          null` discipline; the full SSR rationale lives on the host's
          file header (Base UI store hooks + the use-sync-external-store
          shim). `modalFeatureDialog` is the open dialog exactly when it
          is not a pick verb — the pre-carve mount condition, derived once
          in the pick hook. */}
      {modalFeatureDialog !== null ? (
        <FeatureDialogHost
          bodies={featureProducedBodies}
          datumAxes={datumAxisOptions}
          datumPlanes={datumPlaneOptions}
          duplicateBodies={duplicateBodies}
          kind={modalFeatureDialog}
          onClose={() => {
            setFeatureDialog(null);
            setHoleDialogValues(null);
          }}
          onHoleValuesChange={setHoleDialogValues}
          onSubmit={(submission) => {
            submitFeatureForm(() =>
              runFeatureDialogSubmission(engine, submission),
            );
          }}
          outcome={featureOutcome}
          parameterNames={parameterNameOptions}
          sheets={sheetOptions}
          sketches={sketchOptions}
        />
      ) : null}
      {/* The Phase 44 body rename dialog: mount-if-open, the feature
          dialog's SSR discipline verbatim. The rename submission stays
          explicit HERE (not the shared submit factory): a success closes
          the RENAME dialog and clears the outcome region. */}
      {renameBody !== null ? (
        <BodyRenameDialogHost
          body={renameBody}
          onClose={() => {
            setRenameBodyId(null);
            setFeatureOutcome(null);
          }}
          onRename={(name) => {
            const outcome = handleBodyRename(renameBody.id, name);
            setFeatureOutcome(outcome);
            if (outcome.ok) {
              setRenameBodyId(null);
              setFeatureOutcome(null);
            }
          }}
          outcome={featureOutcome}
        />
      ) : null}
    </div>
  );
}
