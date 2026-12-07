/**
 * The viewport HUD's corner content, as element factories (the
 * `rail-slot-defaults` pattern: called during the composition's render,
 * so the per-render identity of everything they close over is exactly
 * what the inline bindings had). CENTER's HUD is host content by named
 * corner (see `CadViewportHud`); the zone owns where it sits and the
 * pointer discipline.
 *
 * - `hudProjected` — the camera-projected overlays covering the whole
 *   frame: the datum and curve overlays, the hole dialog's preview
 *   ghost, and the topology verbs' NON-MODAL pick surface (the projected
 *   anchors plus the floating pick panel).
 * - `hudTopLeft` — what the stage is showing (the import preview's
 *   truth-telling chip and its one-click way back).
 * - `hudTopRight` — what the last action has to say about itself (the
 *   sketch-on-face refusal).
 */

import type { ReactElement } from "react";
import type { RenderCamera } from "@slopcad/cad-core";
import { ToolButton } from "@slopcad/ui/components/cockpit/tool-button";
import type { WorkbenchEngine } from "./workbench-engine";
import type { FeatureFormOutcome } from "./engine/engine-types";
import type { FeatureDialogKind } from "./feature-dialog-host";
import type {
  CadFeatureDatumOption,
  CadTopologyPickSelection,
  CadTopologyPickTargetOption,
  HoleFormValues,
} from "./feature-forms";
import type { FaceOpSubmission } from "./face-op-pick";
import type {
  TopologyPicks,
  TopologyPickVerb,
  TopologyCutSubmission,
} from "./topology-pick";

import { CadCurveOverlay } from "./curve-overlay";
import { CadDatumOverlay } from "./datum-overlay";
import { CadHolePreviewGhost } from "./hole-ghost";
import {
  CadTopologyPickOverlay,
  CadTopologyPickPanel,
} from "./topology-pick-panel";

/** What the projected overlays read. */
export interface HudProjectedInput {
  /** Whether an imported-mesh preview owns the stage. */
  readonly showingPreview: boolean;
  /** The applied render state, or `null` before the first settle. */
  readonly applied: WorkbenchEngine["applied"];
  /** The live document (the overlay records and the ghost's base). */
  readonly document: WorkbenchEngine["documentApi"]["document"];
  /** The open feature dialog kind, or `null` (the hole ghost's gate). */
  readonly featureDialog: FeatureDialogKind | null;
  /** The hole dialog's LIVE values, or `null` (the ghost's input). */
  readonly holeDialogValues: HoleFormValues | null;
  /** The open topology pick verb, or `null`. */
  readonly topologyPickDialog: TopologyPickVerb | null;
  /** The offered pick targets, `null` while the query is in flight. */
  readonly topologyPickTargets: readonly CadTopologyPickTargetOption[] | null;
  /** The camera the pick anchors project through, or `null`. */
  readonly topologyPickCamera: RenderCamera | null;
  /** The viewport picks of the open topology verb, or `null`. */
  readonly topologyPicks: TopologyPicks | null;
  /** The picks resolved against the offered targets, or `null`. */
  readonly topologyPickSelection: CadTopologyPickSelection | null;
  /** The failure text of a topology query that rejected, or `null`. */
  readonly topologyPickQueryError: string | null;
  /** The datum-plane pool the replaceFace pick form picks from. */
  readonly datumPlanes: readonly CadFeatureDatumOption[];
  /** The last feature submission's outcome (the pick panel's error). */
  readonly featureOutcome: FeatureFormOutcome | null;
  /** Runs a face-op submission (the pick panel's verb). */
  readonly onFaceOp: (submission: FaceOpSubmission) => void;
  /** Runs a topology-cut submission (the pick panel's verb). */
  readonly onTopologyCut: (submission: TopologyCutSubmission) => void;
  /** Cancels the open pick dialog (closing it and clearing the error). */
  readonly onCancelPick: () => void;
}

/**
 * The camera-projected overlays: pure functions of the document and the
 * projection, never serialized, covering the whole frame.
 */
export function hudProjected({
  applied,
  datumPlanes,
  document,
  featureDialog,
  featureOutcome,
  holeDialogValues,
  onCancelPick,
  onFaceOp,
  onTopologyCut,
  showingPreview,
  topologyPickCamera,
  topologyPickDialog,
  topologyPicks,
  topologyPickQueryError,
  topologyPickSelection,
  topologyPickTargets,
}: HudProjectedInput): ReactElement | null {
  return showingPreview || applied === null ? null : (
    <>
      {document.datums.length > 0 ? (
        <CadDatumOverlay
          document={document}
          projection={applied.state.projection}
        />
      ) : null}
      {/* The Phase 47 curve overlay: the document's 3D curve records as
          camera-projected station polylines over the settled scene — the
          datum overlay's discipline. */}
      {document.curves.length > 0 ? (
        <CadCurveOverlay
          document={document}
          projection={applied.state.projection}
        />
      ) : null}
      {/* The Phase 42 hole dialog's preview ghost: the planned hole's
          footprint over the settled scene, a pure function of the
          dialog's live values — never a dispatch, never serialized. */}
      {featureDialog === "hole" && holeDialogValues !== null ? (
        <CadHolePreviewGhost
          bounds={applied.state.measurement.bounds}
          document={document}
          projection={applied.state.projection}
          values={holeDialogValues}
        />
      ) : null}
      {/* The topology verbs' NON-MODAL pick surface: the projected
          anchors over the settled scene (the canvas stays live for orbit
          and pick; the panel below carries the picks and the form). */}
      {topologyPickDialog !== null &&
      topologyPickTargets !== null &&
      topologyPickCamera !== null ? (
        <CadTopologyPickOverlay
          camera={topologyPickCamera}
          picks={topologyPicks}
          targets={topologyPickTargets}
          verb={topologyPickDialog}
        />
      ) : null}
      {topologyPickDialog !== null ? (
        <CadTopologyPickPanel
          datumPlanes={datumPlanes}
          error={
            featureOutcome !== null && !featureOutcome.ok
              ? `${featureOutcome.code}: ${featureOutcome.message}`
              : null
          }
          key={topologyPickDialog}
          onCancel={onCancelPick}
          onFaceOp={onFaceOp}
          onTopologyCut={onTopologyCut}
          queryError={topologyPickQueryError}
          selection={topologyPickSelection}
          targets={topologyPickTargets}
          verb={topologyPickDialog}
        />
      ) : null}
    </>
  );
}

/** What the import-preview chip reads. */
export interface HudTopLeftInput {
  /** Whether an imported-mesh preview owns the stage. */
  readonly showingPreview: boolean;
  /** The import preview's provenance, or `null` while it is absent. */
  readonly previewSource: string | null;
  /** Clears the preview (the viewport returns to the document). */
  readonly onClearPreview: () => void;
}

/**
 * TOP LEFT: what the stage is showing. The import preview is the one
 * state where the stage is not the document.
 */
export function hudTopLeft({
  onClearPreview,
  previewSource,
  showingPreview,
}: HudTopLeftInput): ReactElement | null {
  return !showingPreview ? null : (
    <div className="pointer-events-auto flex items-center gap-(--gap) rounded-sm border border-viewport-rule bg-viewport-scrim px-2 py-1">
      <span className="font-mono text-data text-viewport-ink-dim">
        {`preview: ${previewSource ?? ""} mesh: geometry only, not in the document`}
      </span>
      <ToolButton
        className="text-viewport-ink-dim hover:bg-viewport-rule hover:text-viewport-ink"
        data-testid="complete-clear-import"
        onClick={onClearPreview}
        size="sm"
      >
        Back to model
      </ToolButton>
    </div>
  );
}

/**
 * TOP RIGHT: what the last action has to say about itself — the
 * sketch-on-face refusal (a curved face, an unsettled scene).
 */
export function hudTopRight(
  sketchOnFaceNote: string | null,
): ReactElement | null {
  return sketchOnFaceNote === null ? null : (
    <div
      className="rounded-sm border border-destructive/40 bg-overlay px-2 py-1 text-ui text-destructive shadow-overlay"
      data-testid="sketch-on-face-note"
      role="alert"
    >
      {sketchOnFaceNote}
    </div>
  );
}
