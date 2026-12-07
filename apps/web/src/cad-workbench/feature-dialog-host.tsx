/**
 * The complete workbench's feature dialog host (Phase 38 grown to the
 * full verb set): the ONE kind-switched modal dialog hosting every
 * feature form, plus the Phase 44 body rename dialog — carved verbatim
 * from the complete workbench composition.
 *
 * ## Mount-if-open SSR discipline (LOAD-BEARING — read before touching)
 *
 * Both dialogs MOUNT ONLY WHEN OPEN — the io dialogs' `if (!open) return
 * null` discipline (see `cad-io-dialog.tsx`): a closed Base UI dialog
 * renders nothing, so its Root never enters the server-rendered tree.
 * That discipline is load-bearing: the dialog opens only from a client
 * interaction, and a server-mounted `Dialog.Root` (even closed) breaks
 * the route's SSR — Base UI's store-batching hooks ride the
 * `use-sync-external-store` shim, whose CJS factory re-requires
 * `react` at runtime (a second React instance beside the bundled one
 * the SSR renderer drives) → "Invalid hook call" → the whole route
 * degrades to the client-only shell. (The bundler-level cure has since
 * landed: vite.config.ts aliases the shim subpaths onto the single
 * bundled React, so a stray server-mounted Root no longer explodes —
 * the discipline stands regardless: a closed dialog has nothing to
 * render server-side.) The composition mounts this host only while its
 * kind is non-null; keep it that way.
 *
 * ## The submission seam
 *
 * Every pre-carve `submit*` wrapper had the SAME body — run the engine
 * handler, surface the structured refusal, close on success — so the
 * wrappers dissolved into ONE closure factory in the composition
 * (`submitFeatureForm`) fed by this host's `onSubmit`: each form's
 * submit prop reports its kind and payload as one
 * {@link FeatureDialogSubmission}, and {@link runFeatureDialogSubmission}
 * (pure, below) maps it onto the engine handler. Only the four
 * sheet-id-carrying surface payloads adapt on the way in
 * (`createBodyId`), exactly as their wrappers did.
 */

import type { ReactElement } from "react";
import { createBodyId } from "@slopcad/cad-core";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@slopcad/ui/components/dialog";
import type { FeatureFormOutcome } from "./engine/engine-types";
import type { WorkbenchEngine } from "./workbench-engine";
import type { CurveAuthoring } from "./curves";
import type { LoftSectionChoice } from "./loft";
import type { PrimitiveKind, PrimitiveSubmission } from "./primitive";
import type { FaceOpKind } from "./face-op-pick";
import type { TopologyCutKind } from "./topology-pick";

import { isPrimitiveKind } from "./primitive";
import {
  CAD_FEATURE_FORM_LABELS,
  CURVE_FORM_LABELS,
  CurveFeatureForm,
  DATUM_FORM_LABELS,
  DatumFeatureForm,
  DraftFeatureForm,
  HelixFeatureForm,
  HoleFeatureForm,
  MirrorFeatureForm,
  PatternFeatureForm,
  PatternPathFeatureForm,
  RibFeatureForm,
  ScaleFeatureForm,
  SplitFeatureForm,
  BooleanFeatureForm,
  MoveBodyFeatureForm,
  PrimitiveFeatureForm,
  primitiveFormTitle,
  DuplicateFeatureForm,
  BodyRenameForm,
  ThreadFeatureForm,
  ThickenFeatureForm,
  CreateSheetForm,
  KnitSurfaceForm,
  OffsetSurfaceForm,
  LoftFeatureForm,
  ThickenSurfaceForm,
  TrimSurfaceForm,
  SweepFeatureForm,
  type CadFeatureBodyOption,
  type CadFeatureDatumOption,
  type CadFeatureSketchOption,
  type HoleFormValues,
} from "./feature-forms";

/**
 * Every dialog kind the feature-dialog state can hold: the modal verbs
 * plus the four pick verbs (fillet/chamfer/shell and the face ops),
 * which host the NON-MODAL pick panel instead of this dialog.
 */
export type FeatureDialogKind =
  | "surface-create"
  | "surface-trim"
  | "surface-thicken"
  | "surface-knit"
  | "surface-offset"
  | "sweep"
  | "loft"
  | "helix"
  | "thread"
  | "draft"
  | "rib"
  | "scale"
  | "thicken"
  | "split"
  | "hole"
  | "pattern"
  | "patternPath"
  | "mirror"
  | "datum"
  | "curve"
  | "boolean"
  | "moveBody"
  | "duplicate"
  | PrimitiveKind
  | TopologyCutKind
  | FaceOpKind;

/**
 * The kinds this modal dialog hosts: every dialog kind EXCEPT the pick
 * verbs (a pick verb opens the non-modal topology pick panel, and the
 * composition never mounts this host for one).
 */
export type FeatureModalKind = Exclude<
  FeatureDialogKind,
  TopologyCutKind | FaceOpKind
>;

/**
 * The modal's headings, one per hosted kind — the old kind→title ternary
 * chain as one map. The pick verbs have no entry: they never mount the
 * modal, and inventing headings for them would be new (unreachable)
 * surface text.
 */
const FEATURE_DIALOG_TITLES: Readonly<Record<FeatureModalKind, string>> = {
  "surface-create": "Create base sheet",
  "surface-trim": "Trim sheet",
  "surface-thicken": "Thicken sheet",
  "surface-knit": "Knit sheets",
  "surface-offset": "Offset sheet",
  sweep: CAD_FEATURE_FORM_LABELS.sweepTitle,
  loft: CAD_FEATURE_FORM_LABELS.loftTitle,
  helix: CAD_FEATURE_FORM_LABELS.helixTitle,
  thread: CAD_FEATURE_FORM_LABELS.threadTitle,
  draft: CAD_FEATURE_FORM_LABELS.draftTitle,
  rib: CAD_FEATURE_FORM_LABELS.ribTitle,
  scale: CAD_FEATURE_FORM_LABELS.scaleTitle,
  thicken: CAD_FEATURE_FORM_LABELS.thickenTitle,
  split: CAD_FEATURE_FORM_LABELS.splitTitle,
  hole: CAD_FEATURE_FORM_LABELS.holeTitle,
  pattern: CAD_FEATURE_FORM_LABELS.patternTitle,
  patternPath: CAD_FEATURE_FORM_LABELS.patternPathTitle,
  mirror: CAD_FEATURE_FORM_LABELS.mirrorTitle,
  boolean: CAD_FEATURE_FORM_LABELS.booleanTitle,
  moveBody: CAD_FEATURE_FORM_LABELS.moveBodyTitle,
  box: primitiveFormTitle("box"),
  sphere: primitiveFormTitle("sphere"),
  cylinder: primitiveFormTitle("cylinder"),
  cone: primitiveFormTitle("cone"),
  duplicate: CAD_FEATURE_FORM_LABELS.duplicateTitle,
  curve: CURVE_FORM_LABELS.title,
  datum: DATUM_FORM_LABELS.title,
};

/** The modal's hint lines, one per hosted kind (the titles' map twin). */
const FEATURE_DIALOG_HINTS: Readonly<Record<FeatureModalKind, string>> = {
  "surface-create":
    "Bind an untrimmed plane patch to a datum plane: the base sheet the surface operations reshape.",
  "surface-trim":
    "Trim one sheet by another: keep or cut the tool's region (the surfaceOps family).",
  "surface-thicken":
    "Thicken a sheet into a solid: a wall on the picked side of the surface.",
  "surface-knit":
    "Sew two or more sheets along their shared edges; a boundary-consistent knit closes into a solid.",
  "surface-offset":
    "Move the sheet's surface along its normals by a signed distance, keeping it open.",
  sweep: CAD_FEATURE_FORM_LABELS.sweepHint,
  loft: CAD_FEATURE_FORM_LABELS.loftHint,
  helix: CAD_FEATURE_FORM_LABELS.helixHint,
  thread: CAD_FEATURE_FORM_LABELS.threadHint,
  // `draft` has NO case in the pre-carve hint ternary — it fell through
  // every check to the datum else, so the DATUM hint is the byte-identical
  // rendering (a pre-existing quirk preserved, not fixed, by this carve).
  draft: DATUM_FORM_LABELS.hint,
  rib: CAD_FEATURE_FORM_LABELS.ribHint,
  scale: CAD_FEATURE_FORM_LABELS.scaleHint,
  thicken: CAD_FEATURE_FORM_LABELS.thickenHint,
  split: CAD_FEATURE_FORM_LABELS.splitHint,
  hole: CAD_FEATURE_FORM_LABELS.holeHint,
  pattern: CAD_FEATURE_FORM_LABELS.patternHint,
  patternPath: CAD_FEATURE_FORM_LABELS.patternPathHint,
  mirror: CAD_FEATURE_FORM_LABELS.mirrorHint,
  boolean: CAD_FEATURE_FORM_LABELS.booleanHint,
  moveBody: CAD_FEATURE_FORM_LABELS.moveBodyHint,
  box: CAD_FEATURE_FORM_LABELS.primitiveHint,
  sphere: CAD_FEATURE_FORM_LABELS.primitiveHint,
  cylinder: CAD_FEATURE_FORM_LABELS.primitiveHint,
  cone: CAD_FEATURE_FORM_LABELS.primitiveHint,
  duplicate: CAD_FEATURE_FORM_LABELS.duplicateHint,
  curve: CURVE_FORM_LABELS.hint,
  datum: DATUM_FORM_LABELS.hint,
};

/**
 * One form submission: the dialog kind and its form's raw payload (the
 * payload type each pre-carve `submit*` wrapper accepted, verbatim).
 */
export type FeatureDialogSubmission =
  | {
      readonly kind: "surface-create";
      readonly payload: Parameters<WorkbenchEngine["handleCreateSheet"]>[0];
    }
  | {
      readonly kind: "surface-trim";
      readonly payload: {
        readonly sheetId: string;
        readonly toolId: string;
        readonly keepInside: 0 | 1;
      };
    }
  | {
      readonly kind: "surface-thicken";
      readonly payload: {
        readonly sheetId: string;
        readonly thicknessMm: number | string;
        readonly side: 1 | -1;
      };
    }
  | {
      readonly kind: "surface-knit";
      readonly payload: {
        readonly sheetIds: readonly string[];
        readonly toleranceMm: number | string;
      };
    }
  | {
      readonly kind: "surface-offset";
      readonly payload: {
        readonly sheetId: string;
        readonly distanceMm: number | string;
      };
    }
  | {
      readonly kind: "sweep";
      readonly payload: { readonly profileId: string; readonly pathId: string };
    }
  | { readonly kind: "loft"; readonly payload: readonly LoftSectionChoice[] }
  | {
      readonly kind: "helix";
      readonly payload: Parameters<WorkbenchEngine["handleHelix"]>;
    }
  | {
      readonly kind: "thread";
      readonly payload: Parameters<WorkbenchEngine["handleThread"]>[0];
    }
  | {
      readonly kind: "draft";
      readonly payload: Parameters<WorkbenchEngine["handleDraft"]>[0];
    }
  | {
      readonly kind: "rib";
      readonly payload: Parameters<WorkbenchEngine["handleRib"]>[0];
    }
  | {
      readonly kind: "scale";
      readonly payload: Parameters<WorkbenchEngine["handleScale"]>[0];
    }
  | {
      readonly kind: "thicken";
      readonly payload: Parameters<WorkbenchEngine["handleThicken"]>[0];
    }
  | {
      readonly kind: "split";
      readonly payload: {
        readonly datumPlaneId: string;
        readonly side: 1 | -1;
      };
    }
  | {
      readonly kind: "hole";
      readonly payload: Parameters<WorkbenchEngine["handleStructuredHole"]>[0];
    }
  | {
      readonly kind: "pattern";
      readonly payload: {
        readonly legs: readonly {
          readonly directionDeg: number;
          readonly count: number;
          readonly spacingMm: number;
        }[];
        readonly skips: readonly number[];
      };
    }
  | {
      readonly kind: "patternPath";
      readonly payload: {
        readonly sketchId: string;
        readonly count: number;
        readonly spacingMm: number;
        readonly orientation: number;
      };
    }
  | {
      readonly kind: "mirror";
      readonly payload: {
        readonly datumPlaneId: string;
        readonly merge: number;
      };
    }
  | {
      readonly kind: "boolean";
      readonly payload: {
        readonly operation: "union" | "subtract" | "intersect";
        readonly targetBodyId: string;
        readonly toolBodyIds: readonly string[];
        readonly keepToolBodies: boolean;
      };
    }
  | {
      readonly kind: "moveBody";
      readonly payload: {
        readonly offsetMm: readonly [number, number, number];
        readonly rotation: {
          readonly axis: 1 | 2 | 3;
          readonly angleDeg: number;
        } | null;
      };
    }
  | { readonly kind: "box"; readonly payload: PrimitiveSubmission }
  | { readonly kind: "sphere"; readonly payload: PrimitiveSubmission }
  | { readonly kind: "cylinder"; readonly payload: PrimitiveSubmission }
  | { readonly kind: "cone"; readonly payload: PrimitiveSubmission }
  | {
      readonly kind: "duplicate";
      readonly payload: Parameters<WorkbenchEngine["handleDuplicate"]>[0];
    }
  | { readonly kind: "curve"; readonly payload: CurveAuthoring }
  | { readonly kind: "datum"; readonly payload: Record<string, unknown> };

/** The engine handlers the submissions dispatch onto (the pick verbs'
 * handlers stay with the pick panel, not this dialog). */
export type FeatureDialogHandlers = Pick<
  WorkbenchEngine,
  | "handleCreateSheet"
  | "handleTrimSurface"
  | "handleThickenSurface"
  | "handleKnitSurface"
  | "handleOffsetSurface"
  | "handleSweep"
  | "handleLoft"
  | "handleHelix"
  | "handleThread"
  | "handleDraft"
  | "handleRib"
  | "handleScale"
  | "handleThicken"
  | "handleSplit"
  | "handleStructuredHole"
  | "handlePattern"
  | "handlePatternPath"
  | "handleMirror"
  | "handleBoolean"
  | "handleMoveBody"
  | "handlePrimitive"
  | "handleDuplicate"
  | "handleCreateCurve"
  | "handleCreateDatum"
>;

/**
 * Runs one submission onto the handlers — every pre-carve `submit*`
 * wrapper's handler call, pure: the four sheet-id-carrying surface
 * payloads mint their {@link createBodyId}s on the way in, exactly as
 * their wrappers did.
 */
export function runFeatureDialogSubmission(
  handlers: FeatureDialogHandlers,
  submission: FeatureDialogSubmission,
): FeatureFormOutcome {
  switch (submission.kind) {
    case "surface-create":
      return handlers.handleCreateSheet(submission.payload);
    case "surface-trim":
      return handlers.handleTrimSurface({
        ...submission.payload,
        sheetId: createBodyId(submission.payload.sheetId),
        toolId: createBodyId(submission.payload.toolId),
      });
    case "surface-thicken":
      return handlers.handleThickenSurface({
        ...submission.payload,
        sheetId: createBodyId(submission.payload.sheetId),
      });
    case "surface-knit":
      return handlers.handleKnitSurface({
        ...submission.payload,
        sheetIds: submission.payload.sheetIds.map((sheetId) =>
          createBodyId(sheetId),
        ),
      });
    case "surface-offset":
      return handlers.handleOffsetSurface({
        ...submission.payload,
        sheetId: createBodyId(submission.payload.sheetId),
      });
    case "sweep":
      return handlers.handleSweep(
        submission.payload.profileId,
        submission.payload.pathId,
      );
    case "loft":
      return handlers.handleLoft(submission.payload);
    case "helix":
      return handlers.handleHelix(...submission.payload);
    case "thread":
      return handlers.handleThread(submission.payload);
    case "draft":
      return handlers.handleDraft(submission.payload);
    case "rib":
      return handlers.handleRib(submission.payload);
    case "scale":
      return handlers.handleScale(submission.payload);
    case "thicken":
      return handlers.handleThicken(submission.payload);
    case "split":
      return handlers.handleSplit(submission.payload);
    case "hole":
      return handlers.handleStructuredHole(submission.payload);
    case "pattern":
      return handlers.handlePattern(submission.payload);
    case "patternPath":
      return handlers.handlePatternPath(submission.payload);
    case "mirror":
      return handlers.handleMirror(submission.payload);
    case "boolean":
      return handlers.handleBoolean(submission.payload);
    case "moveBody":
      return handlers.handleMoveBody(submission.payload);
    case "box":
    case "sphere":
    case "cylinder":
    case "cone":
      return handlers.handlePrimitive(submission.payload);
    case "duplicate":
      return handlers.handleDuplicate(submission.payload);
    case "curve":
      return handlers.handleCreateCurve(submission.payload);
    case "datum":
      return handlers.handleCreateDatum(submission.payload);
  }
}

/** What the feature dialog host mounts with. */
export interface FeatureDialogHostProps {
  /** The dialog kind to host (never a pick verb — the panel hosts those). */
  readonly kind: FeatureModalKind;
  /** The sketch pool the sweep/loft/helix/draft/rib forms pick from. */
  readonly sketches: readonly CadFeatureSketchOption[];
  /** The datum-axis pool the helix and hole forms pick from. */
  readonly datumAxes: readonly CadFeatureDatumOption[];
  /** The datum-plane pool the create-sheet, split and mirror forms read. */
  readonly datumPlanes: readonly CadFeatureDatumOption[];
  /** The live parameter names the forms' `$`-token autocomplete offers. */
  readonly parameterNames: readonly string[];
  /** The sheet-body pool the surface forms pick from. */
  readonly sheets: readonly { readonly id: string; readonly name: string }[];
  /** The computable-body pool the boolean form picks from. */
  readonly bodies: readonly CadFeatureBodyOption[];
  /** The duplicate-source pool the duplicate form picks from. */
  readonly duplicateBodies: readonly {
    readonly id: string;
    readonly name: string;
  }[];
  /** Receives the hole form's live values (the preview ghost's input —
   * the ghost renders in the composition's HUD, not here). */
  readonly onHoleValuesChange: (values: HoleFormValues) => void;
  /** The last submission's structured refusal, or `null`/success. */
  readonly outcome: FeatureFormOutcome | null;
  /** Reports one form submission (kind + payload). */
  readonly onSubmit: (submission: FeatureDialogSubmission) => void;
  /** Closes the dialog (an outside press or escape — outcome rides on). */
  readonly onClose: () => void;
}

/**
 * The Phase 38 feature dialog: one kind-switched surface hosting the
 * Formedible feature forms; a structured refusal surfaces verbatim in
 * the error region and the dialog stays open (the import dialog's
 * failure discipline). Mounts ONLY while open (see the file header).
 */
export function FeatureDialogHost({
  bodies,
  datumAxes,
  datumPlanes,
  duplicateBodies,
  kind,
  onClose,
  onHoleValuesChange,
  onSubmit,
  outcome,
  parameterNames,
  sheets,
  sketches,
}: FeatureDialogHostProps): ReactElement {
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open
    >
      <DialogContent className="sm:max-w-md" data-testid="feature-form-dialog">
        <DialogHeader>
          <DialogTitle>{FEATURE_DIALOG_TITLES[kind]}</DialogTitle>
        </DialogHeader>
        <p className="text-body ink-dim">{FEATURE_DIALOG_HINTS[kind]}</p>
        {kind === "surface-create" ? (
          <CreateSheetForm
            datums={datumPlanes}
            onCreateSheet={(submission) => {
              onSubmit({ kind: "surface-create", payload: submission });
            }}
            parameterNames={parameterNames}
          />
        ) : kind === "surface-trim" ? (
          <TrimSurfaceForm
            sheets={sheets}
            onTrim={(submission) => {
              onSubmit({ kind: "surface-trim", payload: submission });
            }}
          />
        ) : kind === "surface-thicken" ? (
          <ThickenSurfaceForm
            sheets={sheets}
            onThickenSurface={(submission) => {
              onSubmit({ kind: "surface-thicken", payload: submission });
            }}
            parameterNames={parameterNames}
          />
        ) : kind === "surface-knit" ? (
          <KnitSurfaceForm
            sheets={sheets}
            onKnit={(submission) => {
              onSubmit({ kind: "surface-knit", payload: submission });
            }}
            parameterNames={parameterNames}
          />
        ) : kind === "surface-offset" ? (
          <OffsetSurfaceForm
            sheets={sheets}
            onOffset={(submission) => {
              onSubmit({ kind: "surface-offset", payload: submission });
            }}
            parameterNames={parameterNames}
          />
        ) : kind === "sweep" ? (
          <SweepFeatureForm
            onSweep={(profileId, pathId) => {
              onSubmit({ kind: "sweep", payload: { profileId, pathId } });
            }}
            sketches={sketches}
          />
        ) : kind === "loft" ? (
          <LoftFeatureForm
            onLoft={(sections) => {
              onSubmit({ kind: "loft", payload: sections });
            }}
            sketches={sketches}
          />
        ) : kind === "helix" ? (
          <HelixFeatureForm
            datumAxes={datumAxes}
            onHelix={(...args) => {
              onSubmit({ kind: "helix", payload: args });
            }}
            parameterNames={parameterNames}
            sketches={sketches}
          />
        ) : kind === "thread" ? (
          <ThreadFeatureForm
            onThread={(specification) => {
              onSubmit({ kind: "thread", payload: specification });
            }}
            parameterNames={parameterNames}
          />
        ) : kind === "draft" ? (
          <DraftFeatureForm
            onDraft={(specification) => {
              onSubmit({ kind: "draft", payload: specification });
            }}
            parameterNames={parameterNames}
            sketches={sketches}
          />
        ) : kind === "rib" ? (
          <RibFeatureForm
            onRib={(specification) => {
              onSubmit({ kind: "rib", payload: specification });
            }}
            parameterNames={parameterNames}
            sketches={sketches}
          />
        ) : kind === "scale" ? (
          <ScaleFeatureForm
            onScale={(specification) => {
              onSubmit({ kind: "scale", payload: specification });
            }}
            parameterNames={parameterNames}
          />
        ) : kind === "thicken" ? (
          <ThickenFeatureForm
            onThicken={(specification) => {
              onSubmit({ kind: "thicken", payload: specification });
            }}
            parameterNames={parameterNames}
          />
        ) : kind === "split" ? (
          <SplitFeatureForm
            datumPlanes={datumPlanes}
            onSplit={(specification) => {
              onSubmit({ kind: "split", payload: specification });
            }}
          />
        ) : kind === "hole" ? (
          <HoleFeatureForm
            datumAxes={datumAxes}
            onHole={(submission) => {
              onSubmit({ kind: "hole", payload: submission });
            }}
            onValuesChange={onHoleValuesChange}
            parameterNames={parameterNames}
            sketches={sketches}
          />
        ) : kind === "pattern" ? (
          <PatternFeatureForm
            onPattern={(specification) => {
              onSubmit({ kind: "pattern", payload: specification });
            }}
          />
        ) : kind === "patternPath" ? (
          <PatternPathFeatureForm
            onPatternPath={(specification) => {
              onSubmit({ kind: "patternPath", payload: specification });
            }}
            sketches={sketches}
          />
        ) : kind === "mirror" ? (
          <MirrorFeatureForm
            datumPlanes={datumPlanes}
            onMirror={(specification) => {
              onSubmit({ kind: "mirror", payload: specification });
            }}
          />
        ) : kind === "boolean" ? (
          <BooleanFeatureForm
            bodies={bodies}
            onBoolean={(specification) => {
              onSubmit({ kind: "boolean", payload: specification });
            }}
          />
        ) : kind === "moveBody" ? (
          <MoveBodyFeatureForm
            onMoveBody={(specification) => {
              onSubmit({ kind: "moveBody", payload: specification });
            }}
          />
        ) : isPrimitiveKind(kind) ? (
          <PrimitiveFeatureForm
            key={kind}
            kind={kind}
            onPrimitive={(submission) => {
              onSubmit({ kind, payload: submission });
            }}
          />
        ) : kind === "duplicate" ? (
          <DuplicateFeatureForm
            bodies={duplicateBodies}
            onDuplicate={(specification) => {
              onSubmit({ kind: "duplicate", payload: specification });
            }}
            parameterNames={parameterNames}
          />
        ) : kind === "curve" ? (
          <CurveFeatureForm
            onCreateCurve={(authoring) => {
              onSubmit({ kind: "curve", payload: authoring });
            }}
          />
        ) : (
          <DatumFeatureForm
            onCreateDatum={(payload) => {
              onSubmit({ kind: "datum", payload });
            }}
          />
        )}
        {outcome !== null && !outcome.ok ? (
          <div
            className="text-destructive border-destructive/40 rounded-sm border px-2 py-1.5 text-xs leading-4"
            data-testid="feature-form-error"
            role="alert"
          >
            {`${outcome.code}: ${outcome.message}`}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** What the body rename dialog host mounts with. */
export interface BodyRenameDialogHostProps {
  /** The body being renamed (its current name seeds the form). */
  readonly body: WorkbenchEngine["documentApi"]["document"]["bodies"][number];
  /** The last rename's structured refusal, or `null`/success. */
  readonly outcome: FeatureFormOutcome | null;
  /**
   * Runs the rename — STAYS EXPLICIT in the composition: unlike the
   * feature submissions, a successful rename closes the RENAME dialog
   * and clears the outcome region, not the feature dialog.
   */
  readonly onRename: (name: string) => void;
  /** Closes the dialog (clearing the outcome region with it). */
  readonly onClose: () => void;
}

/**
 * The Phase 44 body rename dialog: mount-if-open, the feature dialog's
 * SSR discipline verbatim (see the file header).
 */
export function BodyRenameDialogHost({
  body,
  onClose,
  onRename,
  outcome,
}: BodyRenameDialogHostProps): ReactElement {
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open
    >
      <DialogContent className="sm:max-w-sm" data-testid="body-rename-dialog">
        <DialogHeader>
          <DialogTitle>{CAD_FEATURE_FORM_LABELS.renameBodyTitle}</DialogTitle>
        </DialogHeader>
        <BodyRenameForm currentName={body.name} onRename={onRename} />
        {outcome !== null && !outcome.ok ? (
          <div
            className="text-destructive border-destructive/40 rounded-sm border px-2 py-1.5 text-xs leading-4"
            data-testid="feature-form-error"
            role="alert"
          >
            {`${outcome.code}: ${outcome.message}`}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
