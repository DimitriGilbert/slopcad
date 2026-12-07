/**
 * The workbench engine's type surface: the mode, the applied/run/derivation
 * state records, the session settle-surface contract, the scene vocabulary,
 * the feature-form outcome, the scene-verdict failure record, and the
 * {@link WorkbenchEngine} interface everything the composed pages render
 * from. Types only — the runtime lives in `../workbench-engine.tsx`, which
 * re-exports every name here.
 */

import type {
  BodyId,
  CadDocument,
  FeatureId,
  FeatureRollbackPoint,
  FeatureTimelineEntry,
  RegenerationResultMap,
  RegenerationStateMap,
  useCadDocument,
  useCadHistory,
  useCadSelection,
  useCadStore,
  useCadTools,
} from "@slopcad/cad-react";
import type { ConfigurationId, DatumId } from "@slopcad/cad-core";
import type { Workplane } from "@slopcad/cad-sketch";
import type { SimWorkerClient } from "@slopcad/sim-core";
import type {
  DocumentTopologyInventory,
  FixtureRenderState,
} from "../../render-fixture/fixture-session";
import type { FixtureSessionBackendId } from "../../render-fixture/session-backend";
import type { SketchExtrudeSubmission } from "../SketchMode";
import type { BooleanOperation } from "../boolean";
import type { boundsReadout } from "../bounds-inspection";
import type { CurveAuthoring } from "../curves";
import type { distanceReadout } from "../distance-inspection";
import type { DuplicateSubmission } from "../duplicate";
import type { FaceOpSubmission } from "../face-op-pick";
import type { holeBaseFeatureOf } from "../hole";
import type { StructuredHoleSubmission } from "../hole-dialog";
import type { LoftSectionChoice } from "../loft";
import type { massPropertiesReadout } from "../mass-properties-inspection";
import type { FeatureNumberValue } from "../parameter-reference";
import type { PrimitiveSubmission } from "../primitive";
import type { radiusReadout } from "../radius-inspection";
import type { SketchRevolveSubmission } from "../revolve";
import type { ScaleInputRef, ThickenInputRef } from "../scale-thicken";
import type { sectionInspectionReadout } from "../section-inspection";
import type { SimAppliedCounters } from "../sim-application-ledger";
import type { TopologyCutSubmission } from "../topology-pick";
import type { ThreadCutInputRef } from "../thread";

/** The workbench's top-level modes: the 3D model workspace or the sketch. */
export type WorkbenchMode = "model" | "sketch";

/** An applied computation: the render state plus its revision identity. */
export interface AppliedRenderState {
  readonly state: FixtureRenderState;
  readonly revision: number;
}

/** The threaded regeneration state the page carries between edits. */
export interface WorkbenchRunState {
  readonly states: RegenerationStateMap;
  readonly results: RegenerationResultMap;
  readonly executed: readonly FeatureId[];
}

/** The previous inputs the derivation effect diffs against. */
export interface DerivationPrevious {
  readonly document: CadDocument;
  readonly suppressedKey: string;
  readonly rollbackKey: string;
  readonly states: RegenerationStateMap;
  readonly results: RegenerationResultMap;
}

/**
 * The session settle-surface ids the booted fixture session writes into,
 * plus the worker backend the session boots (default `"springrep"` — the
 * workbench default; compositions needing the surface-op family or
 * BREP/IGES exchange boot `"occt"`, and byte-determinism baselines may
 * pin `"manifold"`).
 */
export interface WorkbenchEngineSurface {
  /** The element receiving the settle `data-*` attributes. */
  readonly rootId: string;
  /** The status span the session writer updates. */
  readonly statusId: string;
  /** The volume span the session writer updates. */
  readonly volumeId: string;
  /** The error span the session writer updates. */
  readonly errorId: string;
  /** The worker backend the session boots. */
  readonly backend?: FixtureSessionBackendId;
  /**
   * The viewport element whose CANVAS the face anchors project into. A
   * fluid-viewport host passes its id so the anchor projection reads the
   * LIVE canvas size (the scene camera consumes the live aspect — a fixed
   * 800×520 projection drifts off the geometry at any other size). A host
   * whose viewport IS the fixture's fixed 800×520 box omits it and keeps
   * the authored frame (byte-identical anchors).
   */
  readonly viewportId?: string;
  /**
   * The sim worker channel's client whose notifications the engine applies
   * as committed applications (Phase 61d, law S6) — the 61b sim worker
   * host (`bootSimWorkbenchWorker`) hands this out on its booted channel.
   * Boot-time configuration like `backend`: the client's identity owns the
   * subscription, so a host changing channels rewires here and remounting
   * the host is the way to swap engines. Absent (the default): no sim run
   * streams into this engine and the sim counters stay at their boot
   * zeros. Rendering the applied fields is Phases 62+63's work; this seam
   * is only the committed-application accounting.
   */
  readonly simClient?: SimWorkerClient;
}

/**
 * The scene kinds the dispatch effect follows — `empty` while the document
 * resolves nothing (the clean boot: a blank bench, grid only), the plate
 * computation for a document carrying the fixture's `holeDiameter`
 * parameter, then the worker-executed composition the document names
 * (Phase 38 adds the sweep and loft scenes; Phase 43 adds the pattern and
 * mirror scenes). Phase 47 adds the `curves` scene: a curve-record
 * authoring surface whose dispatch re-drives the highest solid scene the
 * document still resolves beneath the curve overlay (the plate when there
 * is none) — creating a curve never blanks the solids.
 */
export type WorkbenchSceneKind =
  | "empty"
  | "plate"
  | "extrude"
  | "primitive"
  | "topologyCut"
  | "faceOp"
  | "revolve"
  | "sweep"
  | "loft"
  | "helix"
  | "thread"
  | "boolean"
  | "moveBody"
  | "rib"
  | "scale"
  | "thicken"
  | "split"
  | "patternFeature"
  | "patternPath"
  | "mirror"
  | "duplicate"
  | "hole"
  | "curves"
  | "sheet";

/**
 * The structured outcome of a feature-form submission: the domain's refusal
 * verbatim, or success (the transaction committed and the scene switched).
 */
export type FeatureFormOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** The active scene feature's worker refusal — the timeline's verdict seam:
 *  the document-data executor judges document inputs alone and cannot know
 *  a kernel declined an operation, so the session's structured refusal
 *  (Phase 38: Manifold's `kernel/unsupported-operation` for sweep/loft)
 *  rides here and the timeline joins it into the feature's status. */
export interface SceneFeatureFailure {
  /** The refused dispatch's output body id (resolved at join time). */
  readonly bodyId: string;
  /** The verbatim error-surface text (the chip title can't contradict it). */
  readonly text: string;
}

/** Everything the composed workbench pages render from. */
export interface WorkbenchEngine {
  /** The page-level mode: the model workspace or the sketch editor. */
  readonly mode: WorkbenchMode;
  readonly setMode: (mode: WorkbenchMode) => void;
  /** The store (for the command log and the projection push reads). */
  readonly store: ReturnType<typeof useCadStore>;
  readonly documentApi: ReturnType<typeof useCadDocument>;
  readonly selectionApi: ReturnType<typeof useCadSelection>;
  readonly toolsApi: ReturnType<typeof useCadTools>;
  readonly historyApi: ReturnType<typeof useCadHistory>;
  /** The applied render state, or `null` before the first settle. */
  readonly applied: AppliedRenderState | null;
  /**
   * Queries the visible document scene's per-body topology snapshots ON
   * DEMAND (the agent plane's edge/face inventory) — the render pass does
   * no topology work for it. `null` before a document scene settled or
   * without a booted session.
   */
  readonly documentTopology: () => Promise<DocumentTopologyInventory | null>;
  /** The settled render-frame count (the scene's frame counter). */
  readonly renderedFrames: number;
  /**
   * Counts one settled projection frame and synchronously stamps the
   * scene's settle volume (or `null` to count only — a frame that does not
   * belong to the document projection must not stamp it).
   */
  readonly noteRenderedFrame: (stampVolume: string | null) => void;
  /**
   * The sim committed-application counters (Phase 61d, law S6): every sim
   * notification from the surfaced sim worker client that the engine
   * ACTUALLY applied — the counter family behind the `data-sim-*`
   * attributes e2e awaits instead of timeouts. Frozen at its boot zeros
   * while no sim client rides the surface; a notification that arrives
   * but does not apply (a gapped chunk, a retrograde step) moves nothing.
   */
  readonly simApplied: SimAppliedCounters;
  /** The suppressed feature set (authoring data, page-level). */
  readonly suppressed: ReadonlySet<FeatureId>;
  /** The rollback marker, or `null`. */
  readonly rollback: FeatureRollbackPoint | null;
  readonly setRollback: (rollback: FeatureRollbackPoint | null) => void;
  /** Toggles one feature's suppression (the timeline chip's action). */
  readonly toggleSuppressed: (id: FeatureId) => void;
  /**
   * Replaces the whole suppressed set (the reopen path's bulk restore —
   * the persisted set rides the native envelope's `suppressedFeatures`
   * field through the bridge, and a field-free payload restores an empty
   * set).
   */
  readonly setSuppressed: (next: ReadonlySet<FeatureId>) => void;
  /** The threaded loop's durable state map (tree/timeline statuses). */
  readonly regenerationStates: RegenerationStateMap | null;
  /** The joined timeline entries, or `null` before the first run. */
  readonly timeline: readonly FeatureTimelineEntry[] | null;
  /** The last run's executed sequence (the timeline strip's prop). */
  readonly executed: readonly FeatureId[];
  /** The last derivation failure, or `null`. */
  readonly regenerationIssue: string | null;
  /** The document's last extrude feature (the next hole's base). */
  readonly holeBase: ReturnType<typeof holeBaseFeatureOf>;
  /** The document's stored hole diameter, or `null`. */
  readonly storedHole: number | null;
  /** The active scene kind the dispatch effect follows. */
  readonly activeScene: WorkbenchSceneKind;
  /**
   * Switches the active scene kind. A host whose authoring actions can
   * INVALIDATE the active scene (e.g. a feature removal that leaves the
   * scene request unresolved) falls back honestly: point the dispatch at
   * the plate scene rather than leave stale pixels up.
   */
  readonly setActiveScene: (scene: WorkbenchSceneKind) => void;
  /** The face-anchor surface JSON of the applied projection. */
  readonly faceAnchors: string;
  /** The measure tool's point-pair completion text, or `null`. */
  readonly measureText: string | null;
  /** The Phase 27 inspection readouts (see the inspection modules). */
  readonly boundsState: ReturnType<typeof boundsReadout>;
  readonly referenceDistance: ReturnType<typeof distanceReadout>;
  readonly radiusState: ReturnType<typeof radiusReadout>;
  readonly massPropertiesState: ReturnType<typeof massPropertiesReadout>;
  /** The Phase 46 section display state and its readout (see the module docs). */
  readonly sectionClipped: boolean;
  readonly sectionViewMode: boolean;
  readonly toggleSectionClipped: () => void;
  readonly toggleSectionViewMode: () => void;
  readonly sectionState: ReturnType<typeof sectionInspectionReadout>;
  /** The machine timeline JSON (rollback, entries, executed). */
  readonly timelineJson: string;
  /** The configurations machine surface (rows, deltas, active id), canonical JSON. */
  readonly configurationsJson: string;
  /** The active configuration row's id, or `null` for the base document. */
  readonly activeConfigurationId: ConfigurationId | null;
  /** The last configuration action's structured refusal, surfaced verbatim. */
  readonly configurationNotice: string | null;
  /** Applies a configuration row (`null` returns to the base document). */
  readonly applyConfiguration: (
    configurationId: ConfigurationId | null,
  ) => void;
  /** Creates a row capturing the current parameter values as overrides. */
  readonly createConfiguration: (name: string) => void;
  /** Deletes a configuration row by id. */
  readonly deleteConfiguration: (configurationId: ConfigurationId) => void;
  /** The deterministic parameter-table CSV of the current document. */
  readonly exportParameterTableCsv: () => string;
  /** Imports CSV text as parameter-table edits (one transaction). */
  readonly importParameterTableCsv: (text: string) => void;
  /**
   * The extrude create action (the sketch → solid UX bridge). Returns the
   * commit's structured outcome: a refused transaction surfaces its code
   * and message through the sketch machine's extrude outcome instead of
   * dying silently beside a "resolved" stamp.
   */
  readonly handleExtrude: (
    submission: SketchExtrudeSubmission,
  ) => FeatureFormOutcome;
  /** The revolve create action (the sketch → solid UX bridge). */
  readonly handleRevolve: (submission: SketchRevolveSubmission) => void;
  /** The hole create action (parameter-panel-driven defaults). */
  readonly handleHole: () => void;
  /**
   * The Phase 42 structured hole create action (the hole dialog's engine
   * side): validates the submission (the shared authoring battery), then
   * commits the type-directed parameter list, the output body, and the
   * `hole` feature — with a positions sketch and/or a datum axis input —
   * in ONE atomic transaction. A refusal commits nothing and surfaces
   * verbatim in the dialog's error region.
   */
  readonly handleStructuredHole: (
    submission: StructuredHoleSubmission,
  ) => FeatureFormOutcome;
  /**
   * The Phase 38 save-sketch action: commits the CURRENT sketch as a
   * STANDALONE document sketch record (no feature) — the sketch pool the
   * sweep and loft forms pick from. Exits to the model workspace.
   */
  readonly handleSaveSketch: (submission: { readonly sketch: unknown }) => void;
  /**
   * The Phase 38 sweep create action: validates the picked profile + path
   * sketches through the action-time battery, then commits the sweep
   * feature in one atomic transaction and switches the scene. A refusal
   * commits nothing and returns the structured outcome for the form.
   */
  readonly handleSweep: (
    profileSketchId: string,
    pathSketchId: string,
  ) => FeatureFormOutcome;
  /**
   * The Phase 38 loft create action: validates the picked ordered sections
   * (shared frame, strictly increasing stations), then commits the station
   * parameters and the loft feature in one atomic transaction. A refusal
   * commits nothing and returns the structured outcome for the form.
   */
  readonly handleLoft: (
    sections: readonly LoftSectionChoice[],
  ) => FeatureFormOutcome;
  /**
   * The Phase 49 surface tab's authoring actions: each commits its
   * parameters, the output body, and the bridge surface feature kind in
   * one atomic transaction (the loft action's pattern). A refusal commits
   * nothing and returns the structured outcome for the form.
   */
  readonly handleCreateSheet: (submission: {
    readonly datumId: DatumId;
    readonly uMinMm: FeatureNumberValue;
    readonly uMaxMm: FeatureNumberValue;
    readonly vMinMm: FeatureNumberValue;
    readonly vMaxMm: FeatureNumberValue;
  }) => FeatureFormOutcome;
  readonly handleTrimSurface: (submission: {
    readonly sheetId: BodyId;
    readonly toolId: BodyId;
    readonly keepInside: 0 | 1;
  }) => FeatureFormOutcome;
  readonly handleThickenSurface: (submission: {
    readonly sheetId: BodyId;
    readonly thicknessMm: FeatureNumberValue;
    readonly side: 1 | -1;
  }) => FeatureFormOutcome;
  readonly handleKnitSurface: (submission: {
    readonly sheetIds: readonly BodyId[];
    readonly toleranceMm: FeatureNumberValue;
  }) => FeatureFormOutcome;
  readonly handleOffsetSurface: (submission: {
    readonly sheetId: BodyId;
    readonly distanceMm: FeatureNumberValue;
  }) => FeatureFormOutcome;
  /**
   * The Phase 40 helix create action: validates the picked meridian sketch
   * and spine numbers through the action-time battery, then commits the
   * spine parameters and the helix feature in one atomic transaction and
   * switches the scene. A refusal commits nothing and returns the
   * structured outcome for the form.
   */
  readonly handleHelix: (
    sketchId: string,
    authoring: {
      readonly radiusMm: FeatureNumberValue;
      readonly pitchMm: FeatureNumberValue;
      readonly turns: FeatureNumberValue;
      readonly handedness: 1 | -1;
      readonly startAngleRad: FeatureNumberValue;
      readonly taperMm: FeatureNumberValue;
    },
    datumAxisId: string | null,
  ) => FeatureFormOutcome;
  /**
   * The Phase 40 thread create action: validates the ISO specification
   * numbers, then commits the thread parameters and the thread feature
   * (targeting the document's last extrude) in one atomic transaction.
   * A refusal commits nothing and returns the structured outcome.
   */
  readonly handleThread: (
    specification: ThreadCutInputRef,
  ) => FeatureFormOutcome;
  /**
   * The Phase 41 draft-extrude create action: validates the numbers,
   * resolves the picked sketch through the profile seam, then commits the
   * distance and taper parameters and the THREE-INPUT extrude feature in
   * one atomic transaction. A refusal commits nothing.
   */
  readonly handleDraft: (specification: {
    readonly sketchId: string;
    readonly distanceMm: FeatureNumberValue;
    readonly taperDeg: FeatureNumberValue;
  }) => FeatureFormOutcome;
  /**
   * The Phase 41 rib create action: validates the thickness, then commits
   * the rib parameter and the rib feature (the picked cross-section sketch,
   * targeting the document's last extrude) in one atomic transaction. A
   * refusal commits nothing.
   */
  readonly handleRib: (specification: {
    readonly sketchId: string;
    readonly thicknessMm: FeatureNumberValue;
  }) => FeatureFormOutcome;
  /**
   * The Phase 41 scale create action: validates the factor, then commits
   * the scale parameter and the scale feature (targeting the document's
   * last extrude) in one atomic transaction. A refusal commits nothing.
   */
  readonly handleScale: (specification: ScaleInputRef) => FeatureFormOutcome;
  /**
   * The Phase 41 thicken create action: validates the wall thickness,
   * then commits the thicken parameter and the thicken feature (targeting
   * the document's last extrude) in one atomic transaction. A refusal
   * commits nothing.
   */
  readonly handleThicken: (
    specification: ThickenInputRef,
  ) => FeatureFormOutcome;
  /**
   * The Phase 41 split create action: commits the side parameter and the
   * split feature (the picked datum plane, targeting the document's last
   * extrude) in one atomic transaction. A refusal commits nothing.
   */
  readonly handleSplit: (specification: {
    readonly datumPlaneId: string;
    readonly side: 1 | -1;
  }) => FeatureFormOutcome;
  /**
   * The Phase 43 pattern create action (the pattern editor's submission
   * seam): validates the legs and skip list through the action-time
   * battery, then commits each leg's three parameters, each skip's
   * ordinal parameter, and the patternFeature feature (targeting the
   * document's last extrude) in one atomic transaction. A refusal
   * commits nothing.
   */
  readonly handlePattern: (specification: {
    readonly legs: readonly {
      readonly directionDeg: number;
      readonly count: number;
      readonly spacingMm: number;
    }[];
    readonly skips: readonly number[];
  }) => FeatureFormOutcome;
  /**
   * The Phase 43 path-pattern create action: validates the numbers and
   * resolves the picked path sketch through the same path seam the
   * executor bridge rides, then commits the count/spacing/orientation
   * parameters and the patternPath feature in one atomic transaction. A
   * refusal commits nothing.
   */
  readonly handlePatternPath: (specification: {
    readonly sketchId: string;
    readonly count: number;
    readonly spacingMm: number;
    readonly orientation: number;
  }) => FeatureFormOutcome;
  /**
   * The Phase 43 mirror create action: validates the merge option, then
   * commits the merge parameter and the mirror feature (the picked datum
   * plane, targeting the document's last extrude) in one atomic
   * transaction. A refusal commits nothing.
   */
  readonly handleMirror: (specification: {
    readonly datumPlaneId: string;
    readonly merge: number;
  }) => FeatureFormOutcome;
  /**
   * The Phase 44 boolean create action: commits the boolean feature (the
   * EXISTING union/subtract/intersect bridge kind over the operands'
   * producing features) — and, when the tools are consumed, the tool
   * bodies' visibility flags — in one atomic transaction. A refusal
   * commits nothing.
   */
  readonly handleBoolean: (specification: {
    readonly operation: BooleanOperation;
    readonly targetBodyId: string;
    readonly toolBodyIds: readonly string[];
    readonly keepToolBodies: boolean;
  }) => FeatureFormOutcome;
  /**
   * The primitive create action (box / sphere / cylinder / cone): commits
   * the dimension parameters, the output body, and the primitive feature
   * — plus, for a non-zero placement, the move-layout `translate` over it
   * — in ONE atomic transaction (`primitiveCreateCommands`). Primitives
   * consume nothing, so the verb needs no prior geometry. A refusal
   * commits nothing.
   */
  readonly handlePrimitive: (
    submission: PrimitiveSubmission,
  ) => FeatureFormOutcome;
  /**
   * The fillet / chamfer / shell create action (the chain workbench's
   * pick surface on the complete bench): mints one persistent reference
   * per picked snapshot ordinal on the snapshot the picks address, then
   * commits the size parameter, the reference records, the output body,
   * and the feature in the canonical bridge layout in ONE atomic
   * transaction (`topologyCutCreateCommands`). A refusal commits nothing.
   */
  readonly handleTopologyCut: (
    submission: TopologyCutSubmission,
  ) => FeatureFormOutcome;
  /**
   * The moveFace / deleteFace / replaceFace create action (the topology
   * cuts' pick surface with ONE face picked): mints the persistent face
   * reference on the snapshot the pick addresses, then commits the kind's
   * parameters, the reference record, the output body, and the feature in
   * the canonical bridge layout in ONE atomic transaction
   * (`faceOpCreateCommands`). A refusal commits nothing.
   */
  readonly handleFaceOp: (submission: FaceOpSubmission) => FeatureFormOutcome;
  /**
   * The Phase 44 move-body create action: commits the translate
   * parameters and the translate feature (the existing kind, grown with
   * the optional rotation pair) targeting the document's last extrude in
   * one atomic transaction. A refusal commits nothing.
   */
  readonly handleMoveBody: (specification: {
    readonly offsetMm: readonly [number, number, number];
    readonly rotation: {
      readonly axis: 1 | 2 | 3;
      readonly angleDeg: number;
    } | null;
  }) => FeatureFormOutcome;
  /**
   * The Phase 60 duplicate create action: commits the transform parameters
   * (dx/dy/dz/axis/angle/count — literals auto-created, `$name` values
   * riding the existing parameters, `-$name` the negated auto-parameter
   * expression) and the `duplicate` feature — the ONE multi-output kind,
   * one output body PER COPY — in one atomic transaction over the picked
   * computable body. The source body remains unconsumed. A refusal
   * commits nothing.
   */
  readonly handleDuplicate: (
    specification: DuplicateSubmission,
  ) => FeatureFormOutcome;
  /**
   * The Phase 44 body-management actions: rename, visibility, and
   * isolation — each one `body.update` command in its own transaction.
   */
  readonly handleBodyRename: (
    bodyId: string,
    name: string,
  ) => FeatureFormOutcome;
  readonly handleBodyAppearance: (
    bodyId: string,
    presetId: string | null,
  ) => FeatureFormOutcome;
  readonly handleBodyVisibility: (
    bodyId: string,
    visible: boolean,
  ) => FeatureFormOutcome;
  readonly handleBodyIsolate: (
    bodyId: string,
    isolated: boolean,
  ) => FeatureFormOutcome;
  /**
   * The Phase 39 sketch-on-face action: resolves the picked scene face into
   * a datum plane record (the persistent anchor) plus the face workplane,
   * commits the datum in one atomic transaction, and enters the sketch mode
   * booted on that workplane. A structured refusal (curved face, unsettled
   * scene, refused transaction) changes nothing and carries the message for
   * the caller's status surface.
   */
  readonly handleSketchOnFace: (reference: {
    readonly kind: "face";
    readonly bodyId: string;
    readonly faceIndex: number;
  }) =>
    { readonly ok: true } | { readonly ok: false; readonly message: string };
  /**
   * The Phase 39 datum creation action (the Formedible form's submission
   * seam): validates the payload through the datum module's parser, then
   * commits the datum.create command. A refusal commits nothing.
   */
  readonly handleCreateDatum: (
    payload: Record<string, unknown>,
  ) => FeatureFormOutcome;
  /**
   * The workplane the CURRENT sketch session boots on — the datum plane's
   * frame in sketch-on-face mode, `null` in the ordinary (XY) flow.
   */
  readonly sketchBootWorkplane: Workplane | null;
  /**
   * The document's datum records with their session-resolved planes, as
   * canonical JSON for the machine surface (empty array when none).
   */
  readonly datumsJson: string;
  /**
   * The Phase 47 curve creation action (the Formedible form's submission
   * seam): builds the payload through the curve module's authoring
   * validators, then commits the curve.create command and switches the
   * scene to the curves surface. A refusal commits nothing.
   */
  readonly handleCreateCurve: (authoring: CurveAuthoring) => FeatureFormOutcome;
  /**
   * The document's curve records with their kind and deterministic scene
   * segment count, as canonical JSON for the machine surface (empty array
   * when none).
   */
  readonly curvesJson: string;
  /**
   * Reseeds the per-mount authoring id counters from the LIVE document
   * (the review fix for the whole-document adoption door): scans the
   * session's engine-convention ids and advances every counter past the
   * maximum occurrence in use. A host that swaps a whole document into
   * this engine (`store.replaceSession` — the TSX import path, a document
   * open) calls this right after the swap, so the next create action never
   * re-mints an id the adopted document already registers — the exporter
   * emits those ids explicitly, so every export round-trip would collide.
   */
  readonly reseedAuthoringCounters: () => void;
}
