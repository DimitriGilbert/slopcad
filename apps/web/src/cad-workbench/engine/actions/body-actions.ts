/**
 * The workbench engine's body family (Carve Batch 4): the Phase 44 body
 * create/manage actions — boolean (over the operands' producing features,
 * consuming the tool bodies' visibility when not kept), primitive,
 * topology-cut and face-op (the pick-surface planners whose ids mint from
 * the document itself — no authoring counters), move-body, the Phase 60
 * duplicate & transform (the one multi-output kind), and the
 * body-management concerns (rename, visibility, appearance, isolate — one
 * `body.update` command each). Extracted verbatim from
 * `../../workbench-engine.tsx`; every free read arrives through the
 * shared {@link WorkbenchActionContext}.
 *
 * Composition law: NO effects — callbacks only.
 * `../../workbench-engine.tsx` invokes this hook after the pattern family
 * and before the inspection readouts (the families' original first-member
 * order; see the hook-order pinning note there).
 */

import {
  angle,
  appearanceLibraryEntry,
  createBodyId,
  createFeatureId,
  createParameterId,
  dimensionless,
  length,
  valueIn,
  type AnyDimensionalValue,
} from "@slopcad/cad-core";
import { DUPLICATE_COUNT_LIMIT } from "@slopcad/cad-kernel";
import type { FeatureId } from "@slopcad/cad-react";
import type { BooleanOperation } from "../../boolean";
import type { DuplicateSubmission } from "../../duplicate";
import type { FaceOpSubmission } from "../../face-op-pick";
import type { PrimitiveSubmission } from "../../primitive";
import type { TopologyCutSubmission } from "../../topology-pick";
import type { WorkbenchActionContext } from "../action-context";
import type { FeatureFormOutcome, WorkbenchEngine } from "../engine-types";
import type { FeatureValueSlot } from "../../parameter-reference";

import { sceneOperandOfBody } from "../../extrude";
import { featureProducingBody, validateBooleanSubmission } from "../../boolean";
import { validateBodyRenameSubmission } from "../../body-management";
import {
  duplicateProducingFeature,
  validateDuplicateSubmission,
} from "../../duplicate";
import { faceOpCreateCommands } from "../../face-op-pick";
import {
  moveBodyTargetFeatureOf,
  validateMoveBodySubmission,
} from "../../move-body";
import {
  featureSlotCreateCommand,
  featureSlotInputId,
  resolveFeatureNumberValue,
} from "../../parameter-reference";
import { primitiveCreateCommands } from "../../primitive";
import { topologyCutCreateCommands } from "../../topology-pick";

/** The body family's surface (the engine members this slice owns). */
export interface WorkbenchBodyActions {
  /** The Phase 44 boolean create action (union/subtract/intersect). */
  readonly handleBoolean: WorkbenchEngine["handleBoolean"];
  /** The primitive create action (box / sphere / cylinder / cone). */
  readonly handlePrimitive: WorkbenchEngine["handlePrimitive"];
  /**
   * The fillet / chamfer / shell create action (the pick surface's
   * planner).
   */
  readonly handleTopologyCut: WorkbenchEngine["handleTopologyCut"];
  /** The moveFace / deleteFace / replaceFace create action. */
  readonly handleFaceOp: WorkbenchEngine["handleFaceOp"];
  /** The Phase 44 move-body create action (translate + rotation pair). */
  readonly handleMoveBody: WorkbenchEngine["handleMoveBody"];
  /** The Phase 60 duplicate & transform action (one body per copy). */
  readonly handleDuplicate: WorkbenchEngine["handleDuplicate"];
  /** The body rename action (one `body.update` transaction). */
  readonly handleBodyRename: WorkbenchEngine["handleBodyRename"];
  /** The Phase 59 appearance action (preset values copied into the record). */
  readonly handleBodyAppearance: WorkbenchEngine["handleBodyAppearance"];
  /** The body visibility action (one `body.update` transaction). */
  readonly handleBodyVisibility: WorkbenchEngine["handleBodyVisibility"];
  /** The body isolation action (one `body.update` transaction). */
  readonly handleBodyIsolate: WorkbenchEngine["handleBodyIsolate"];
}

/**
 * The body family: the body create/manage actions. Every free read comes
 * from `context` — the family never reaches back into the barrel.
 */
export function useWorkbenchBodyActions({
  documentApi,
  workbenchDocument,
  counters,
  bump,
  setActiveScene,
}: WorkbenchActionContext): WorkbenchBodyActions {
  // The Phase 44 boolean action: validate the operand selection, then
  // commit the boolean feature (the EXISTING union/subtract/intersect
  // bridge kinds over the operands' producing features) — and, when the
  // tools are consumed rather than kept, the tool bodies' visibility
  // flags — in ONE atomic transaction. An operand is valid when its body
  // carries a scene the document can compute (`sceneOperandOfBody`): a
  // plain extrusion's output, or a composition's — pad, hole, boolean,
  // moved body — whose computed solid the scene pass hands over. A refusal
  // commits nothing.
  const handleBoolean = (specification: {
    readonly operation: BooleanOperation;
    readonly targetBodyId: string;
    readonly toolBodyIds: readonly string[];
    readonly keepToolBodies: boolean;
  }): FeatureFormOutcome => {
    const validation = validateBooleanSubmission(specification);
    if (!validation.ok) return validation;
    const targetFeature = featureProducingBody(
      workbenchDocument,
      specification.targetBodyId,
    );
    if (
      targetFeature === undefined ||
      sceneOperandOfBody(workbenchDocument, specification.targetBodyId) === null
    ) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "A boolean's target body must carry a computable scene — an extrusion's output or a composition's (pad, hole, boolean, or moved body).",
      };
    }
    const toolFeatures: { kind: "feature"; id: FeatureId }[] = [];
    for (const toolBodyId of specification.toolBodyIds) {
      const toolFeature = featureProducingBody(workbenchDocument, toolBodyId);
      if (
        toolFeature === undefined ||
        sceneOperandOfBody(workbenchDocument, toolBodyId) === null
      ) {
        return {
          ok: false,
          code: "kernel/feature-input-invalid",
          message:
            "A boolean's tool body must carry a computable scene — an extrusion's output or a composition's (pad, hole, boolean, or moved body).",
        };
      }
      toolFeatures.push({ kind: "feature", id: toolFeature.id });
    }
    const n = counters.boolean + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_boolean${suffix}`);
    const featureId = createFeatureId(`feat_boolean${suffix}`);
    const committed = documentApi.applyTransaction({
      commands: [
        {
          type: "body.create",
          id: bodyId,
          name: `${specification.operation} ${String(n)}`,
        },
        {
          type: "feature.create",
          id: featureId,
          kind: specification.operation,
          inputs: [{ kind: "feature", id: targetFeature.id }, ...toolFeatures],
          outputs: [bodyId],
        },
        // Consume = hide the TOOL bodies (the keep-tool toggle's exact
        // scope): the display flags land in the same atomic transaction,
        // so undo restores the display state with the feature.
        ...(specification.keepToolBodies
          ? []
          : specification.toolBodyIds.map((toolBodyId) => ({
              type: "body.update" as const,
              id: createBodyId(toolBodyId),
              visible: false,
            }))),
      ],
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    bump("boolean", n);
    setActiveScene("boolean");
    return { ok: true };
  };

  // The primitive action: plan the transaction (the plan enforces the
  // reader's own domain, so a committed primitive always renders), then
  // commit it — the ids mint from the document itself, so repeated verbs
  // never collide.
  const handlePrimitive = (
    submission: PrimitiveSubmission,
  ): FeatureFormOutcome => {
    const plan = primitiveCreateCommands(workbenchDocument, submission);
    if (!plan.ok) return plan;
    const committed = documentApi.applyTransaction({
      commands: plan.commands,
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    setActiveScene(plan.placed ? "moveBody" : "primitive");
    return { ok: true };
  };

  // The topology-cut action: plan the transaction from the picked snapshot
  // (the plan enforces the reader's domain and mints every pick), then
  // commit it — the ids mint from the document itself.
  const handleTopologyCut = (
    submission: TopologyCutSubmission,
  ): FeatureFormOutcome => {
    const plan = topologyCutCreateCommands(workbenchDocument, submission);
    if (!plan.ok) return plan;
    const committed = documentApi.applyTransaction({
      commands: plan.commands,
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    setActiveScene("topologyCut");
    return { ok: true };
  };

  // The face-op action: plan the transaction from the picked snapshot
  // (the plan enforces the reader's domain and mints the pick), then
  // commit it — the ids mint from the document itself.
  const handleFaceOp = (submission: FaceOpSubmission): FeatureFormOutcome => {
    const plan = faceOpCreateCommands(workbenchDocument, submission);
    if (!plan.ok) return plan;
    const committed = documentApi.applyTransaction({
      commands: plan.commands,
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    setActiveScene("faceOp");
    return { ok: true };
  };

  // The Phase 44 move-body action: commit the translate parameters and
  // the translate feature (the EXISTING kind, grown with the optional
  // rotation pair) targeting the document's LAST EXTRUDE in ONE atomic
  // transaction. A refusal commits nothing.
  const handleMoveBody = (specification: {
    readonly offsetMm: readonly [number, number, number];
    readonly rotation: {
      readonly axis: 1 | 2 | 3;
      readonly angleDeg: number;
    } | null;
  }): FeatureFormOutcome => {
    const validation = validateMoveBodySubmission(specification);
    if (!validation.ok) return validation;
    const target = moveBodyTargetFeatureOf(workbenchDocument);
    if (target === undefined) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "A move needs a body to move: extrude a profile first (the thread's precedent).",
      };
    }
    const n = counters.moveBody + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_moved${suffix}`);
    const featureId = createFeatureId(`feat_move${suffix}`);
    const parameterIds = [
      createParameterId(`param_move_x${suffix}`),
      createParameterId(`param_move_y${suffix}`),
      createParameterId(`param_move_z${suffix}`),
      ...(specification.rotation === null
        ? []
        : [
            createParameterId(`param_move_axis${suffix}`),
            createParameterId(`param_move_angle${suffix}`),
          ]),
    ];
    const committed = documentApi.applyTransaction({
      commands: [
        {
          type: "parameter.create",
          id: parameterIds[0],
          name: `moveX${suffix}`,
          value: length(specification.offsetMm[0]),
        },
        {
          type: "parameter.create",
          id: parameterIds[1],
          name: `moveY${suffix}`,
          value: length(specification.offsetMm[1]),
        },
        {
          type: "parameter.create",
          id: parameterIds[2],
          name: `moveZ${suffix}`,
          value: length(specification.offsetMm[2]),
        },
        ...(specification.rotation === null
          ? []
          : [
              {
                type: "parameter.create" as const,
                id: parameterIds[3],
                name: `moveAxis${suffix}`,
                value: dimensionless(specification.rotation.axis),
              },
              {
                type: "parameter.create" as const,
                id: parameterIds[4],
                name: `moveAngle${suffix}`,
                value: angle(specification.rotation.angleDeg, "deg"),
              },
            ]),
        { type: "body.create", id: bodyId, name: `moved ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "translate",
          inputs: [
            { kind: "feature", id: target.id },
            ...parameterIds.map((id) => ({ kind: "parameter" as const, id })),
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
    bump("moveBody", n);
    setActiveScene("moveBody");
    return { ok: true };
  };

  // The Phase 60 duplicate & transform action: resolve the $-able numbers
  // (literals pass the authoring battery, `$name` rides the existing
  // parameter, `-$name` the negated auto-parameter expression — the
  // Phase 30 seam), judge the RESOLVED values (the count domain, the
  // identity-transform refusal), then commit the parameters, one output
  // body per copy, and the `duplicate` feature in ONE atomic transaction
  // over the picked computable body. The source body is referenced, never
  // consumed — the copies land beside it.
  const handleDuplicate = (
    specification: DuplicateSubmission,
  ): FeatureFormOutcome => {
    const validation = validateDuplicateSubmission(specification);
    if (!validation.ok) return validation;
    const base = sceneOperandOfBody(
      workbenchDocument,
      specification.sourceBodyId,
    );
    if (base === null) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "A duplicate needs a computable source body — its scene must resolve (extrude a profile first, the thread's precedent).",
      };
    }
    const dx = resolveFeatureNumberValue(
      specification.dxMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The dx offset" },
    );
    if (!dx.ok) return dx;
    const dy = resolveFeatureNumberValue(
      specification.dyMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The dy offset" },
    );
    if (!dy.ok) return dy;
    const dz = resolveFeatureNumberValue(
      specification.dzMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The dz offset" },
    );
    if (!dz.ok) return dz;
    const count = resolveFeatureNumberValue(
      specification.count,
      workbenchDocument.parameters,
      { dimension: "dimensionless", label: "The copy count" },
    );
    if (!count.ok) return count;
    const stepAngle = resolveFeatureNumberValue(
      specification.angleDeg,
      workbenchDocument.parameters,
      { dimension: "angle", label: "The rotation angle" },
    );
    if (!stepAngle.ok) return stepAngle;
    const resolvedOf = (
      resolution:
        | { readonly ok: true; readonly kind: "number"; readonly value: number }
        | {
            readonly ok: true;
            readonly kind: "reference" | "negatedReference";
            readonly parameter: { readonly value: AnyDimensionalValue };
          }
        | {
            readonly ok: false;
            readonly code: string;
            readonly message: string;
          },
      unit: "mm" | "1" | "rad",
    ): number => {
      if (!resolution.ok || resolution.kind === "number") {
        return resolution.ok ? resolution.value : Number.NaN;
      }
      return valueIn(resolution.parameter.value, unit);
    };
    const countValue = resolvedOf(count, "1");
    if (
      !Number.isInteger(countValue) ||
      countValue < 1 ||
      countValue > DUPLICATE_COUNT_LIMIT
    ) {
      return {
        ok: false,
        code: "kernel/parameter-invalid",
        message: `The copy count must be a whole number between 1 and ${String(DUPLICATE_COUNT_LIMIT)} (got ${String(countValue)}).`,
      };
    }
    if (
      resolvedOf(dx, "mm") === 0 &&
      resolvedOf(dy, "mm") === 0 &&
      resolvedOf(dz, "mm") === 0 &&
      resolvedOf(stepAngle, "rad") === 0
    ) {
      return {
        ok: false,
        code: "kernel/parameter-invalid",
        message:
          "The duplicate's transform is the identity (zero offset, zero angle) — a pure in-place copy pollutes the document with coincident bodies; give the step a translation or a rotation.",
      };
    }
    const n = counters.duplicate + 1;
    const suffix = n === 1 ? "" : String(n);
    // The six input slots in the bridge's documented order — source, dx,
    // dy, dz, count, AXIS, ANGLE (the axis-selector-last convention, the
    // thread's) — so the feature's input list maps positionally. The axis
    // is a literal-only slot (the helix handedness's discipline): always
    // created, never referenced.
    const slots: readonly FeatureValueSlot[] = [
      {
        resolution: dx,
        literalId: createParameterId(`param_duplicate_dx${suffix}`),
        literalName: `duplicateDx${suffix}`,
        toLiteralValue: length,
      },
      {
        resolution: dy,
        literalId: createParameterId(`param_duplicate_dy${suffix}`),
        literalName: `duplicateDy${suffix}`,
        toLiteralValue: length,
      },
      {
        resolution: dz,
        literalId: createParameterId(`param_duplicate_dz${suffix}`),
        literalName: `duplicateDz${suffix}`,
        toLiteralValue: length,
      },
      {
        resolution: count,
        literalId: createParameterId(`param_duplicate_count${suffix}`),
        literalName: `duplicateCount${suffix}`,
        toLiteralValue: dimensionless,
      },
      {
        resolution: { ok: true, kind: "number", value: specification.axis },
        literalId: createParameterId(`param_duplicate_axis${suffix}`),
        literalName: `duplicateAxis${suffix}`,
        toLiteralValue: dimensionless,
      },
      {
        resolution: stepAngle,
        literalId: createParameterId(`param_duplicate_angle${suffix}`),
        literalName: `duplicateAngle${suffix}`,
        toLiteralValue: (value: number) => angle(value, "deg"),
      },
    ];
    const sourceRefProducer = duplicateProducingFeature(
      workbenchDocument,
      specification.sourceBodyId,
    );
    // A multi-output producer (another duplicate) is referenced BY BODY —
    // a feature ref would resolve to its first output, a different body
    // than the one the author picked. Single-output producers ride the
    // feature ref (the invalidation edge the other create actions emit);
    // producerless bodies (the boot plate) reference themselves.
    const sourceInput =
      sourceRefProducer !== undefined && sourceRefProducer.outputs.length === 1
        ? { kind: "feature" as const, id: sourceRefProducer.id }
        : {
            kind: "body" as const,
            id: createBodyId(specification.sourceBodyId),
          };
    const copyBodyIds = Array.from({ length: countValue }, (_, index) =>
      createBodyId(`body_dup${suffix}_c${String(index + 1)}`),
    );
    const committed = documentApi.applyTransaction({
      commands: [
        ...slots.flatMap((slot) => {
          const command = featureSlotCreateCommand(slot);
          return command === null ? [] : [command];
        }),
        ...copyBodyIds.map((bodyId, index) => ({
          type: "body.create" as const,
          id: bodyId,
          name: `copy ${String(index + 1)}`,
        })),
        {
          type: "feature.create",
          id: createFeatureId(`feat_duplicate${suffix}`),
          kind: "duplicate",
          inputs: [
            sourceInput,
            ...slots.map((slot) => ({
              kind: "parameter" as const,
              id: featureSlotInputId(slot),
            })),
          ],
          outputs: copyBodyIds,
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
    bump("duplicate", n);
    setActiveScene("duplicate");
    return { ok: true };
  };

  // The Phase 44 body-management actions: each concern rides its own
  // `body.update` command (the command layer's partial-update design),
  // committed as a one-command transaction the history records.
  const handleBodyRename = (
    bodyId: string,
    name: string,
  ): FeatureFormOutcome => {
    const validation = validateBodyRenameSubmission({ name });
    if (!validation.ok) return validation;
    const committed = documentApi.applyTransaction({
      commands: [{ type: "body.update", id: createBodyId(bodyId), name }],
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    return { ok: true };
  };

  const handleBodyVisibility = (
    bodyId: string,
    visible: boolean,
  ): FeatureFormOutcome => {
    const committed = documentApi.applyTransaction({
      commands: [{ type: "body.update", id: createBodyId(bodyId), visible }],
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    return { ok: true };
  };

  // The Phase 59 appearance action: the preset's VALUES are copied into
  // the body record (the library is an authoring aid, never a reference);
  // `presetId: null` clears the record back to the scene default. One
  // `body.update` command per activation, the Phase 44 concern-per-command
  // discipline.
  const handleBodyAppearance = (
    bodyId: string,
    presetId: string | null,
  ): FeatureFormOutcome => {
    if (presetId === null) {
      const cleared = documentApi.applyTransaction({
        commands: [
          {
            type: "body.update",
            id: createBodyId(bodyId),
            appearance: null,
          },
        ],
      });
      if (!cleared.ok) {
        return {
          ok: false,
          code: cleared.error.code,
          message: cleared.error.message,
        };
      }
      return { ok: true };
    }
    const preset = appearanceLibraryEntry(presetId);
    if (preset === undefined) {
      return {
        ok: false,
        code: "appearance/malformed",
        message: `No appearance preset "${presetId}" exists in the library.`,
      };
    }
    const committed = documentApi.applyTransaction({
      commands: [
        {
          type: "body.update",
          id: createBodyId(bodyId),
          appearance: { ...preset.appearance },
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
    return { ok: true };
  };

  const handleBodyIsolate = (
    bodyId: string,
    isolated: boolean,
  ): FeatureFormOutcome => {
    const committed = documentApi.applyTransaction({
      commands: [{ type: "body.update", id: createBodyId(bodyId), isolated }],
    });
    if (!committed.ok) {
      return {
        ok: false,
        code: committed.error.code,
        message: committed.error.message,
      };
    }
    return { ok: true };
  };

  return {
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
  };
}
