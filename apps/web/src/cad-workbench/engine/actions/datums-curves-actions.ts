/**
 * The workbench engine's datums & curves family (Carve Batch 4): the
 * Phase 39 datum creation action and the Phase 47 curve creation action
 * (the Formedible forms' submission seams) plus their machine surfaces —
 * `curvesJson` (every curve record with its deterministic scene segment
 * count) and `datumsJson` (every datum with its session-resolved plane or
 * structured failure, the computed-face source riding along for
 * computed-body anchors). Extracted verbatim from
 * `../../workbench-engine.tsx`; every free read arrives through the
 * shared {@link WorkbenchActionContext}.
 *
 * Composition law: NO effects — two memos and callbacks only. The family
 * keeps its exact original slot: after the machine timeline JSON, before
 * the configuration switch (see the hook-order pinning note in
 * `../../workbench-engine.tsx`).
 */

import { useMemo } from "react";
import {
  createCurveId,
  createDatumId,
  parseDatumPayload,
} from "@slopcad/cad-core";
import type { CurveAuthoring } from "../../curves";
import type { WorkbenchActionContext } from "../action-context";
import type { FeatureFormOutcome, WorkbenchEngine } from "../engine-types";

import { resolveSessionDatumPlane } from "../../datum";
import { curvePayloadOf, curveSceneSegments } from "../../curves";

/**
 * The datums & curves family's surface (the engine members this slice
 * owns).
 */
export interface WorkbenchDatumsCurvesActions {
  /** The Phase 39 datum creation action (the datum form's seam). */
  readonly handleCreateDatum: WorkbenchEngine["handleCreateDatum"];
  /** The Phase 47 curve creation action (the curve form's seam). */
  readonly handleCreateCurve: WorkbenchEngine["handleCreateCurve"];
  /** The curves machine surface, canonical JSON. */
  readonly curvesJson: WorkbenchEngine["curvesJson"];
  /** The datums machine surface, canonical JSON. */
  readonly datumsJson: WorkbenchEngine["datumsJson"];
}

/**
 * The datums & curves family: the datum and curve creation actions plus
 * their machine surfaces. Every free read comes from `context` — the
 * family never reaches back into the barrel.
 */
export function useWorkbenchDatumsCurvesActions({
  documentApi,
  workbenchDocument,
  computedFaces,
  counters,
  bump,
  setActiveScene,
}: WorkbenchActionContext): WorkbenchDatumsCurvesActions {
  // The Phase 39 datum creation action (the Formedible form's submission
  // seam): validates the payload through the datum module's parser, then
  // commits the datum.create command in one atomic transaction. A refusal
  // commits nothing and hands the structured outcome back to the form.
  const handleCreateDatum = (
    payload: Record<string, unknown>,
  ): FeatureFormOutcome => {
    const parsed = parseDatumPayload(payload);
    if (!parsed.ok) {
      return {
        ok: false,
        code: parsed.error.code,
        message: parsed.error.message,
      };
    }
    const n = counters.datum + 1;
    const suffix = n === 1 ? "" : String(n);
    const commit = documentApi.applyTransaction({
      commands: [
        {
          type: "datum.create",
          id: createDatumId(`dtm_datum${suffix}`),
          name: `datum ${String(n)}`,
          datum: payload,
        },
      ],
    });
    if (!commit.ok) {
      return {
        ok: false,
        code: commit.error.code,
        message: commit.error.message,
      };
    }
    bump("datum", n);
    return { ok: true };
  };

  // The Phase 47 curve creation action (the Formedible form's submission
  // seam): builds the payload through the curve module's own authoring
  // validators and payload builders (see ./curves — the validators and the
  // shared semantic battery run BEFORE anything commits), then commits the
  // curve.create command in one atomic transaction and switches the scene
  // to the curves surface (the dispatch re-drives the solids beneath). A
  // refusal commits nothing and hands the structured outcome back to the
  // form — the datum creation seam verbatim.
  const handleCreateCurve = (authoring: CurveAuthoring): FeatureFormOutcome => {
    const built = curvePayloadOf(authoring);
    if (built.problems.length > 0 || built.payload === undefined) {
      return {
        ok: false,
        code: "workbench/curve-invalid",
        message: built.problems.map((problem) => problem.message).join(" "),
      };
    }
    const n = counters.curve + 1;
    const suffix = n === 1 ? "" : String(n);
    const name = authoring.name.trim();
    const commit = documentApi.applyTransaction({
      commands: [
        {
          type: "curve.create",
          id: createCurveId(`crv_curve${suffix}`),
          name,
          curve: built.payload,
        },
      ],
    });
    if (!commit.ok) {
      return {
        ok: false,
        code: commit.error.code,
        message: commit.error.message,
      };
    }
    bump("curve", n);
    setActiveScene("curves");
    return { ok: true };
  };

  // The curves machine surface: every curve record with its kind and its
  // deterministic scene segment count (the same shared evaluation the
  // viewport overlay draws), canonical JSON — the e2e battery asserts
  // presence and identity without reading pixels (the datums surface's
  // discipline).
  const curvesJson = useMemo(
    () =>
      JSON.stringify(
        workbenchDocument.curves.map((curve) => ({
          id: curve.id,
          kind: curve.curve.kind,
          name: curve.name,
          segments: curveSceneSegments(curve.curve).length,
        })),
      ),
    [workbenchDocument],
  );

  // The datums machine surface: every datum record with its kind and, for
  // PLANE datums, the session-resolved plane (or the structured failure),
  // canonical JSON. A plane datum whose resolution fails surfaces its
  // failure code — the surface tells the truth about unanchored datums
  // instead of hiding them. A NON-plane datum (axis, point, cSys) reports
  // `resolved: null` with its kind: this surface resolves PLANES, and a
  // healthy axis datum is not a failed plane resolution. The computed-face
  // source rides along so a datum anchored on a computed body reads
  // resolved against the same settled scene the viewport draws.
  const datumsJson = useMemo(() => {
    const resolved = workbenchDocument.datums.map((datum) => {
      const payload = parseDatumPayload(datum.datum);
      const kind = payload.ok ? payload.value.datumType : null;
      if (kind !== null && kind !== "plane") {
        return {
          id: datum.id,
          kind,
          name: datum.name,
          resolved: null,
        };
      }
      const plane = resolveSessionDatumPlane(
        workbenchDocument,
        datum.id,
        computedFaces ?? undefined,
      );
      return plane.ok
        ? {
            id: datum.id,
            kind: "plane" as const,
            name: datum.name,
            resolved: true,
            origin: plane.origin,
            normal: plane.normal,
          }
        : {
            id: datum.id,
            kind: "plane" as const,
            name: datum.name,
            resolved: false,
            code: plane.error.code,
          };
    });
    return JSON.stringify(resolved);
  }, [workbenchDocument, computedFaces]);

  return {
    handleCreateDatum,
    handleCreateCurve,
    curvesJson,
    datumsJson,
  };
}
