/**
 * The workbench engine's hole family (Carve Batch 4): the last-extrude
 * base memo (`holeBase`) and the two hole create actions — the
 * parameter-panel-driven `handleHole` and the Phase 42 structured hole
 * (`handleStructuredHole`, the hole dialog's engine side). Extracted
 * verbatim from `../../workbench-engine.tsx`; every free read arrives
 * through the shared {@link WorkbenchActionContext}.
 *
 * Composition law: NO effects — one memo and callbacks only.
 * `../../workbench-engine.tsx` invokes this hook after the sketch family
 * and before the curve-sketch features (the families' original
 * first-member order; see the hook-order pinning note there).
 */

import { useMemo } from "react";
import {
  angle,
  createBodyId,
  createDatumId,
  createFeatureId,
  createParameterId,
  createSketchDocumentId,
  dimensionless,
  length,
  type CadCommand,
  type Parameter,
  type ParameterId,
} from "@slopcad/cad-core";
import { structuredHoleRoles, structuredHoleTypeOf } from "@slopcad/cad-kernel";
import type { StructuredHoleSubmission } from "../../hole-dialog";
import type { WorkbenchActionContext } from "../action-context";
import type { FeatureFormOutcome, WorkbenchEngine } from "../engine-types";

import { resolveSessionDatumAxis } from "../../datum";
import {
  defaultHolePosition,
  holeBaseFeatureOf,
  HOLE_DEFAULT_AXIS,
  HOLE_DEFAULT_DEPTH_MM,
  HOLE_DEFAULT_DIAMETER_MM,
  sketchPointsResolverOf,
} from "../../hole";
import {
  STRUCTURED_HOLE_DEFAULTS,
  validateStructuredHoleSubmission,
} from "../../hole-dialog";
import {
  negatedReferenceCreateCommand,
  resolveFeatureNumberValue,
} from "../../parameter-reference";

/** The hole family's surface (the engine members this slice owns). */
export interface WorkbenchHoleActions {
  /** The document's last extrude feature (the next hole's base). */
  readonly holeBase: WorkbenchEngine["holeBase"];
  /** The Phase 26.10 hole create action (parameter-panel-driven defaults). */
  readonly handleHole: WorkbenchEngine["handleHole"];
  /** The Phase 42 structured hole create action (the dialog's engine side). */
  readonly handleStructuredHole: WorkbenchEngine["handleStructuredHole"];
}

/**
 * The hole family: the last-extrude base memo and the two hole create
 * actions. Every free read comes from `context` — the family never
 * reaches back into the barrel.
 */
export function useWorkbenchHoleActions({
  documentApi,
  workbenchDocument,
  applied,
  counters,
  bump,
  setActiveScene,
}: WorkbenchActionContext): WorkbenchHoleActions {
  // The Phase 26.10 hole action (the solid → hole UX bridge): commit the
  // five hole parameters (diameter, depth, position x/y, axis — the
  // bridge's parameter roles in declared order) and the hole feature in ONE
  // atomic transaction, targeting the document's LAST extrude feature (the
  // scene composition's base). The position defaults to the rendered top
  // face's center — parameter-panel-driven authoring; every dimension is
  // then a `parameter.set` away (the plan's regeneration criterion). A
  // refused transaction keeps everything unchanged.
  const holeBase = useMemo(
    () => holeBaseFeatureOf(workbenchDocument),
    [workbenchDocument],
  );
  const handleHole = (): void => {
    if (holeBase === undefined) return;
    // The default position centers the TARGET body's rendered bounds — the
    // applied scene is the full document (Phase 16), so the aggregate
    // bounds can center on material the hole does not cut. The base
    // body's own render object carries the exact world AABB.
    const baseBodyId = holeBase.outputs[0];
    const baseObject =
      applied === null || baseBodyId === undefined
        ? undefined
        : applied.state.projection.objects.find(
            (object) => object.bodyId === baseBodyId,
          );
    const bounds = baseObject?.bounds ?? applied?.state.measurement.bounds;
    if (bounds === undefined) return;
    const n = counters.hole + 1;
    // Unlike extrude/revolve, the FIRST hole's parameters carry their index
    // too: the Phase 15 plate fixture document already owns the unsuffixed
    // `holeDiameter` parameter name, and a name conflict would refuse the
    // whole transaction.
    const suffix = String(n);
    const position = defaultHolePosition(bounds);
    const diameterId = createParameterId(`param_hole_diameter${suffix}`);
    const depthId = createParameterId(`param_hole_depth${suffix}`);
    const xId = createParameterId(`param_hole_x${suffix}`);
    const yId = createParameterId(`param_hole_y${suffix}`);
    const axisId = createParameterId(`param_hole_axis${suffix}`);
    const bodyId = createBodyId(`body_hole${suffix}`);
    const featureId = createFeatureId(`feat_hole${suffix}`);
    const committed = documentApi.applyTransaction({
      commands: [
        {
          type: "parameter.create",
          id: diameterId,
          name: `holeDiameter${suffix}`,
          value: length(HOLE_DEFAULT_DIAMETER_MM),
        },
        {
          type: "parameter.create",
          id: depthId,
          name: `holeDepth${suffix}`,
          value: length(HOLE_DEFAULT_DEPTH_MM),
        },
        {
          type: "parameter.create",
          id: xId,
          name: `holeX${suffix}`,
          value: length(position.x),
        },
        {
          type: "parameter.create",
          id: yId,
          name: `holeY${suffix}`,
          value: length(position.y),
        },
        {
          type: "parameter.create",
          id: axisId,
          name: `holeAxis${suffix}`,
          value: dimensionless(HOLE_DEFAULT_AXIS),
        },
        { type: "body.create", id: bodyId, name: `holed ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "hole",
          inputs: [
            { kind: "feature", id: holeBase.id },
            { kind: "parameter", id: diameterId },
            { kind: "parameter", id: depthId },
            { kind: "parameter", id: xId },
            { kind: "parameter", id: yId },
            { kind: "parameter", id: axisId },
          ],
          outputs: [bodyId],
        },
      ],
    });
    if (!committed.ok) return;
    bump("hole", n);
    setActiveScene("hole");
  };

  // The Phase 42 structured hole action (the hole dialog's engine side):
  // validate the submission (the shared authoring battery — one source with
  // the kernel's own structural checks), resolve the picked positions
  // sketch's POINT entities and the datum axis through the session seams
  // BEFORE anything commits, then commit the type-directed parameter list
  // (the kernel's `structuredHoleRoles` schema, in declared order), the
  // output body, and the `hole` feature in ONE atomic transaction. A
  // refusal commits nothing and surfaces verbatim in the dialog's error
  // region; the target-relative verdicts (tip fit, the no-op miss) are the
  // dispatch's own structured failures, never the form's guesses.
  const handleStructuredHole = (
    submission: StructuredHoleSubmission,
  ): FeatureFormOutcome => {
    const target = holeBaseFeatureOf(workbenchDocument);
    if (target === undefined) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "A hole needs a target solid: extrude a profile first (the hole cuts the last extrusion).",
      };
    }
    const validation = validateStructuredHoleSubmission(submission);
    if (!validation.ok) return validation;
    const type = structuredHoleTypeOf(submission.spec.type);
    if (type === null) {
      return {
        ok: false,
        code: "kernel/parameter-invalid",
        message: "The hole type selector must be 1–5.",
      };
    }
    // The positions sketch must exist and carry at least one point — the
    // resolver failure verbatim, before any commit.
    if (submission.positionsSketchId !== null) {
      const resolved = sketchPointsResolverOf(workbenchDocument)(
        submission.positionsSketchId,
      );
      if (!resolved.ok) {
        return {
          ok: false,
          code: resolved.code,
          message: resolved.message,
        };
      }
      if (resolved.points.length === 0) {
        return {
          ok: false,
          code: "kernel/feature-input-invalid",
          message:
            "The positions sketch carries no point entities; draw the hole centres as points (one feature, many holes) or use the parameter position.",
        };
      }
    }
    // The datum axis must resolve in-session (the thread reader's
    // discipline — never a silent world-axis fallback).
    if (submission.datumAxisId !== null) {
      const resolved = resolveSessionDatumAxis(
        workbenchDocument,
        submission.datumAxisId,
      );
      if (!resolved.ok) {
        return {
          ok: false,
          code: resolved.error.code,
          message: resolved.error.message,
        };
      }
    }
    const roles = structuredHoleRoles(type, {
      sketchPositions: submission.positionsSketchId !== null,
      datumAxis: submission.datumAxisId !== null,
    });
    const spec = { ...STRUCTURED_HOLE_DEFAULTS.spec, ...submission.spec };
    // The Phase 21 references: each named role resolves against the
    // document's parameters — the kernel's own role kind is the demanded
    // dimension (one source, never a hand-maintained table). The reference
    // carries NO literal; the role commits no parameter.create and its
    // feature input points at the existing parameter id. A NEGATED token
    // (Phase 30) resolves the same parameter and rides the negated
    // auto-parameter route: the role's fresh parameter is created with the
    // `-name` expression and the input points at IT.
    const parameterRefs = submission.parameterRefs ?? {};
    const referenceOf = new Map<string, Parameter>();
    const negatedOf = new Map<string, Parameter>();
    for (const role of roles) {
      const ref = parameterRefs[role.name];
      if (ref === undefined) continue;
      const resolved = resolveFeatureNumberValue(
        ref,
        workbenchDocument.parameters,
        { dimension: role.kind, label: `The hole's ${role.name}` },
      );
      if (!resolved.ok) return resolved;
      if (resolved.kind === "reference") {
        referenceOf.set(role.name, resolved.parameter);
      } else if (resolved.kind === "negatedReference") {
        negatedOf.set(role.name, resolved.parameter);
      }
    }
    const roleValueOf = (
      role: string,
    ):
      | ReturnType<typeof length>
      | ReturnType<typeof angle>
      | ReturnType<typeof dimensionless> => {
      switch (role) {
        case "type":
          return dimensionless(spec.type);
        case "diameter":
          return length(spec.diameterMm);
        case "depth":
          return length(spec.depthMm);
        case "tipAngle":
          return angle((spec.tipAngleDeg * Math.PI) / 180);
        case "cboreDiameter":
          return length(spec.cboreDiameterMm);
        case "cboreDepth":
          return length(spec.cboreDepthMm);
        case "csinkDiameter":
          return length(spec.csinkDiameterMm);
        case "csinkAngle":
          return angle((spec.csinkAngleDeg * Math.PI) / 180);
        case "taperAngle":
          return angle((spec.taperAngleDeg * Math.PI) / 180);
        case "threadMajor":
          return length(spec.threadMajorMm);
        case "threadPitch":
          return length(spec.threadPitchMm);
        case "positionX":
          return length(submission.positionXMm);
        case "positionY":
          return length(submission.positionYMm);
        case "axis":
          return dimensionless(submission.axis);
        default:
          throw new Error(`unknown structured hole role ${role}`);
      }
    };
    const n = counters.structuredHole + 1;
    const suffix = String(n);
    const roleIds = roles.map((role) =>
      createParameterId(`param_shole_${role.name}${suffix}`),
    );
    const bodyId = createBodyId(`body_shole${suffix}`);
    const featureId = createFeatureId(`feat_shole${suffix}`);
    const roleCommands: CadCommand[] = [];
    const roleInputIds: ParameterId[] = [];
    roles.forEach((role, index) => {
      const id = roleIds[index];
      if (id === undefined) throw new Error("the role id list");
      const reference = referenceOf.get(role.name);
      if (reference !== undefined) {
        roleInputIds.push(reference.id);
        return;
      }
      const negated = negatedOf.get(role.name);
      if (negated !== undefined) {
        // The negated route: the role's own parameter is created with the
        // `-name` expression (the seed is the negated cache), so the sign
        // survives in the DAG and the input references THIS id.
        roleCommands.push(
          negatedReferenceCreateCommand(
            negated,
            id,
            `hole${role.name.charAt(0).toUpperCase()}${role.name.slice(1)}${suffix}`,
          ),
        );
        roleInputIds.push(id);
        return;
      }
      roleCommands.push({
        type: "parameter.create",
        id,
        name: `hole${role.name.charAt(0).toUpperCase()}${role.name.slice(1)}${suffix}`,
        value: roleValueOf(role.name),
      });
      roleInputIds.push(id);
    });
    const committed = documentApi.applyTransaction({
      commands: [
        ...roleCommands,
        {
          type: "body.create" as const,
          id: bodyId,
          name: `holed ${String(n)}`,
        },
        {
          type: "feature.create" as const,
          id: featureId,
          kind: "hole",
          inputs: [
            { kind: "feature", id: target.id },
            ...roleInputIds.map((id) => ({ kind: "parameter" as const, id })),
            ...(submission.positionsSketchId !== null
              ? [
                  {
                    kind: "sketch" as const,
                    id: createSketchDocumentId(submission.positionsSketchId),
                  },
                ]
              : []),
            ...(submission.datumAxisId !== null
              ? [
                  {
                    kind: "datum" as const,
                    id: createDatumId(submission.datumAxisId),
                  },
                ]
              : []),
          ],
          outputs: [bodyId],
        },
      ],
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    bump("structuredHole", n);
    setActiveScene("hole");
    return { ok: true };
  };

  return {
    holeBase,
    handleHole,
    handleStructuredHole,
  };
}
