/**
 * The authoring pools' tests (`./document-pools`): each pool is a pure
 * function of the CAD document, and the fixtures build documents exactly
 * as the pages' create actions commit them (the document-scene suite's
 * builder discipline):
 *
 * - the sketch pool lists every sketch verbatim and the authoring gate
 *   opens exactly at two (sweep needs profile + path; a loft needs two
 *   sections minimum);
 * - the thread's extrude-base enablement follows the document's features;
 * - the datum pools filter strictly by kind (axis for the helix form,
 *   plane for the split form) while the LEFT rail lists EVERY datum,
 *   including an unreadable payload as `kind: null` (the rail says so
 *   rather than vanishing);
 * - the sheet pool lists only sheet bodies, name verbatim;
 * - the parameter pool lists every parameter name verbatim;
 * - the boolean/duplicate body pool admits only computable-scene
 *   producers — the seeded plate's translate/rotate chain declines, a
 *   plain extrusion's output admits, and the duplicate module's reader
 *   agrees with the pool (the SAME computable-body predicate).
 */

import { describe, expect, it } from "vitest";
import {
  addBody,
  addDocumentDatum,
  addDocumentParameter,
  addDocumentSketch,
  addFeature,
  angle,
  createBodyId,
  createDatumId,
  createDocument,
  createDocumentId,
  createFeatureId,
  createParameterId,
  createSketchDocumentId,
  DATUM_FORMAT_VERSION,
  length,
  type CadDocument,
  type FeatureInputRef,
} from "@slopcad/cad-core";
import {
  createLineEntity,
  createRectangleEntity,
  createSketch,
  createSketchEntityId,
  serializeSketch,
  xyWorkplane,
} from "@slopcad/cad-sketch";

import {
  canAuthorSketchFeaturesOf,
  datumAxisOptionsOf,
  datumPlaneOptionsOf,
  featureProducedBodiesOf,
  hasExtrudeBaseOf,
  parameterNameOptionsOf,
  railDatumsOf,
  sheetOptionsOf,
  sketchOptionsOf,
} from "./document-pools";
import { duplicateSourceOptions } from "./duplicate";

const DOC = createDocumentId("doc_document_pools");
const PLATE_BODY = createBodyId("body_plate");
const HOLE_PARAMETER = createParameterId("param_hole_diameter");
const DEPTH_PARAMETER = createParameterId("param_depth1");
const EXTRUDE_BODY = createBodyId("body_stage1");
const EXTRUDE_FEATURE = createFeatureId("feat_stage1");
const EXTRUDE_SKETCH = createSketchDocumentId("skd_stage1");

function requireOk<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: { readonly message: string } },
): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.value;
}

/** A 20×15 rectangle on the XY workplane (the extrude profile). */
function rectangleSketchPayload(): Record<string, unknown> {
  const bottom = createSketchEntityId("skent_p-bottom");
  const right = createSketchEntityId("skent_p-right");
  const top = createSketchEntityId("skent_p-top");
  const left = createSketchEntityId("skent_p-left");
  const created = createSketch(
    xyWorkplane(),
    [
      createLineEntity(bottom, { x: 10, y: 10 }, { x: 30, y: 10 }),
      createLineEntity(right, { x: 30, y: 10 }, { x: 30, y: 25 }),
      createLineEntity(top, { x: 30, y: 25 }, { x: 10, y: 25 }),
      createLineEntity(left, { x: 10, y: 25 }, { x: 10, y: 10 }),
      createRectangleEntity(createSketchEntityId("skent_p-rect"), [
        bottom,
        right,
        top,
        left,
      ]),
    ],
    [],
  );
  if (!created.ok) throw new Error(created.error.message);
  return serializeSketch(created.value) as unknown as Record<string, unknown>;
}

/** Commits a plain extrude stage exactly as the page action does. */
function withExtrude(document: CadDocument): CadDocument {
  let next = requireOk(
    addDocumentSketch(document, {
      id: EXTRUDE_SKETCH,
      name: "sketch 0",
      sketch: rectangleSketchPayload(),
    }),
  ).document;
  next = requireOk(
    addDocumentParameter(next, {
      id: DEPTH_PARAMETER,
      name: "depth1",
      value: length(10),
    }),
  ).document;
  next = requireOk(
    addBody(next, { id: EXTRUDE_BODY, name: "stage 1" }),
  ).document;
  const inputs: readonly FeatureInputRef[] = [
    { kind: "sketch", id: EXTRUDE_SKETCH },
    { kind: "parameter", id: DEPTH_PARAMETER },
  ];
  return requireOk(
    addFeature(next, {
      id: EXTRUDE_FEATURE,
      kind: "extrude",
      inputs,
      outputs: [EXTRUDE_BODY],
    }),
  ).document;
}

/** The boot workbench document: the plate body plus its data-only
 * translate/rotate chain (producers that decline the operand). */
function bootPlateDocument(): CadDocument {
  let document = createDocument(DOC);
  document = requireOk(
    addBody(document, { id: PLATE_BODY, name: "plate" }),
  ).document;
  document = requireOk(
    addDocumentParameter(document, {
      id: HOLE_PARAMETER,
      name: "holeDiameter",
      value: length(8),
    }),
  ).document;
  const translateX = createParameterId("param_translate_x");
  const translateY = createParameterId("param_translate_y");
  const translateZ = createParameterId("param_translate_z");
  const translateFeature = createFeatureId("feat_translate_plate");
  let next = requireOk(
    addDocumentParameter(document, {
      id: translateX,
      name: "translate_x",
      value: length(0),
    }),
  ).document;
  next = requireOk(
    addDocumentParameter(next, {
      id: translateY,
      name: "translate_y",
      value: length(0),
    }),
  ).document;
  next = requireOk(
    addDocumentParameter(next, {
      id: translateZ,
      name: "translate_z",
      value: length(0),
    }),
  ).document;
  next = requireOk(
    addFeature(next, {
      id: translateFeature,
      kind: "translate",
      inputs: [
        { kind: "body", id: PLATE_BODY },
        { kind: "parameter", id: translateX },
        { kind: "parameter", id: translateY },
        { kind: "parameter", id: translateZ },
      ],
      outputs: [PLATE_BODY],
    }),
  ).document;
  const rotateZ = createParameterId("param_rotate_z");
  next = requireOk(
    addDocumentParameter(next, {
      id: rotateZ,
      name: "rotate_z",
      value: angle(0),
    }),
  ).document;
  return requireOk(
    addFeature(next, {
      id: createFeatureId("feat_rotate_plate"),
      kind: "rotate",
      inputs: [
        { kind: "body", id: PLATE_BODY },
        { kind: "feature", id: translateFeature },
        { kind: "parameter", id: rotateZ },
      ],
      outputs: [PLATE_BODY],
    }),
  ).document;
}

describe("sketchOptionsOf", () => {
  it("lists no sketches on the boot document", () => {
    expect(sketchOptionsOf(bootPlateDocument())).toEqual([]);
  });

  it("lists every document sketch verbatim, in commit order", () => {
    let document = bootPlateDocument();
    document = requireOk(
      addDocumentSketch(document, {
        id: createSketchDocumentId("skd_first"),
        name: "profile",
        sketch: rectangleSketchPayload(),
      }),
    ).document;
    document = requireOk(
      addDocumentSketch(document, {
        id: createSketchDocumentId("skd_second"),
        name: "path",
        sketch: rectangleSketchPayload(),
      }),
    ).document;
    expect(sketchOptionsOf(document)).toEqual([
      { id: "skd_first", name: "profile" },
      { id: "skd_second", name: "path" },
    ]);
  });
});

describe("canAuthorSketchFeaturesOf", () => {
  it("stays closed below two sketches", () => {
    const boot = bootPlateDocument();
    expect(canAuthorSketchFeaturesOf(boot)).toBe(false);
    const one = requireOk(
      addDocumentSketch(boot, {
        id: createSketchDocumentId("skd_only"),
        name: "profile",
        sketch: rectangleSketchPayload(),
      }),
    ).document;
    expect(canAuthorSketchFeaturesOf(one)).toBe(false);
  });

  it("opens at exactly two sketches", () => {
    let document = bootPlateDocument();
    document = requireOk(
      addDocumentSketch(document, {
        id: createSketchDocumentId("skd_first"),
        name: "profile",
        sketch: rectangleSketchPayload(),
      }),
    ).document;
    document = requireOk(
      addDocumentSketch(document, {
        id: createSketchDocumentId("skd_second"),
        name: "path",
        sketch: rectangleSketchPayload(),
      }),
    ).document;
    expect(canAuthorSketchFeaturesOf(document)).toBe(true);
  });
});

describe("hasExtrudeBaseOf", () => {
  it("is false while the document only carries the data-only chain", () => {
    expect(hasExtrudeBaseOf(bootPlateDocument())).toBe(false);
  });

  it("is true once a plain extrude exists", () => {
    expect(hasExtrudeBaseOf(withExtrude(bootPlateDocument()))).toBe(true);
  });
});

describe("datum pools", () => {
  function withDatums(document: CadDocument): CadDocument {
    let next = requireOk(
      addDocumentDatum(document, {
        id: createDatumId("dtm_plane"),
        name: "offset plane",
        datum: {
          formatVersion: DATUM_FORMAT_VERSION,
          datumType: "plane",
          definition: "originFrame",
          origin: [0, 0, 12],
          normal: [0, 0, 1],
          xAxis: [1, 0, 0],
        },
      }),
    ).document;
    next = requireOk(
      addDocumentDatum(next, {
        id: createDatumId("dtm_axis"),
        name: "through axis",
        datum: {
          formatVersion: DATUM_FORMAT_VERSION,
          datumType: "axis",
          definition: "twoPoints",
          first: [0, 0, 0],
          second: [0, 0, 10],
        },
      }),
    ).document;
    return next;
  }

  it("the axis pool admits axis-kind records only", () => {
    expect(datumAxisOptionsOf(withDatums(bootPlateDocument()))).toEqual([
      { id: "dtm_axis", name: "through axis" },
    ]);
  });

  it("the plane pool admits plane-kind records only", () => {
    expect(datumPlaneOptionsOf(withDatums(bootPlateDocument()))).toEqual([
      { id: "dtm_plane", name: "offset plane" },
    ]);
  });

  it("the rail lists every datum, and an unreadable payload says null", () => {
    const readable = withDatums(bootPlateDocument());
    // The rail's raw record: a datum whose stored payload no longer
    // parses (hand-built — addDocumentDatum would refuse it) — the rail
    // reports the record with `kind: null` rather than dropping it.
    const document: CadDocument = {
      ...readable,
      datums: [
        ...readable.datums,
        { id: createDatumId("dtm_raw"), name: "raw", datum: { garbage: true } },
      ],
    };
    expect(railDatumsOf(document)).toEqual([
      { id: "dtm_plane", name: "offset plane", kind: "plane" },
      { id: "dtm_axis", name: "through axis", kind: "axis" },
      { id: "dtm_raw", name: "raw", kind: null },
    ]);
  });
});

describe("sheetOptionsOf", () => {
  it("lists only sheet bodies, name verbatim", () => {
    let document = bootPlateDocument();
    document = requireOk(
      addBody(document, { id: EXTRUDE_BODY, name: "solid" }),
    ).document;
    document = requireOk(
      addBody(document, {
        id: createBodyId("body_sheet"),
        name: "surface",
        kind: "sheet",
      }),
    ).document;
    expect(sheetOptionsOf(document)).toEqual([
      { id: "body_sheet", name: "surface" },
    ]);
  });
});

describe("parameterNameOptionsOf", () => {
  it("lists every parameter name verbatim, in commit order", () => {
    expect(parameterNameOptionsOf(bootPlateDocument())).toEqual([
      "holeDiameter",
      "translate_x",
      "translate_y",
      "translate_z",
      "rotate_z",
    ]);
  });
});

describe("featureProducedBodiesOf", () => {
  it("declines the boot plate's data-only chain", () => {
    expect(featureProducedBodiesOf(bootPlateDocument())).toEqual([]);
  });

  it("admits a plain extrusion's output, name verbatim", () => {
    const document = withExtrude(bootPlateDocument());
    expect(featureProducedBodiesOf(document)).toEqual([
      { id: "body_stage1", name: "stage 1" },
    ]);
    // The duplicate dialog's source pool reads the SAME computable-body
    // predicate — a copy of a copy is legal input, the verb's iterative
    // use — so both pools agree on the same document.
    expect(duplicateSourceOptions(document)).toEqual(
      featureProducedBodiesOf(document),
    );
  });
});
