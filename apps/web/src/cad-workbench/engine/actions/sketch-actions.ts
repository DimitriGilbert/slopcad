/**
 * The workbench engine's sketch family (Carve Batch 4): THE COHESION UNIT
 * of the action carve — the workbench mode state, the Phase 39
 * sketch-on-face anchor, the wrapped mode setter that clears it, and the
 * four sketch → solid UX bridges (extrude, sketch-on-face, revolve,
 * save-sketch). They land together and are never split: the anchor is
 * written by the sketch-on-face action, consumed and cleared by the
 * extrude, and cleared by the wrapper — three writers over one cell, one
 * module.
 *
 * Extracted verbatim from `../../workbench-engine.tsx`: the handler
 * bodies are the pre-carve closures unchanged, every free read (the
 * document surface, the live document, the applied render state, the
 * computed-face source, the counters with their `bump`, the scene switch)
 * arriving through the shared {@link WorkbenchActionContext}.
 *
 * Composition law: NO effects — two `useState` cells (the mode, the
 * anchor) and callbacks only. The pre-carve cells led the engine function,
 * but the explicit context only exists after the session boot
 * (`setActiveScene`, `computedFaces`); `../../workbench-engine.tsx`
 * therefore invokes this hook directly after the boot — the earliest
 * position where its whole context exists — and before the inspection
 * readouts (see the hook-order pinning note there).
 */

import { useState } from "react";
import {
  angle,
  createBodyId,
  createDatumId,
  createFeatureId,
  createParameterId,
  createSketchDocumentId,
  length,
  type CadDocument,
  type DatumId,
} from "@slopcad/cad-core";
import type { Workplane } from "@slopcad/cad-sketch";
import type { SceneFacePick } from "../../datum";
import type { SketchExtrudeSubmission } from "../../SketchMode";
import type { SketchRevolveSubmission } from "../../revolve";
import type { WorkbenchActionContext } from "../action-context";
import type {
  FeatureFormOutcome,
  WorkbenchEngine,
  WorkbenchMode,
} from "../engine-types";

import { computedFacePickOrdinal } from "../../extrude";
import {
  resolveSessionDatumPlane,
  sceneFacePickOfSelection,
  sessionFaceReferenceOf,
} from "../../datum";
import { EXTRUDE_DEFAULT_DEPTH_MM } from "../../SketchMode";

/** The sketch family's surface (the engine members this slice owns). */
export interface WorkbenchSketchActions {
  /** The page-level mode: the model workspace or the sketch editor. */
  readonly mode: WorkbenchEngine["mode"];
  /**
   * Switches the mode through the wrapper: exiting to the model workspace
   * drops the sketch anchor (an anchor without a sketch session behind it
   * would silently attach the NEXT sketch's extrude to a stale face).
   */
  readonly setMode: WorkbenchEngine["setMode"];
  /** The Phase 26.1 extrude create action (the sketch → solid UX bridge). */
  readonly handleExtrude: WorkbenchEngine["handleExtrude"];
  /** The Phase 39 sketch-on-face action (the anchored sketch boot). */
  readonly handleSketchOnFace: WorkbenchEngine["handleSketchOnFace"];
  /** The Phase 26.2 revolve create action (the sketch → solid UX bridge). */
  readonly handleRevolve: WorkbenchEngine["handleRevolve"];
  /** The Phase 38 save-sketch action (the standalone sketch pool). */
  readonly handleSaveSketch: WorkbenchEngine["handleSaveSketch"];
  /**
   * The workplane the CURRENT sketch session boots on — the anchored
   * datum plane's frame, `null` in the ordinary (XY) flow.
   */
  readonly sketchBootWorkplane: WorkbenchEngine["sketchBootWorkplane"];
}

/**
 * The sketch family: the mode state, the sketch-on-face anchor, the
 * wrapped mode setter, and the sketch → solid UX bridges. Every free read
 * comes from `context` — the family never reaches back into the barrel.
 */
export function useWorkbenchSketchActions({
  documentApi,
  workbenchDocument,
  applied,
  computedFaces,
  counters,
  bump,
  setActiveScene,
}: WorkbenchActionContext): WorkbenchSketchActions {
  // The workbench mode is page-level authoring state: the model workspace
  // keeps its worker session alive across switches (hidden, not unmounted).
  const [mode, setMode] = useState<WorkbenchMode>("model");

  // The Phase 39 sketch-on-face anchor: the datum record the CURRENT sketch
  // session boots on (its id commits with the extrude feature; its plane
  // booted the sketch editor). `null` in the ordinary sketch flow.
  const [sketchAnchor, setSketchAnchor] = useState<{
    readonly datumId: DatumId;
    readonly workplane: Workplane;
  } | null>(null);

  // The Phase 26.1 extrude action (the sketch → solid UX bridge): commit
  // the sketch record, the distance parameter, the output body, and the
  // extrude feature in ONE atomic transaction, then switch the scene to the
  // worker-executed extrusion and return to the model workspace. A refused
  // transaction keeps everything unchanged and returns its structured
  // outcome (the review fix for the swallowed verdict: the sketch machine's
  // extrude outcome reports the refusal instead of leaving a "resolved"
  // stamp beside a silently unchanged document). When the sketch session
  // was anchored on a datum (sketch-on-face, Phase 39), the feature ALSO
  // declares the datum as an input — the live anchor the scene re-resolves
  // on every dispatch (edit driving face — geometry follows).
  const handleExtrude = (
    submission: SketchExtrudeSubmission,
  ): FeatureFormOutcome => {
    const n = counters.extrude + 1;
    const suffix = n === 1 ? "" : String(n);
    const sketchId = createSketchDocumentId(`skd_extrude${suffix}`);
    const parameterId = createParameterId(`param_extrude_depth${suffix}`);
    const bodyId = createBodyId(`body_extrude${suffix}`);
    const featureId = createFeatureId(`feat_extrude${suffix}`);
    const datumInput =
      sketchAnchor === null
        ? []
        : [{ kind: "datum" as const, id: sketchAnchor.datumId }];
    const applied = documentApi.applyTransaction({
      commands: [
        {
          type: "sketch.create",
          id: sketchId,
          name: `extrude sketch ${String(n)}`,
          sketch: submission.sketch as unknown as Record<string, unknown>,
        },
        {
          type: "parameter.create",
          id: parameterId,
          name: `extrudeDepth${suffix}`,
          value: length(EXTRUDE_DEFAULT_DEPTH_MM),
        },
        { type: "body.create", id: bodyId, name: `pad ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "extrude",
          inputs: [
            { kind: "sketch", id: sketchId },
            { kind: "parameter", id: parameterId },
            ...datumInput,
          ],
          outputs: [bodyId],
        },
      ],
    });
    if (!applied.ok) {
      return {
        ok: false,
        code: applied.error.code,
        message: applied.error.message,
      };
    }
    bump("extrude", n);
    setActiveScene("extrude");
    // Through the wrapped setter: the extrude consumed the sketch anchor, and
    // a raw setMode would leave it alive to re-attach the NEXT sketch.
    wrappedSetMode("model");
    return { ok: true };
  };

  // The Phase 39 sketch-on-face action: resolve the picked scene face into
  // a datum plane record (the persistent anchor), commit it, then boot the
  // sketch editor on the datum's RESOLVED frame — the same frame every
  // re-derivation computes, so what the author draws is what re-drives
  // when the face moves (no anchor-vs-resolution coordinate jump). A
  // curved face (no single normal) is refused structurally — no guessed
  // plane. A face picked on a COMPUTED body (boolean cavity floor, holed
  // face, pad face, moved body) records the same-normal ordinal and
  // resolves through the settled scene's computed-face source (./extrude's
  // `sessionComputedFacesOf`) — the same planes the pick addressed.
  const handleSketchOnFace = (reference: {
    readonly kind: "face";
    readonly bodyId: string;
    readonly faceIndex: number;
  }):
    | { readonly ok: true }
    | { readonly ok: false; readonly message: string } => {
    if (applied === null) {
      return {
        ok: false,
        message: "The scene has not settled; nothing to sketch on yet.",
      };
    }
    const pick: SceneFacePick | null = sceneFacePickOfSelection(
      applied.state.projection,
      reference,
    );
    if (pick === null || pick.normal === null) {
      return {
        ok: false,
        message:
          "The picked face has no single normal (a curved or vanished face); sketch-on-face needs a planar face.",
      };
    }
    const pickedReference = sessionFaceReferenceOf(pick);
    if (pickedReference === null) {
      return {
        ok: false,
        message: "The picked face cannot anchor a datum plane.",
      };
    }
    // A COMPUTED body's reference records the same-normal ordinal — the
    // key its computed-face resolution re-derives the plane from on every
    // dispatch (the ordinal contract in ./datum). A plain extrusion's
    // reference stays ordinal-free; its caps resolution keys on the
    // normal alone, exactly as it always has.
    const faceOrdinal = computedFacePickOrdinal(
      workbenchDocument,
      applied.state.projection,
      reference,
    );
    const referencePayload =
      faceOrdinal === null
        ? pickedReference
        : { ...pickedReference, faceOrdinal };
    const n = counters.datum + 1;
    const datumId = createDatumId(`dtm_face_plane${n === 1 ? "" : String(n)}`);
    const datumName = `face plane ${String(n)}`;
    const datumPayload: Record<string, unknown> = {
      formatVersion: 1,
      datumType: "plane",
      definition: "faceOffset",
      reference: referencePayload,
      normalAtDefinition: [pick.normal[0], pick.normal[1], pick.normal[2]],
      offsetMm: 0,
    };
    // The plane resolution runs BEFORE the commit (the review fix for the
    // datum zombie): against the simulated document the transaction would
    // produce — the record lookup the session resolution starts from — so
    // an unresolvable face refuses with NOTHING committed. The old
    // commit-then-resolve order left the committed datum in the tree while
    // the action reported failure, and the un-advanced counter re-minted
    // the same id on the next attempt — refused forever. The settled
    // scene's computed-face source rides along so a COMPUTED body's face
    // resolves here (the pick came from that same scene — the frames
    // agree).
    const simulated: CadDocument = {
      ...workbenchDocument,
      datums: [
        ...workbenchDocument.datums,
        { id: datumId, name: datumName, datum: datumPayload },
      ],
    };
    const plane = resolveSessionDatumPlane(
      simulated,
      datumId,
      computedFaces ?? undefined,
    );
    if (!plane.ok) {
      return { ok: false, message: plane.error.message };
    }
    const commit = documentApi.applyTransaction({
      commands: [
        {
          type: "datum.create",
          id: datumId,
          name: datumName,
          datum: datumPayload,
        },
      ],
    });
    if (!commit.ok) {
      return { ok: false, message: commit.error.message };
    }
    // Boot the sketch on the datum's RESOLVED plane — the resolution the
    // scene request re-derives on every dispatch (resolved above, before
    // the commit, so the anchor and the document can never disagree).
    bump("datum", n);
    setSketchAnchor({
      datumId,
      workplane: {
        origin: { x: plane.origin[0], y: plane.origin[1], z: plane.origin[2] },
        normal: { x: plane.normal[0], y: plane.normal[1], z: plane.normal[2] },
        xAxis: { x: plane.xAxis[0], y: plane.xAxis[1], z: plane.xAxis[2] },
      },
    });
    setMode("sketch");
    return { ok: true };
  };

  // The Phase 26.2 revolve action (the sketch → solid UX bridge): commit
  // the sketch record, the SWEEP and AXIS angle parameters, the output
  // body, and the revolve feature in ONE atomic transaction, then switch
  // the scene to the worker-executed revolution and return to the model
  // workspace. A refused transaction keeps everything unchanged. The axis
  // is a line through the workplane origin along the direction angle the
  // sketch mode's selector pinned (see ./revolve).
  const handleRevolve = (submission: SketchRevolveSubmission): void => {
    const n = counters.revolve + 1;
    const suffix = n === 1 ? "" : String(n);
    const sketchId = createSketchDocumentId(`skd_revolve${suffix}`);
    const sweepId = createParameterId(`param_revolve_sweep${suffix}`);
    const axisId = createParameterId(`param_revolve_axis${suffix}`);
    const bodyId = createBodyId(`body_revolve${suffix}`);
    const featureId = createFeatureId(`feat_revolve${suffix}`);
    const applied = documentApi.applyTransaction({
      commands: [
        {
          type: "sketch.create",
          id: sketchId,
          name: `revolve sketch ${String(n)}`,
          sketch: submission.sketch as unknown as Record<string, unknown>,
        },
        {
          type: "parameter.create",
          id: sweepId,
          name: `revolveSweep${suffix}`,
          value: angle(submission.sweepRad, "rad"),
        },
        {
          type: "parameter.create",
          id: axisId,
          name: `revolveAxis${suffix}`,
          value: angle(submission.axisDirectionRad, "rad"),
        },
        { type: "body.create", id: bodyId, name: `revolved ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "revolve",
          inputs: [
            { kind: "sketch", id: sketchId },
            { kind: "parameter", id: sweepId },
            { kind: "parameter", id: axisId },
          ],
          outputs: [bodyId],
        },
      ],
    });
    if (!applied.ok) return;
    bump("revolve", n);
    setActiveScene("revolve");
    wrappedSetMode("model");
  };

  // The Phase 38 save-sketch action: commit the CURRENT sketch as a
  // STANDALONE document sketch record (no feature — the sketch pool the
  // sweep and loft forms pick from) and exit to the model workspace, where
  // the feature forms live. A refused transaction keeps everything
  // unchanged.
  const handleSaveSketch = (submission: { readonly sketch: unknown }): void => {
    const n = counters.sketch + 1;
    const suffix = n === 1 ? "" : String(n);
    const applied = documentApi.applyTransaction({
      commands: [
        {
          type: "sketch.create",
          id: createSketchDocumentId(`skd_sketch${suffix}`),
          name: `sketch ${String(n)}`,
          sketch: submission.sketch as Record<string, unknown>,
        },
      ],
    });
    if (!applied.ok) return;
    bump("sketch", n);
    wrappedSetMode("model");
  };

  // Exiting to the model workspace drops the sketch anchor: an anchor
  // without a sketch session behind it would silently attach the NEXT
  // sketch's extrude to a face the user picked minutes ago.
  const wrappedSetMode = (next: WorkbenchMode): void => {
    if (next === "model") setSketchAnchor(null);
    setMode(next);
  };

  // The sketch boot workplane: the CURRENT sketch session's anchored
  // frame (the sketch-on-face datum's resolved plane), `null` in the
  // ordinary (XY) flow — the engine member the pages boot the sketch
  // editor on (the pre-carve return's inline expression, unchanged).
  const sketchBootWorkplane: Workplane | null =
    sketchAnchor === null ? null : sketchAnchor.workplane;

  return {
    mode,
    setMode: wrappedSetMode,
    handleExtrude,
    handleSketchOnFace,
    handleRevolve,
    handleSaveSketch,
    sketchBootWorkplane,
  };
}
