/**
 * The fixture executor stand-in's scoped refusal (the document-driven
 * translate check): the seeded plate's IN-PLACE display translate keeps
 * the pinned forced failure on a negative component, while a MOVE-BODY
 * translate — the kernel bridge's layout: a feature/body input, the x/y/z
 * triple, and a NEW output body — is never refused, because signed
 * offsets are legal on the real path (`solid.transform` carries them).
 */

import { describe, expect, it } from "vitest";
import {
  addBody,
  addDocumentParameter,
  addFeature,
  applyCommand,
  createBodyId,
  createFeatureId,
  createParameterId,
  length,
  type CadDocument,
} from "@slopcad/cad-core";

import { createWorkbenchSession } from "./workbench-document";
import { deriveWorkbenchRegenerationStates } from "./workbench-extended-document";

const TRANSLATE_X = createParameterId("param_translate_x");
const TRANSLATE_FEATURE = createFeatureId("feat_translate_plate");

function fixtureDocument(): CadDocument {
  return createWorkbenchSession(8).document;
}

/** Adds a move-body translate (-8, 0, 0) over the stage-1 extrude. */
function withMove(document: CadDocument): CadDocument {
  const moveParameters = [
    [createParameterId("param_move_x"), "moveX"],
    [createParameterId("param_move_y"), "moveY"],
    [createParameterId("param_move_z"), "moveZ"],
  ] as const;
  let next = document;
  for (const [id, name] of moveParameters) {
    const added = addDocumentParameter(next, { id, name, value: length(0) });
    if (!added.ok) throw new Error(added.error.message);
    next = added.value.document;
  }
  const body = addBody(next, {
    id: createBodyId("body_moved"),
    name: "moved",
  });
  if (!body.ok) throw new Error(body.error.message);
  next = body.value.document;
  const feature = addFeature(next, {
    id: createFeatureId("feat_move"),
    kind: "translate",
    inputs: [
      { kind: "body", id: createBodyId("body_plate") },
      ...moveParameters.map(([id]) => ({
        kind: "parameter" as const,
        id,
      })),
    ],
    outputs: [createBodyId("body_moved")],
  });
  if (!feature.ok) throw new Error(feature.error.message);
  return feature.value.document;
}

describe("the fixture executor's scoped negative-translation refusal", () => {
  it("the in-place display translate still fails on a negative component", () => {
    const document = fixtureDocument();
    const moved = applyCommand(document, {
      type: "parameter.set",
      id: TRANSLATE_X,
      value: length(-5),
    });
    if (!moved.ok) throw new Error(moved.error.message);
    const states = deriveWorkbenchRegenerationStates(moved.value);
    expect(states.get(TRANSLATE_FEATURE)?.state).toBe("failed");
  });

  it("a move-body translate with a negative offset is never refused", () => {
    const document = withMove(fixtureDocument());
    const moved = applyCommand(document, {
      type: "parameter.set",
      id: createParameterId("param_move_x"),
      value: length(-8),
    });
    if (!moved.ok) throw new Error(moved.error.message);
    const states = deriveWorkbenchRegenerationStates(moved.value);
    expect(states.get(createFeatureId("feat_move"))?.state).toBe("valid");
  });
});
