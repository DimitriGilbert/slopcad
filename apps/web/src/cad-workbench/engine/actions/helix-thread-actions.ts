/**
 * The workbench engine's helix & thread family (Carve Batch 4): the Phase
 * 40 helix create action (six spine parameters, the optional datum axis
 * input) and the thread create action targeting the document's last
 * extrude (the hole precedent) — both validating through the kernel's own
 * batteries BEFORE anything commits, with Phase 21 `$name` references and
 * Phase 30 `-$name` negated references riding the feature-slot seam.
 * Extracted verbatim from `../../workbench-engine.tsx`; every free read
 * arrives through the shared {@link WorkbenchActionContext}.
 *
 * Composition law: NO effects — callbacks only.
 * `../../workbench-engine.tsx` invokes this hook after the surface family
 * and before the modify family (the families' original first-member
 * order; see the hook-order pinning note there).
 */

import {
  angle,
  createBodyId,
  createDatumId,
  createFeatureId,
  createParameterId,
  createSketchDocumentId,
  dimensionless,
  length,
} from "@slopcad/cad-core";
import type { ThreadCutInputRef } from "../../thread";
import type { WorkbenchActionContext } from "../action-context";
import type { FeatureFormOutcome, WorkbenchEngine } from "../engine-types";
import type {
  FeatureNumberValue,
  FeatureValueSlot,
} from "../../parameter-reference";

import { sketchProfileResolverOf } from "../../extrude";
import { helixSpineOf, validateHelixSubmission } from "../../helix";
import {
  featureSlotCreateCommand,
  featureSlotInputId,
  resolveFeatureNumberValue,
} from "../../parameter-reference";
import {
  threadTargetFeatureOf,
  validateThreadLength,
  validateThreadSelectors,
} from "../../thread";

/** The helix & thread family's surface (the engine members owned). */
export interface WorkbenchHelixThreadActions {
  /** The Phase 40 helix create action (spine parameters + optional axis). */
  readonly handleHelix: WorkbenchEngine["handleHelix"];
  /** The Phase 40 thread create action (ISO spec over the last extrude). */
  readonly handleThread: WorkbenchEngine["handleThread"];
}

/**
 * The helix & thread family: the two Phase 40 create actions. Every free
 * read comes from `context` — the family never reaches back into the
 * barrel.
 */
export function useWorkbenchHelixThreadActions({
  documentApi,
  workbenchDocument,
  counters,
  bump,
  setActiveScene,
}: WorkbenchActionContext): WorkbenchHelixThreadActions {
  // The Phase 40 helix action: resolve the picked meridian sketch through
  // the same profile seam the executor bridge uses, run the kernel's helix
  // battery BEFORE anything commits (the sweep action's validation-seam
  // precedent), then commit the six spine parameters and the helix feature
  // in ONE atomic transaction (with the datum axis input when one was
  // picked). A refusal commits nothing and hands the structured outcome
  // back to the form. Phase 21: each spine value is a literal number
  // (today's behavior) or a `$name` reference — a reference skips its
  // creation and the literal-only spine battery (the referenced parameter's
  // magnitude is the kernel's verdict at regeneration).
  const handleHelix = (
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
  ): FeatureFormOutcome => {
    const radius = resolveFeatureNumberValue(
      authoring.radiusMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The helix radius" },
    );
    if (!radius.ok) return radius;
    const pitch = resolveFeatureNumberValue(
      authoring.pitchMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The helix pitch" },
    );
    if (!pitch.ok) return pitch;
    const turns = resolveFeatureNumberValue(
      authoring.turns,
      workbenchDocument.parameters,
      { dimension: "dimensionless", label: "The helix turn count" },
    );
    if (!turns.ok) return turns;
    const startAngle = resolveFeatureNumberValue(
      authoring.startAngleRad,
      workbenchDocument.parameters,
      { dimension: "angle", label: "The helix start angle" },
    );
    if (!startAngle.ok) return startAngle;
    const taper = resolveFeatureNumberValue(
      authoring.taperMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The helix taper" },
    );
    if (!taper.ok) return taper;
    const profile = sketchProfileResolverOf(workbenchDocument)(
      createSketchDocumentId(sketchId),
    );
    if (!profile.ok) {
      return {
        ok: false,
        code: profile.error.code,
        message: profile.error.message,
      };
    }
    if (
      radius.kind === "number" &&
      pitch.kind === "number" &&
      turns.kind === "number" &&
      startAngle.kind === "number" &&
      taper.kind === "number"
    ) {
      const spine = helixSpineOf({
        radiusMm: radius.value,
        pitchMm: pitch.value,
        turns: turns.value,
        handedness: authoring.handedness,
        startAngleRad: startAngle.value,
        taperMm: taper.value,
      });
      const validation = validateHelixSubmission({
        loop: profile.value.loop,
        spine,
      });
      if (!validation.ok) return validation;
    }
    const n = counters.helix + 1;
    const suffix = n === 1 ? "" : String(n);
    const bodyId = createBodyId(`body_helix${suffix}`);
    const featureId = createFeatureId(`feat_helix${suffix}`);
    const slots: readonly FeatureValueSlot[] = [
      {
        resolution: radius,
        literalId: createParameterId(`param_helix_radius${suffix}`),
        literalName: `helixRadius${suffix}`,
        toLiteralValue: length,
      },
      {
        resolution: pitch,
        literalId: createParameterId(`param_helix_pitch${suffix}`),
        literalName: `helixPitch${suffix}`,
        toLiteralValue: length,
      },
      {
        resolution: turns,
        literalId: createParameterId(`param_helix_turns${suffix}`),
        literalName: `helixTurns${suffix}`,
        toLiteralValue: dimensionless,
      },
      {
        resolution: {
          ok: true,
          kind: "number",
          value: authoring.handedness,
        },
        literalId: createParameterId(`param_helix_handedness${suffix}`),
        literalName: `helixHandedness${suffix}`,
        toLiteralValue: dimensionless,
      },
      {
        resolution: startAngle,
        literalId: createParameterId(`param_helix_start${suffix}`),
        literalName: `helixStartAngle${suffix}`,
        toLiteralValue: angle,
      },
      {
        resolution: taper,
        literalId: createParameterId(`param_helix_taper${suffix}`),
        literalName: `helixTaper${suffix}`,
        toLiteralValue: length,
      },
    ];
    const committed = documentApi.applyTransaction({
      commands: [
        ...slots
          .map(featureSlotCreateCommand)
          .filter((command) => command !== null),
        { type: "body.create", id: bodyId, name: `helix ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "helix",
          inputs: [
            { kind: "sketch", id: createSketchDocumentId(sketchId) },
            ...slots.map((slot) => ({
              kind: "parameter" as const,
              id: featureSlotInputId(slot),
            })),
            ...(datumAxisId === null
              ? []
              : [{ kind: "datum" as const, id: createDatumId(datumAxisId) }]),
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
    bump("helix", n);
    setActiveScene("helix");
    return { ok: true };
  };

  // The Phase 40 thread action: validate the ISO specification numbers
  // (the action-time battery), then commit the thread parameters and the
  // thread feature targeting the document's LAST EXTRUDE (the hole
  // precedent) in ONE atomic transaction. A refusal commits nothing.
  // Phase 21: each of the three lengths is a literal number (today's
  // behavior) or a `$name` reference — a reference skips its literal gate
  // and the parameter creation; the selectors are always literals.
  const handleThread = (
    specification: ThreadCutInputRef,
  ): FeatureFormOutcome => {
    const major = resolveFeatureNumberValue(
      specification.majorDiameterMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The thread's major diameter" },
    );
    if (!major.ok) return major;
    const pitch = resolveFeatureNumberValue(
      specification.pitchMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The thread's pitch" },
    );
    if (!pitch.ok) return pitch;
    const threadLength = resolveFeatureNumberValue(
      specification.lengthMm,
      workbenchDocument.parameters,
      { dimension: "length", label: "The thread's length" },
    );
    if (!threadLength.ok) return threadLength;
    const target = threadTargetFeatureOf(workbenchDocument);
    if (target === undefined) {
      return {
        ok: false,
        code: "kernel/feature-input-invalid",
        message:
          "A thread needs a target solid: extrude a profile first (the thread cuts the last extrusion, the hole's precedent).",
      };
    }
    if (major.kind === "number") {
      const gate = validateThreadLength("majorDiameterMm", major.value);
      if (!gate.ok) return gate;
    }
    if (pitch.kind === "number") {
      const gate = validateThreadLength("pitchMm", pitch.value);
      if (!gate.ok) return gate;
    }
    if (threadLength.kind === "number") {
      const gate = validateThreadLength("lengthMm", threadLength.value);
      if (!gate.ok) return gate;
    }
    const selectors = validateThreadSelectors(specification);
    if (!selectors.ok) return selectors;
    const n = counters.thread + 1;
    const suffix = String(n);
    const bodyId = createBodyId(`body_thread${suffix}`);
    const featureId = createFeatureId(`feat_thread${suffix}`);
    const lengthSlots: readonly FeatureValueSlot[] = [
      {
        resolution: major,
        literalId: createParameterId(`param_thread_major${suffix}`),
        literalName: `threadMajor${suffix}`,
        toLiteralValue: length,
      },
      {
        resolution: pitch,
        literalId: createParameterId(`param_thread_pitch${suffix}`),
        literalName: `threadPitch${suffix}`,
        toLiteralValue: length,
      },
      {
        resolution: threadLength,
        literalId: createParameterId(`param_thread_length${suffix}`),
        literalName: `threadLength${suffix}`,
        toLiteralValue: length,
      },
    ];
    const selectorSlots: readonly FeatureValueSlot[] = [
      {
        resolution: { ok: true, kind: "number", value: specification.mode },
        literalId: createParameterId(`param_thread_mode${suffix}`),
        literalName: `threadMode${suffix}`,
        toLiteralValue: dimensionless,
      },
      {
        resolution: {
          ok: true,
          kind: "number",
          value: specification.handedness,
        },
        literalId: createParameterId(`param_thread_handedness${suffix}`),
        literalName: `threadHandedness${suffix}`,
        toLiteralValue: dimensionless,
      },
      {
        resolution: { ok: true, kind: "number", value: specification.axis },
        literalId: createParameterId(`param_thread_axis${suffix}`),
        literalName: `threadAxis${suffix}`,
        toLiteralValue: dimensionless,
      },
    ];
    const committed = documentApi.applyTransaction({
      commands: [
        ...[...lengthSlots, ...selectorSlots]
          .map(featureSlotCreateCommand)
          .filter((command) => command !== null),
        { type: "body.create", id: bodyId, name: `threaded ${String(n)}` },
        {
          type: "feature.create",
          id: featureId,
          kind: "thread",
          inputs: [
            { kind: "feature", id: target.id },
            ...[...lengthSlots, ...selectorSlots].map((slot) => ({
              kind: "parameter" as const,
              id: featureSlotInputId(slot),
            })),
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
    bump("thread", n);
    setActiveScene("thread");
    return { ok: true };
  };

  return {
    handleHelix,
    handleThread,
  };
}
