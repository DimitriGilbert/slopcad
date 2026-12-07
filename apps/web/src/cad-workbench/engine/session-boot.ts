/**
 * The workbench engine's session boot (Phase 15/16/26/38/39/46): the
 * booted worker session (`sessionRef` + the on-demand topology query),
 * the scene state (`activeScene`), the scene feature's worker-refusal
 * capture, the computed-face source and its datum-follow digest, the
 * Phase 46 section display state, the boot → sync → dispatch → projection
 * → ResizeObserver effect run, and the face-anchor surface. Extracted
 * verbatim from `../workbench-engine.tsx` (Carve Batch 3).
 *
 * ## Composition law (behavior, not layout)
 *
 * `../workbench-engine.tsx` composes this hook at the exact position the
 * boot effect occupied — AFTER `useWorkbenchRegeneration` and every create
 * action — so the engine's effect sequence is unchanged:
 *
 *   frame ledger subscription → regeneration derivation →
 *   boot → sync → dispatch → projection → ResizeObserver → …
 *   → the configuration honest-marker effect (last)
 *
 * The hook's internal effect order must stay exactly boot → sync →
 * dispatch → projection → ResizeObserver (the pre-carve sequence): the
 * mount dispatch pass runs with the session already in `sessionRef`, and
 * the sync effect declares the computed-face source the same render's
 * dispatch reads.
 *
 * ## The scene verdict seam (the carve's one judgment call)
 *
 * The regeneration loop (invoked EARLIER, per the pinning note) receives
 * `sceneFeatureFailure` as a parameter, but the capture now lives here
 * with the session outcome it reads. The chosen seam is the hoisted
 * {@link useSceneFeatureFailure} micro-hook: `../workbench-engine.tsx`
 * invokes it at the capture's exact original position (before
 * regeneration) and threads `sceneFeatureFailure` INTO the regeneration
 * loop and `onSceneOutcome` INTO this hook's boot. Option (a) — keeping
 * the raw capture in the barrel — was rejected as a worse seam: the
 * verdict is session outcome state, so it composes with the boot, not
 * with the barrel.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { useCadSelection, useCadStore } from "@slopcad/cad-react";
import {
  type CadDocument,
  type DocumentSection,
  type FeatureId,
  type FeatureRollbackPoint,
  SELECT_TOOL_ID,
} from "@slopcad/cad-react";
import type { RefObject } from "react";
import type { SectionDisplayRequest } from "../../render-fixture/plate-render-scene";
import type { FixtureSessionBackendId } from "../../render-fixture/session-backend";
import type {
  AppliedRenderState,
  SceneFeatureFailure,
  WorkbenchSceneKind,
} from "./engine-types";
import type { WorkbenchAuthoringCounts } from "./authoring-counters-state";

import {
  bootRenderFixtureSession,
  type DocumentTopologyInventory,
  faceAnchorSurface,
  type RenderFixtureSession,
  type SceneDispatchOutcome,
} from "../../render-fixture/fixture-session";
import { documentSceneBodies, renderableBodyIds } from "../document-scene";
import {
  hasComputedAnchoredExtrude,
  sessionComputedFacesOf,
  type SessionComputedFaces,
} from "../extrude";

/** The scene verdict capture: the refusal state and its stable recorder. */
export interface WorkbenchSceneFeatureFailureCapture {
  /**
   * The active scene feature's worker refusal (Phase 38 capability
   * honesty): the session reports every feature-backed dispatch's verdict,
   * and a refusal maps onto the owning feature's timeline status — the
   * chip reads Failed beside the error surface that carries the refusal,
   * never Valid. A successful dispatch clears it, so a re-drive that
   * builds recovers the chip.
   */
  readonly sceneFeatureFailure: SceneFeatureFailure | null;
  /** The session's outcome recorder (the boot's `onSceneOutcome`). */
  readonly onSceneOutcome: (outcome: SceneDispatchOutcome) => void;
}

/**
 * Captures the session's scene verdicts (the timeline's verdict join).
 * `../workbench-engine.tsx` invokes this at the capture's exact original
 * position — BEFORE the regeneration loop, which consumes
 * `sceneFeatureFailure` as a parameter; the boot consumes `onSceneOutcome`.
 */
export function useSceneFeatureFailure(): WorkbenchSceneFeatureFailureCapture {
  const [sceneFeatureFailure, setSceneFeatureFailure] =
    useState<SceneFeatureFailure | null>(null);
  const onSceneOutcome = useCallback((outcome: SceneDispatchOutcome): void => {
    if (outcome.ok) {
      setSceneFeatureFailure(null);
      return;
    }
    setSceneFeatureFailure({
      bodyId: outcome.bodyId,
      text: outcome.text,
    });
  }, []);
  return { sceneFeatureFailure, onSceneOutcome };
}

/**
 * The active section display request (the memo's pure body): present
 * exactly when the document carries a section record AND the clip toggle
 * is on — view mode rides along as the display choice. Absent when
 * clipped off: the unsectioned path (the boot state).
 */
function activeSectionRequestOf(
  documentSection: DocumentSection | null,
  sectionClipped: boolean,
  sectionViewMode: boolean,
): SectionDisplayRequest | null {
  if (documentSection === null || !sectionClipped) return null;
  return {
    origin: documentSection.origin,
    normal: documentSection.normal,
    keepSide: documentSection.keepSide,
    viewMode: sectionViewMode,
  };
}

/** The face-anchor surface JSON of the applied projection (the memo's
 * pure body: empty until the scene settles). */
function faceAnchorsOf(
  applied: AppliedRenderState | null,
  anchorViewport: { readonly width: number; readonly height: number } | null,
): string {
  return applied === null
    ? ""
    : faceAnchorSurface(applied.state, anchorViewport ?? undefined);
}

/** The parameters `useWorkbenchSessionBoot` reads (all identity-stable or
 * effect-trigged exactly as the pre-carve engine triggered them). */
export interface WorkbenchSessionBootParams {
  /** The settle `data-*` surface ids (boot-time configuration). */
  readonly rootId: string;
  readonly statusId: string;
  readonly volumeId: string;
  readonly errorId: string;
  /** The viewport whose canvas the face anchors project into. */
  readonly viewportId: string | undefined;
  /** The worker backend the session boots (remount to change). */
  readonly backend: FixtureSessionBackendId | undefined;
  /** The store's tool surface (SELECT is armed at boot). */
  readonly arm: (toolId: string) => void;
  /** The selection's regeneration identity advance (the settle writer). */
  readonly beginRegeneration: ReturnType<
    typeof useCadSelection
  >["beginRegeneration"];
  /** The frame ledger's raw settle-state dispatch (the boot's writer). */
  readonly setApplied: (next: AppliedRenderState | null) => void;
  /** The store (the projection push). */
  readonly store: ReturnType<typeof useCadStore>;
  /** The applied render state, or `null` before the first settle. */
  readonly applied: AppliedRenderState | null;
  /** The live document snapshot the dispatch follows. */
  readonly workbenchDocument: CadDocument;
  /** The document's stored hole diameter, or `null` (the plate fallback). */
  readonly storedHole: number | null;
  /** The per-verb authoring counts (the dispatch's re-trigger insurance). */
  readonly counters: WorkbenchAuthoringCounts;
  /** The suppressed feature set (the dispatch's authoring data). */
  readonly suppressed: ReadonlySet<FeatureId>;
  /** The parked rollback marker, or `null`. */
  readonly rollback: FeatureRollbackPoint | null;
  /** The scene verdict recorder (from {@link useSceneFeatureFailure}). */
  readonly onSceneOutcome: (outcome: SceneDispatchOutcome) => void;
}

/** The session boot's surface (the engine members this slice owns). */
export interface WorkbenchSessionBoot {
  /** The booted session (the topology query and the dispatches read it). */
  readonly sessionRef: RefObject<RenderFixtureSession | null>;
  /** Queries the visible document scene's per-body topology on demand. */
  readonly documentTopology: () => Promise<DocumentTopologyInventory | null>;
  /** The active scene kind the dispatch effect follows. */
  readonly activeScene: WorkbenchSceneKind;
  /** Switches the active scene kind (the create actions' scene switch). */
  readonly setActiveScene: (scene: WorkbenchSceneKind) => void;
  /** The Phase 46 section clip toggle (session display state). */
  readonly sectionClipped: boolean;
  /** The section VIEW mode toggle (the cut solid with cap faces). */
  readonly sectionViewMode: boolean;
  readonly toggleSectionClipped: () => void;
  readonly toggleSectionViewMode: () => void;
  /**
   * The computed-face source: the settled scene's analytic face planes for
   * every COMPUTED-classified body, or `null` before the first settle.
   */
  readonly computedFaces: SessionComputedFaces | null;
  /**
   * The datum-follow digest: empty without a datum anchored on a computed
   * body; otherwise the settled computed-face digest the dispatch re-triggers on.
   */
  readonly datumFollowDigest: string;
  /** The live anchor-projection frame (the observed canvas CSS size). */
  readonly anchorViewport: {
    readonly width: number;
    readonly height: number;
  } | null;
  /** The face-anchor surface JSON of the applied projection. */
  readonly faceAnchors: string;
}

/**
 * Boots the worker session and runs the boot → sync → dispatch →
 * projection → ResizeObserver effect sequence verbatim. Invoked at the
 * boot effect's exact original position — see the module doc and the
 * hook-order pinning note in `../workbench-engine.tsx`.
 */
export function useWorkbenchSessionBoot({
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
}: WorkbenchSessionBootParams): WorkbenchSessionBoot {
  const sessionRef = useRef<RenderFixtureSession | null>(null);
  const documentTopology = useCallback(
    (): Promise<DocumentTopologyInventory | null> =>
      sessionRef.current?.documentTopology() ?? Promise.resolve(null),
    [],
  );

  // The Phase 26.1/26.2/26.10 scene state: `empty` on the clean bench (the
  // plate computation for a document carrying the fixture hole parameter),
  // until the first solid action commits a feature; afterwards the worker
  // executes the document's extrude, revolve, or hole composition
  // (parameter edits re-dispatch).
  const [activeScene, setActiveScene] = useState<WorkbenchSceneKind>(() =>
    storedHole !== null ? "plate" : "empty",
  );

  // The computed-face source (the sketch-on-face fix for computed bodies):
  // the settled scene's analytic face planes for every COMPUTED-classified
  // body — a boolean cavity floor, a holed face, a pad face, a moved body —
  // derived from the SAME projection the picker addresses, so a datum
  // recorded at pick time re-resolves against the face the scene settled.
  // `null` before the first settle (computed references refuse — the
  // honest absence; plain-extrude datums resolve from the document as
  // always). One worker dispatch produced the projection; the derivation
  // is cached per settle (the memo) and the dispatch effect reads it
  // through `computedFacesRef` so a settle re-triggers the scene pass only
  // when a computed-anchored datum's planes actually moved (the digest).
  const computedFaces = useMemo(
    () =>
      sessionComputedFacesOf(
        workbenchDocument,
        applied === null ? null : applied.state.projection,
      ),
    [workbenchDocument, applied],
  );
  const computedFacesRef = useRef<SessionComputedFaces | null>(null);
  const datumFollowDigest = useMemo(
    () =>
      hasComputedAnchoredExtrude(workbenchDocument)
        ? (computedFaces?.digest ?? "")
        : "",
    [workbenchDocument, computedFaces],
  );

  // The Phase 46 section display: the document's FIRST section record is
  // the persisted model artifact (its plane and kept side serialize with
  // the document); the CLIP and VIEW toggles are session display state,
  // seeded from the record's enabled flag — off at boot, so the unsectioned
  // settle and its raster are byte-unchanged (the boot-state law).
  const documentSection = workbenchDocument.sections[0] ?? null;
  const [sectionClipped, setSectionClipped] = useState(
    documentSection?.enabled === true,
  );
  const [sectionViewMode, setSectionViewMode] = useState(false);

  // The boot reads the surface ids as flat deps: a page may pass a fresh
  // object each render — only the IDENTITY of each id reboots the session.
  useEffect(() => {
    // The host's explicit boot configuration: the SELECT tool armed through
    // the hook layer (cancel-if-active, reset, activate).
    arm(SELECT_TOOL_ID);
    const session = bootRenderFixtureSession(
      {
        rootId,
        statusId,
        volumeId,
        errorId,
      },
      (state, revision) => {
        setApplied({ state, revision });
        // A NEW regeneration: synthetic references die with the old one;
        // stable references persist.
        beginRegeneration(revision);
      },
      { backend, onSceneOutcome },
    );
    sessionRef.current = session;
    return () => {
      sessionRef.current = null;
      session.dispose();
    };
    // arm and beginRegeneration are stable store operation identities,
    // onSceneOutcome is a stable callback, and setApplied is the frame
    // ledger's stable raw dispatch (the pre-carve engine read the same
    // setter straight from its own useState): the session boots exactly
    // once (the backend id is boot-time configuration, not a live switch —
    // remount the host to change it).
  }, [
    arm,
    beginRegeneration,
    rootId,
    statusId,
    volumeId,
    errorId,
    backend,
    onSceneOutcome,
    setApplied,
  ]);

  /**
   * The active section display request: present exactly when the document
   * carries a section record AND the clip toggle is on — view mode rides
   * along as the display choice. Absent when clipped off: the unsectioned
   * path (the boot state). The computation is the pure
   * {@link activeSectionRequestOf} helper above.
   */
  const activeSectionRequest: SectionDisplayRequest | null = useMemo(
    () =>
      activeSectionRequestOf(documentSection, sectionClipped, sectionViewMode),
    [documentSection, sectionClipped, sectionViewMode],
  );

  /** Toggles the section clip on/off (session display state, Phase 46). */
  const toggleSectionClipped = useCallback((): void => {
    setSectionClipped((current) => !current);
  }, []);

  /** Toggles the section VIEW mode (the cut solid with cap faces). */
  const toggleSectionViewMode = useCallback((): void => {
    setSectionViewMode((current) => !current);
  }, []);

  // The computed-face source feeds the dispatch below through a ref: the
  // settle-produced projection refreshes the memo WITHOUT re-triggering
  // the dispatch (the effect's triggers are document identity, display
  // state, and the datum-follow digest — a settle alone is not one). The
  // sync effect is declared FIRST so the same render's pass reads the
  // current source.
  useEffect(() => {
    computedFacesRef.current = computedFaces;
  }, [computedFaces]);

  // The scene dispatch (Phase 16 owner fix — "CAD software lets you control
  // what you see"): the applied scene IS the applied document. Every
  // document/suppression/rollback change rebuilds the DOCUMENT scene
  // request — one body-scene per lineage tip of the active timeline
  // (./document-scene: consumed bodies are absorbed by the compositions
  // that rebuild them, a rolled-back state un-absorbs its parked features'
  // bases) — and dispatches it as ONE settle whose volume is the sum of
  // the rendered bodies, the keep rule applied per body at computation.
  // The emptiness decision is PRE-display-filter: an ALL-HIDDEN document
  // still dispatches the document scene (which settles the honest empty
  // scene) — it must never re-materialize the plate. Only when NO active
  // feature's scene resolves (the boot plate document among them) does the
  // plate dispatch follow the stored hole diameter.
  // The datum-follow digest: documents WITHOUT a datum anchored on a
  // computed body keep an empty digest — their dispatch rhythm is exactly
  // as before. With one, the digest rides the settled scene's computed
  // face planes: an edit that moves such a face (a pocket deepened under a
  // standoff) settles a changed digest, which re-triggers this pass ONCE
  // with the fresh planes — the datum-anchored feature follows the face.
  // The pass converges (the anchor body's own mesh does not depend on the
  // datum-anchored feature), never loops.
  // Declared AFTER the boot effect above so the mount pass runs with the
  // session already in sessionRef; the action counters stay as re-trigger
  // insurance (an action that commits always changes the document, so the
  // dispatch they force is the same request the document change forces).
  useEffect(() => {
    const bodies = documentSceneBodies(
      workbenchDocument,
      suppressed,
      rollback,
      computedFacesRef.current ?? undefined,
    );
    if (bodies.length > 0) {
      sessionRef.current?.dispatchDocument(
        bodies,
        renderableBodyIds(workbenchDocument),
      );
      return;
    }
    if (storedHole !== null) {
      sessionRef.current?.dispatch(storedHole, activeSectionRequest);
      return;
    }
    // The clean bench: a document that resolves no scene and carries no
    // fixture plate dispatches the EMPTY document scene — the honest
    // settle (volume 0, grid only) instead of a never-mounting viewport.
    sessionRef.current?.dispatchDocument(
      [],
      renderableBodyIds(workbenchDocument),
    );
  }, [
    activeScene,
    workbenchDocument,
    suppressed,
    rollback,
    storedHole,
    activeSectionRequest,
    datumFollowDigest,
    // The authoring counters — the same 20 cells the pre-carve engine
    // listed individually (sketch and datum stay out: no scene features).
    counters.extrude,
    counters.revolve,
    counters.sweep,
    counters.loft,
    counters.helix,
    counters.thread,
    counters.rib,
    counters.scale,
    counters.thicken,
    counters.split,
    counters.pattern,
    counters.patternPath,
    counters.mirror,
    counters.boolean,
    counters.moveBody,
    counters.duplicate,
    counters.hole,
    counters.structuredHole,
    counters.curve,
    counters.surface,
  ]);

  // The host pushes the CURRENT projection into the store — the projection
  // access the active tool reads. Host-side state push, not mirrored state.
  useEffect(() => {
    store.setProjection(applied === null ? null : applied.state.projection);
  }, [applied, store]);

  // The live anchor-projection frame: the viewport canvas's CSS size, read
  // at projection time through a ResizeObserver so the face anchors track
  // the SAME frame the scene camera renders into (R3F consumes the live
  // canvas aspect; projecting into the fixed 800×520 spec frame would
  // mis-place every anchor at any other window size). Kept `null` until a
  // real (non-collapsed) size is observed — a hidden workspace renders the
  // canvas at 0×0, and the last real size must survive that. Hosts without
  // a `viewportId` (the fixed 800×520 workbenches) never measure: the
  // authored frame IS their canvas size.
  const [anchorViewport, setAnchorViewport] = useState<{
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const projectionLive = applied !== null;
  useEffect(() => {
    if (viewportId === undefined || typeof ResizeObserver === "undefined") {
      return;
    }
    // The canvas mounts with the first applied projection (the viewport
    // renders its scene only then), so the lookup re-runs when that lands.
    const canvas = document.querySelector(`#${viewportId} canvas`);
    if (!(canvas instanceof HTMLElement)) return;
    const observer = new ResizeObserver(() => {
      const { clientWidth, clientHeight } = canvas;
      if (clientWidth > 0 && clientHeight > 0) {
        setAnchorViewport({ width: clientWidth, height: clientHeight });
      }
    });
    observer.observe(canvas);
    return () => {
      observer.disconnect();
    };
  }, [viewportId, projectionLive]);

  // The face-anchor surface JSON of the applied projection (the pure
  // {@link faceAnchorsOf} helper above — empty until the scene settles).
  const faceAnchors = useMemo(
    () => faceAnchorsOf(applied, anchorViewport),
    [applied, anchorViewport],
  );

  return {
    sessionRef,
    documentTopology,
    activeScene,
    setActiveScene,
    sectionClipped,
    sectionViewMode,
    toggleSectionClipped,
    toggleSectionViewMode,
    computedFaces,
    datumFollowDigest,
    anchorViewport,
    faceAnchors,
  };
}
