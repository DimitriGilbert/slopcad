/**
 * The SpringRep STEP exchange fixtures (integration sub-phase 2e): the
 * real committed wasm walked through the kernel's `importStep` /
 * `exportStep` extensions — the OCCT twin's test matrix over SpringRep's
 * own AP214 reader/writer. The round trip pins the native suite's
 * headline at the adapter surface (a filleted body's volume and face
 * NAMES survive to the exact band, judged through the `springrep-name/1`
 * topologySnapshot identities), the foreign-file read names its faces
 * after the read's deterministic default feature, an all-rejected read
 * answers the structured `step-import/no-solids` with the rejection
 * reasons verbatim, a sheet write surfaces SpringRep's own refusal
 * verbatim, and the malformed-byte matrix lands the structured
 * `step-import/*` codes. The byte round trip is deterministic — the fixed
 * writer emits no clock and no counter — and is pinned here.
 */

import {
  type ParseFailure,
  type ParseResult,
  type TopologySnapshot,
  angle,
  createBodyId,
  length,
} from "@slopcad/cad-core";
import {
  KERNEL_ERROR_CODES,
  assertVolumeClose,
  unwrapKernelResult,
} from "@slopcad/cad-kernel";
import { EXACT_VOLUME_TOLERANCE } from "@slopcad/cad-kernel/contract-suite";
import { describe, expect, it } from "vitest";

import {
  type SpringrepKernel,
  createSpringrepNodeRuntime,
  springrepKernelFromRuntime,
} from "./index";
import {
  STEP_EXPORT_ERROR_CODES,
  STEP_IMPORT_ERROR_CODES,
} from "./springrep-step";

/** Unwraps a successful parse result, carrying failures into the test. */
function unwrapParse<T, E extends ParseFailure>(
  result: ParseResult<T, E>,
  label: string,
): T {
  if (result.ok) return result.value;
  throw new Error(
    `${label} failed with ${result.error.code}: ${result.error.message}`,
  );
}

/** The fixture box's edges whose length is exactly `height` (the verticals). */
function verticalEdgesOf(snapshot: TopologySnapshot): readonly number[] {
  return snapshot.entities
    .filter(
      (entity) =>
        entity.kind === "edge" &&
        Math.abs((entity.geometry.lengthMm ?? 0) - 10) < 1e-9,
    )
    .map((entity) => entity.ordinal);
}

/** The sorted face-name identities a snapshot carries (the name-set judge). */
function faceNamesOf(snapshot: TopologySnapshot): readonly string[] {
  return snapshot.entities
    .filter((entity) => entity.kind === "face")
    .map((entity) => {
      const name = entity.identity?.data.name;
      if (typeof name !== "string") {
        throw new Error("a named face carries no springrep-name/1 identity");
      }
      return name;
    })
    .sort();
}

/**
 * The native suite's self-referencing-vertex mutant: one solid of the
 * written file is wounded so its read rejects with a structured reason.
 */
function selfReferencingVertex(text: string, needle: string): string {
  const lines = text.split("\n");
  const pointLine = lines.find(
    (line) => line.includes("=CARTESIAN_POINT(") && line.includes(needle),
  );
  if (pointLine === undefined) {
    throw new Error(`no cartesian point at ${needle}`);
  }
  const pointId = pointLine.split("=")[0];
  if (pointId === undefined) {
    throw new Error("the point line carries no id");
  }
  const vertexLine = lines.find(
    (line) =>
      line.includes("=VERTEX_POINT(") &&
      line.trimEnd().endsWith(`${pointId});`),
  );
  if (vertexLine === undefined) {
    throw new Error(`no vertex at ${pointId}`);
  }
  const vertexId = vertexLine.split("=")[0];
  if (vertexId === undefined) {
    throw new Error("the vertex line carries no id");
  }
  const mutant = `${vertexId}=VERTEX_POINT('',${vertexId});`;
  expect(text.includes(vertexLine)).toBe(true);
  return text.replace(vertexLine, mutant);
}

/** The native suite's foreign-file idiom: the writer marks its files. */
function asForeign(text: string): string {
  expect(text.includes("'springrep'")).toBe(true);
  return text.replaceAll("'springrep'", "'other-cad'");
}

/** A fresh kernel over the shared memoized node runtime. */
async function nodeKernel(): Promise<SpringrepKernel> {
  return springrepKernelFromRuntime(await createSpringrepNodeRuntime());
}

describe("springrep STEP exchange", () => {
  it("round-trips a filleted body with volume and face-name identities exact", async () => {
    const kernel = await nodeKernel();
    const target = unwrapKernelResult(
      kernel.createBox({
        width: length(30),
        depth: length(20),
        height: length(10),
        featureId: "plate",
      }),
      "createBox",
    );
    const beforeSnapshot = unwrapKernelResult(
      kernel.topologySnapshot(target, {
        bodyId: createBodyId("body_step_rt"),
        regeneration: 0,
      }),
      "snapshot before",
    );
    const verticals = verticalEdgesOf(beforeSnapshot);
    expect(verticals.length).toBe(4);
    const corner = verticals[0];
    if (corner === undefined) throw new Error("no corner edge");
    const filleted = unwrapKernelResult(
      kernel.fillet({ target, edges: [corner], radius: length(3) }),
      "fillet",
    );
    const volumeBefore = unwrapKernelResult(kernel.volume(filleted), "volume");
    const namesBefore = faceNamesOf(
      unwrapKernelResult(
        kernel.topologySnapshot(filleted, {
          bodyId: createBodyId("body_step_rt"),
          regeneration: 1,
        }),
        "snapshot of filleted",
      ),
    );
    expect(namesBefore.length).toBeGreaterThan(0);

    const bytes = unwrapParse(kernel.exportStep([filleted]), "exportStep");
    const text = new TextDecoder().decode(bytes);
    expect(text.startsWith("ISO-10303-21;")).toBe(true);
    expect(text.includes("AUTOMOTIVE_DESIGN")).toBe(true);
    expect(text.includes("plate.end")).toBe(true);

    const imported = unwrapParse(kernel.importStep(bytes), "importStep");
    expect(imported.solids.length).toBe(1);
    expect(imported.solids[0]?.origin).toBe("imported-step");
    const roundTripped = imported.solids[0]?.solid;
    if (roundTripped === undefined) throw new Error("no imported solid");
    assertVolumeClose(
      unwrapKernelResult(kernel.volume(roundTripped), "round-trip volume"),
      volumeBefore,
      EXACT_VOLUME_TOLERANCE,
    );
    // The face NAMES survive exactly — the same `springrep-name/1`
    // identity set (ranked names included: ranks are geometry-derived and
    // the geometry round-trips to the exact band).
    expect(
      faceNamesOf(
        unwrapKernelResult(
          kernel.topologySnapshot(roundTripped, {
            bodyId: createBodyId("body_step_rt"),
            regeneration: 0,
          }),
          "snapshot of imported",
        ),
      ),
    ).toEqual(namesBefore);
  });

  it("names a foreign file's faces after the read's default feature and keeps own names", async () => {
    const kernel = await nodeKernel();
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(30),
        depth: length(20),
        height: length(10),
        featureId: "plate",
      }),
      "createBox",
    );
    const bytes = unwrapParse(kernel.exportStep([box]), "exportStep");
    const text = new TextDecoder().decode(bytes);
    const foreign = new TextEncoder().encode(asForeign(text));

    const imported = unwrapParse(kernel.importStep(foreign), "importStep");
    expect(imported.solids.length).toBe(1);
    const solid = imported.solids[0]?.solid;
    if (solid === undefined) throw new Error("no imported solid");
    const names = faceNamesOf(
      unwrapKernelResult(
        kernel.topologySnapshot(solid, {
          bodyId: createBodyId("body_step_foreign"),
          regeneration: 0,
        }),
        "snapshot of foreign import",
      ),
    );
    // No feature rides the mirrored `importStep(bytes)` surface, so the
    // wrapper's own op name is the feature: `step.read.face_<i>` in
    // placement order.
    expect(names).toEqual([
      "step.read.face_0",
      "step.read.face_1",
      "step.read.face_2",
      "step.read.face_3",
      "step.read.face_4",
      "step.read.face_5",
    ]);

    // An own-file read keeps its names whatever the feature would say.
    const own = unwrapParse(kernel.importStep(bytes), "own importStep");
    const ownSolid = own.solids[0]?.solid;
    if (ownSolid === undefined) throw new Error("no own imported solid");
    const ownNames = faceNamesOf(
      unwrapKernelResult(
        kernel.topologySnapshot(ownSolid, {
          bodyId: createBodyId("body_step_foreign"),
          regeneration: 0,
        }),
        "snapshot of own import",
      ),
    );
    expect(ownNames).toContain("plate.end");
    expect(ownNames.some((name) => name.startsWith("step.read."))).toBe(false);
  });

  it("answers an all-rejected read with step-import/no-solids and the reasons verbatim", async () => {
    const kernel = await nodeKernel();
    // The native suite's centred plate: the corner vertex at x = -30 is
    // the mutant's needle.
    const plate = unwrapKernelResult(
      kernel.extrude({
        loop: [
          { kind: "line", start: [-30, -20], end: [30, -20] },
          { kind: "line", start: [30, -20], end: [30, 20] },
          { kind: "line", start: [30, 20], end: [-30, 20] },
          { kind: "line", start: [-30, 20], end: [-30, -20] },
        ],
        height: length(8),
        direction: 1,
        placement: {
          rotation: { axis: [0, 0, 1], angle: angle(0) },
          translation: { x: length(0), y: length(0), z: length(0) },
        },
        featureId: "plate",
      }),
      "extrude plate",
    );
    const bytes = unwrapParse(kernel.exportStep([plate]), "exportStep");
    const mutant = selfReferencingVertex(
      new TextDecoder().decode(bytes),
      "-30",
    );
    const result = kernel.importStep(new TextEncoder().encode(mutant));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      // The wrapper's `kernel/step-empty` verdict refines to the code the
      // OCCT twin answers for an import that comes up empty of solids —
      // `step-import/no-solids` — with every rejection reason verbatim.
      expect(result.error.code).toBe(STEP_IMPORT_ERROR_CODES.noSolids);
      expect(result.error.message).toContain("refers to itself");
      expect(result.error.message).toContain("#");
    }
  });

  it("surfaces a sheet-write refusal verbatim as the structured unsupported code", async () => {
    const kernel = await nodeKernel();
    // The sheet variant of extrude composes the open wall sheet (the
    // adapter's tracked sheet body kind) — the write's refusal target.
    const sheet = unwrapKernelResult(
      kernel.extrude({
        loop: [
          { kind: "line", start: [-15, -10], end: [15, -10] },
          { kind: "line", start: [15, -10], end: [15, 10] },
          { kind: "line", start: [15, 10], end: [-15, 10] },
          { kind: "line", start: [-15, 10], end: [-15, -10] },
        ],
        height: length(10),
        direction: 1,
        placement: {
          rotation: { axis: [0, 0, 1], angle: angle(0) },
          translation: { x: length(0), y: length(0), z: length(0) },
        },
        sheet: true,
      }),
      "sheet extrude",
    );
    const result = kernel.exportStep([sheet]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      // SpringRep's own structured refusal, message verbatim — surfaced
      // as the kernel-level half of the export union, never re-coded.
      expect(result.error.code).toBe(KERNEL_ERROR_CODES.unsupportedOperation);
      expect(result.error.message).toContain("is a sheet");
    }
  });

  it("rejects the empty list, foreign handles, and non-default settings with structured codes", async () => {
    const kernel = await nodeKernel();
    const emptyExport = kernel.exportStep([]);
    expect(emptyExport.ok).toBe(false);
    if (!emptyExport.ok) {
      expect(emptyExport.error.code).toBe(STEP_EXPORT_ERROR_CODES.empty);
    }

    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(5),
        depth: length(5),
        height: length(5),
        featureId: "cube",
      }),
      "createBox",
    );
    const otherKernel = await nodeKernel();
    const foreign = otherKernel.exportStep([box]);
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) {
      expect(foreign.error.code).toBe(KERNEL_ERROR_CODES.solidNotOwned);
    }

    const minted = unwrapKernelResult(
      otherKernel.createBox({
        width: length(5),
        depth: length(5),
        height: length(5),
        featureId: "cube",
      }),
      "createBox (other instance)",
    );
    otherKernel.dispose(minted);
    const disposed = otherKernel.exportStep([minted]);
    expect(disposed.ok).toBe(false);
    if (!disposed.ok) {
      expect(disposed.error.code).toBe(KERNEL_ERROR_CODES.solidNotOwned);
    }

    const unit = kernel.exportStep([box], { unit: "INCH" });
    expect(unit.ok).toBe(false);
    if (!unit.ok) {
      expect(unit.error.code).toBe(STEP_EXPORT_ERROR_CODES.invalidUnit);
    }
    const schema = kernel.exportStep([box], { schema: "AP203" });
    expect(schema.ok).toBe(false);
    if (!schema.ok) {
      expect(schema.error.code).toBe(STEP_EXPORT_ERROR_CODES.invalidSchema);
    }
    // The explicit defaults are accepted no-ops.
    const defaults = kernel.exportStep([box], {
      unit: "MM",
      schema: "AP214IS",
    });
    expect(defaults.ok).toBe(true);
  });

  it("exports identical bytes for identical solids", async () => {
    const kernel = await nodeKernel();
    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(30),
        depth: length(20),
        height: length(10),
        featureId: "plate",
      }),
      "createBox",
    );
    const first = new TextDecoder().decode(
      unwrapParse(kernel.exportStep([box]), "exportStep"),
    );
    const second = new TextDecoder().decode(
      unwrapParse(kernel.exportStep([box]), "exportStep again"),
    );
    expect(second).toBe(first);
  });

  it("lands the malformed-byte matrix on the structured step-import codes", async () => {
    const kernel = await nodeKernel();
    const empty = kernel.importStep(new Uint8Array(0));
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe(STEP_IMPORT_ERROR_CODES.empty);

    const garbage = kernel.importStep(
      new TextEncoder().encode("this is not a STEP file"),
    );
    expect(garbage.ok).toBe(false);
    if (!garbage.ok) {
      expect(garbage.error.code).toBe(STEP_IMPORT_ERROR_CODES.malformed);
    }

    const undecodable = kernel.importStep(
      new Uint8Array([0x00, 0xff, 0xfe, 0x9f]),
    );
    expect(undecodable.ok).toBe(false);
    if (!undecodable.ok) {
      expect(undecodable.error.code).toBe(STEP_IMPORT_ERROR_CODES.malformed);
    }

    const box = unwrapKernelResult(
      kernel.createBox({
        width: length(30),
        depth: length(20),
        height: length(10),
        featureId: "plate",
      }),
      "createBox",
    );
    const text = new TextDecoder().decode(
      unwrapParse(kernel.exportStep([box]), "exportStep"),
    );
    const truncated = kernel.importStep(
      new TextEncoder().encode(text.slice(0, Math.floor(text.length / 2))),
    );
    expect(truncated.ok).toBe(false);
    if (!truncated.ok) {
      expect(truncated.error.code).toBe(STEP_IMPORT_ERROR_CODES.truncated);
    }

    // A syntactically accepted file with an empty data section:
    // SpringRep's own "the file holds no solids" verdict, refined to
    // no-solids verbatim.
    const headerOnly =
      "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('x'),'2;1');\nFILE_NAME('a','',(''),(''),'','springrep','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n";
    const noSolids = kernel.importStep(new TextEncoder().encode(headerOnly));
    expect(noSolids.ok).toBe(false);
    if (!noSolids.ok) {
      expect(noSolids.error.code).toBe(STEP_IMPORT_ERROR_CODES.noSolids);
      expect(noSolids.error.message).toContain("the file holds no solids");
    }

    // A byte-order mark is tolerated by the structural gate and STRIPPED
    // before the wire call: a BOM-prefixed file imports like its BOM-less
    // twin (the wrapper's lexer judges byte 0 itself).
    const bom = kernel.importStep(new TextEncoder().encode(`\uFEFF${text}`));
    expect(bom.ok).toBe(true);
    if (bom.ok) {
      expect(bom.value.solids).toHaveLength(1);
    }

    // Valid header, undecodable bytes AFTER it: the lenient decode leaves
    // a replacement character in the payload, which the byte gates refuse
    // with the same malformed code as undecodable input — post-header
    // invalid bytes cannot ride through as replacement characters in
    // string payloads.
    const invalidAfterHeader = kernel.importStep(
      new Uint8Array([...new TextEncoder().encode("ISO-10303-21;\n"), 0xe9]),
    );
    expect(invalidAfterHeader.ok).toBe(false);
    if (!invalidAfterHeader.ok) {
      expect(invalidAfterHeader.error.code).toBe(
        STEP_IMPORT_ERROR_CODES.malformed,
      );
      expect(invalidAfterHeader.error.message).toContain("not decodable text");
    }
  });

  it("imports a multi-solid file into per-file solids in placement order", async () => {
    const kernel = await nodeKernel();
    const first = unwrapKernelResult(
      kernel.createBox({
        width: length(10),
        depth: length(10),
        height: length(10),
        featureId: "first",
      }),
      "createBox first",
    );
    const moved = unwrapKernelResult(
      kernel.transform(
        unwrapKernelResult(
          kernel.createBox({
            width: length(10),
            depth: length(10),
            height: length(10),
            featureId: "second",
          }),
          "createBox second",
        ),
        { x: length(100), y: length(0), z: length(0) },
      ),
      "transform",
    );
    const bytes = unwrapParse(kernel.exportStep([first, moved]), "exportStep");
    const imported = unwrapParse(kernel.importStep(bytes), "importStep");
    expect(imported.solids.length).toBe(2);
    const volumes = imported.solids.map((solid) =>
      unwrapKernelResult(kernel.volume(solid.solid), "imported volume"),
    );
    assertVolumeClose(volumes[0] ?? 0, 1000, EXACT_VOLUME_TOLERANCE);
    assertVolumeClose(volumes[1] ?? 0, 1000, EXACT_VOLUME_TOLERANCE);
    // Both name families survived the file.
    const names = imported.solids.flatMap((solid) =>
      faceNamesOf(
        unwrapKernelResult(
          kernel.topologySnapshot(solid.solid, {
            bodyId: createBodyId("body_step_pair"),
            regeneration: 0,
          }),
          "snapshot of pair member",
        ),
      ),
    );
    expect(names).toContain("first.start");
    expect(names).toContain("second.start");
  });
});
