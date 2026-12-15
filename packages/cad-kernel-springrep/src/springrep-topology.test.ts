/**
 * The SpringRep persistent-topology suite (integration sub-phase 2d): the
 * adapter-level mirror of `cad-kernel-occt`'s identity experiments
 * (`topology-identity.test.ts`) and the name-resolution protocol tests
 * (`reference-resolution.test.ts`), run through the real committed wasm.
 *
 * What each block pins, and the OCCT experiment it mirrors:
 *
 * - snapshot determinism and occurrence collapse — the wrapper's
 *   arena-is-the-walk discipline (OCCT's experiment (j)): the box
 *   enumerates 6/12/8 collapsed entities with correct edge→face adjacency,
 *   the cylinder's seam lists its face twice, and two snapshot calls
 *   answer byte-identically.
 * - name survival — SpringRep's native history rules at work (OCCT's
 *   Phase N1/N2 findings, native here): the bore wall keeps the boring
 *   feature's name through the difference, a fillet mints its
 *   `<feature>.round_<i>` blend names while untouched faces keep theirs,
 *   and a union MERGES names (the multi-name face is first-class: the
 *   merged face carries both features' names).
 * - identity stability across rebuild — the anti-OCCT-hash experiment
 *   ((a)/(c)): the hash regime died at every rebuild; construction names
 *   do not. Two FRESH kernel instances building the same body mint equal
 *   identity payloads, and a dimension edit keeps every name.
 * - the cad-core round trip — the persistent-selection money path:
 *   `mintTopologyReference` → dispose/rebuild →
 *   `resolveDocumentReference` through {@link springrepTopologyView} →
 *   `valid` at the entity's ordinal, and honestly `missing` when a body is
 *   rebuilt under a different feature's name.
 * - tie disambiguation — OCCT's sphere-pole ranking, native: two entities
 *   sharing one base name are suffixed `#<rank>` by body-relative
 *   geometry, stable across rebuilds, and the pure ranking rule refuses to
 *   guess when geometry cannot separate a tie.
 * - the structured refusals and the worker-protocol shape: the snapshot
 *   is `persistentTopology`/`springrep-name/1` at every level, a disposed
 *   or foreign handle and a sheet body fail structurally (the view
 *   reporting null — the honest `missing`), and every field survives the
 *   wire's JSON discipline unchanged.
 */

import {
  addBody,
  addFeature,
  angle,
  createBodyId,
  createDocument,
  createDocumentId,
  createFeatureId,
  createReferenceId,
  length,
  mintTopologyReference,
  parseTopologyReference,
  referenceProvenance,
  resolveDocumentReference,
  resolveTopologyReference,
  serializeTopologyReference,
  topologyIdentityPayloadEqual,
  type BodyId,
  type TopologyEntityReference,
  type TopologySnapshot,
} from "@slopcad/cad-core";
import {
  type KernelSolid,
  type ProfilePlacementInput,
  expectKernelFailure,
  unwrapKernelResult,
} from "@slopcad/cad-kernel";
import { describe, expect, it } from "vitest";
import type { SpringrepTopology } from "./springrep-commands";

import {
  createSpringrepKernel,
  type SpringrepKernel,
} from "./springrep-kernel";
import {
  SPRINGREP_NAME_SCHEMA,
  springrepRankDuplicateNames,
  springrepSnapshot,
  springrepTopologyView,
} from "./springrep-topology";

/** The identity profile placement (the fixtures' world frame). */
const IDENTITY_PLACEMENT: ProfilePlacementInput = {
  rotation: { axis: [0, 0, 1], angle: angle(0) },
  translation: { x: length(0), y: length(0), z: length(0) },
};

const plateBody = createBodyId("body_topo_plate");

/**
 * Asserts every numeric leaf of one snapshot entity's geometry is finite
 * and that no present leaf is `undefined` — the local half of the
 * round-trip test's teeth. The JSON-form equality below cannot catch
 * either defect on its own: JSON.stringify renders NaN/Infinity as
 * `null`, drops undefined object keys, and nulls undefined array
 * elements, and it does so identically on both sides of the comparison,
 * so a broken leaf would ride through as an equal-but-corrupted pair.
 * This walk is what fails it (modulo ±0, the protocol's only legitimate
 * canonicalization, which JSON also normalizes). A present-but-undefined
 * leaf counts as corruption: the producer omits undocumented fields
 * entirely rather than setting them to undefined, so a visited key whose
 * value is undefined means the descriptor data went bad.
 */
function assertAllGeometryLeavesFinite(
  geometry: TopologySnapshot["entities"][number]["geometry"],
  label: string,
): void {
  const walk = (value: unknown, path: string): void => {
    // `Object.entries` visits only present keys, so reaching here with
    // undefined means a present-but-undefined leaf (or an explicitly
    // undefined array element) — corruption JSON.stringify would drop or
    // null identically on both sides of the comparison.
    if (value === undefined) {
      throw new Error(
        `${label}: geometry leaf ${path} is undefined (the contract promises no undefined leaves in outputs).`,
      );
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw new Error(
          `${label}: geometry leaf ${path} is ${String(value)} (the contract promises no NaN/Infinity in outputs).`,
        );
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((entry, index) => walk(entry, `${path}[${String(index)}]`));
      return;
    }
    if (typeof value === "object" && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        walk(entry, `${path}.${key}`);
      }
    }
  };
  walk(geometry, "geometry");
}

function box(
  kernel: SpringrepKernel,
  width = 30,
  depth = 20,
  height = 10,
  featureId?: string,
): KernelSolid {
  return unwrapKernelResult(
    kernel.createBox({
      width: length(width),
      depth: length(depth),
      height: length(height),
      ...(featureId === undefined ? {} : { featureId }),
    }),
    "box fixture",
  );
}

function cylinder(
  kernel: SpringrepKernel,
  radius: number,
  height: number,
  featureId?: string,
): KernelSolid {
  return unwrapKernelResult(
    kernel.createCylinder({
      radius: length(radius),
      height: length(height),
      ...(featureId === undefined ? {} : { featureId }),
    }),
    "cylinder fixture",
  );
}

function moved(
  kernel: SpringrepKernel,
  solid: KernelSolid,
  x: number,
  y = 0,
  z = 0,
): KernelSolid {
  return unwrapKernelResult(
    kernel.transform(solid, { x: length(x), y: length(y), z: length(z) }),
    "transform fixture",
  );
}

/** The plate-with-bore scene: 30×20×10 plate, ⌀8 bore at (15, 10). */
function plateWithBore(
  kernel: SpringrepKernel,
  plateFeature = "plate",
  boreFeature = "bore",
): KernelSolid {
  const plate = box(kernel, 30, 20, 10, plateFeature);
  const bore = moved(kernel, cylinder(kernel, 4, 10, boreFeature), 15, 10, 0);
  return unwrapKernelResult(kernel.subtract(plate, [bore]), "subtract");
}

function snapshotOf(
  kernel: SpringrepKernel,
  solid: KernelSolid,
  bodyId: BodyId = plateBody,
  regeneration = 0,
): TopologySnapshot {
  return unwrapKernelResult(
    kernel.topologySnapshot(solid, { bodyId, regeneration }),
    "topologySnapshot",
  );
}

/** The snapshot entity of `kind` whose identity name is exactly `name`. */
function entityNamed(
  snapshot: TopologySnapshot,
  kind: "face" | "edge" | "vertex",
  name: string,
): { ordinal: number; areaMm2?: number; lengthMm?: number } {
  const entity = snapshot.entities.find(
    (candidate) =>
      candidate.kind === kind && candidate.identity?.data.name === name,
  );
  if (entity === undefined) {
    const present = snapshot.entities
      .filter((candidate) => candidate.kind === kind)
      .map((candidate) => candidate.identity?.data.name);
    throw new Error(
      `no ${kind} named ${name} (present: ${JSON.stringify(present)})`,
    );
  }
  return {
    ordinal: entity.ordinal,
    areaMm2: entity.geometry.areaMm2,
    lengthMm: entity.geometry.lengthMm,
  };
}

/** The identity names of one kind, in snapshot order. */
function namesOf(
  snapshot: TopologySnapshot,
  kind: "face" | "edge" | "vertex",
): (string | undefined)[] {
  return snapshot.entities
    .filter((entity) => entity.kind === kind)
    .map((entity) => {
      const name = entity.identity?.data.name;
      return typeof name === "string" ? name : undefined;
    });
}

/** The minted reference of one kind, or a test failure. */
function referenceOfKind(
  minted: readonly TopologyEntityReference[],
  kind: "face" | "edge" | "vertex",
): TopologyEntityReference {
  const reference = minted.find((entry) => entry.kind === kind);
  if (reference === undefined) {
    throw new Error(`no ${kind} reference was minted`);
  }
  return reference;
}

describe("springrep topology snapshots (phase 2d)", () => {
  it("deterministically enumerates the box 6/12/8 with correct edge→face adjacency", async () => {
    const kernel = await createSpringrepKernel();
    const solid = box(kernel, 30, 20, 10, "plate");
    const first = snapshotOf(kernel, solid);
    const second = snapshotOf(kernel, solid);
    // Two calls answer byte-identically (the arena walk's determinism).
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(first.persistentTopology).toBe(true);
    expect(first.identitySchemas).toEqual([SPRINGREP_NAME_SCHEMA]);
    expect(first.bodyId).toBe(plateBody);
    const faces = first.entities.filter((entity) => entity.kind === "face");
    const edges = first.entities.filter((entity) => entity.kind === "edge");
    const vertices = first.entities.filter(
      (entity) => entity.kind === "vertex",
    );
    expect(faces).toHaveLength(6);
    expect(edges).toHaveLength(12);
    expect(vertices).toHaveLength(8);
    // Every face carries its construction name; the caps are start/end,
    // the sides the block's u/v extremum roles.
    expect([...namesOf(first, "face")].sort()).toEqual(
      [
        "plate.start",
        "plate.end",
        "plate.u_min",
        "plate.u_max",
        "plate.v_min",
        "plate.v_max",
      ].sort(),
    );
    // The dual anchor: the top face sits at absolute z = 10, exactly half
    // a height above the body's centre of mass (the box's middle).
    const top = entityNamed(first, "face", "plate.end");
    const topEntity = first.entities.find(
      (entity) => entity.kind === "face" && entity.ordinal === top.ordinal,
    );
    expect(topEntity?.geometry.areaMm2).toBeCloseTo(600, 6);
    const topCentroid = topEntity?.geometry.centroidAbsoluteMm;
    expect(topCentroid?.[0]).toBeCloseTo(15, 6);
    expect(topCentroid?.[1]).toBeCloseTo(10, 6);
    expect(topCentroid?.[2]).toBeCloseTo(10, 6);
    const topRelative = topEntity?.geometry.centroidRelativeMm;
    expect(topRelative?.[0]).toBeCloseTo(0, 9);
    expect(topRelative?.[1]).toBeCloseTo(0, 9);
    expect(topRelative?.[2]).toBeCloseTo(5, 6);
    // Edge→face adjacency: an edge's name is the sorted pair (multiset)
    // of its faces' renderings, and every part names a real face.
    const faceNames = new Set(namesOf(first, "face"));
    for (const edge of edges) {
      const parts = String(edge.identity?.data.name).split("|");
      expect(parts).toHaveLength(2);
      for (const part of parts) expect(faceNames.has(part)).toBe(true);
      expect([...parts].sort().join("|")).toBe(parts.join("|"));
    }
    // Vertices: the sorted set of the three meeting faces each.
    for (const vertex of vertices) {
      const parts = String(vertex.identity?.data.name).split("&");
      expect(parts).toHaveLength(3);
      for (const part of parts) expect(faceNames.has(part)).toBe(true);
    }
    // Vertices carry the dual-anchored point pair (the corner's exact
    // absolute position and its body-relative form).
    const corner = first.entities.find(
      (entity) =>
        entity.kind === "vertex" &&
        entity.identity?.data.name === "plate.end&plate.u_max&plate.v_max",
    );
    expect(corner?.geometry.pointAbsoluteMm).toEqual([30, 20, 10]);
    expect(corner?.geometry.pointRelativeMm).toEqual([15, 10, 5]);
  });

  it("keeps the wire's occurrence collapse: seam edges repeat their face, circle edges one vertex", async () => {
    const kernel = await createSpringrepKernel();
    const solid = cylinder(kernel, 4, 10, "bore");
    const snapshot = snapshotOf(kernel, solid);
    const faces = snapshot.entities.filter((entity) => entity.kind === "face");
    const edges = snapshot.entities.filter((entity) => entity.kind === "edge");
    const vertices = snapshot.entities.filter(
      (entity) => entity.kind === "vertex",
    );
    // Three faces (start, end, side), three edges (two circles + the
    // seam), two vertices (one per circle's single seam point).
    expect(faces).toHaveLength(3);
    expect(edges).toHaveLength(3);
    expect(vertices).toHaveLength(2);
    // The seam lists its face twice; the circles pair the side with a cap.
    expect(
      entityNamed(snapshot, "edge", "bore.side|bore.side").lengthMm,
    ).toBeCloseTo(10, 6);
    expect(
      entityNamed(snapshot, "edge", "bore.side|bore.start").lengthMm,
    ).toBeCloseTo(8 * Math.PI, 6);
    expect(
      entityNamed(snapshot, "edge", "bore.end|bore.side").lengthMm,
    ).toBeCloseTo(8 * Math.PI, 6);
    // The wall's area is the exact 2πr·h lateral.
    expect(entityNamed(snapshot, "face", "bore.side").areaMm2).toBeCloseTo(
      2 * Math.PI * 4 * 10,
      6,
    );
    // A cylinder face is NOT radius-typed by this producer: the
    // documented cylinderRadiusMm omission (see the module doc).
    const wall = snapshot.entities.find(
      (entity) =>
        entity.kind === "face" && entity.identity?.data.name === "bore.side",
    );
    expect(wall?.geometry.cylinderRadiusMm).toBeUndefined();
    // Edges carry the primary measure only — no edge position exists on
    // the wire to dual-anchor (the second documented omission).
    for (const edge of edges) {
      expect(edge.geometry.centroidAbsoluteMm).toBeUndefined();
      expect(edge.geometry.centroidRelativeMm).toBeUndefined();
    }
  });

  it("survives operations with SpringRep's history rules: bore wall through the difference", async () => {
    const kernel = await createSpringrepKernel();
    const drilled = plateWithBore(kernel);
    const snapshot = snapshotOf(kernel, drilled);
    // Seven faces: the plate's six (the top/bottom trimmed by the bore)
    // plus the bore wall, which keeps ITS OWN feature's name.
    expect(
      snapshot.entities.filter((entity) => entity.kind === "face"),
    ).toHaveLength(7);
    const wall = entityNamed(snapshot, "face", "bore.side");
    expect(wall.areaMm2).toBeCloseTo(2 * Math.PI * 4 * 10, 6);
    // The plate faces keep their names; the trim is a reshape, not a
    // rename (600 − π·4² measured exactly).
    expect(entityNamed(snapshot, "face", "plate.start").areaMm2).toBeCloseTo(
      600 - Math.PI * 16,
      6,
    );
    expect(namesOf(snapshot, "face")).toContain("plate.u_min");
    // The bore's caps died with the material they bounded — no
    // "bore.start"/"bore.end" faces exist.
    expect(namesOf(snapshot, "face")).not.toContain("bore.start");
    expect(namesOf(snapshot, "face")).not.toContain("bore.end");
  });

  it("mints blend names on fillet faces while untouched faces keep theirs", async () => {
    const kernel = await createSpringrepKernel();
    const target = box(kernel);
    const base = snapshotOf(kernel, target);
    // A vertical edge: its length is the box height (10 mm).
    const vertical = base.entities.find(
      (entity) =>
        entity.kind === "edge" &&
        entity.geometry.lengthMm !== undefined &&
        Math.abs(entity.geometry.lengthMm - 10) < 1e-6,
    );
    expect(vertical).toBeDefined();
    const rounded = unwrapKernelResult(
      kernel.fillet({
        target,
        edges: [vertical?.ordinal ?? 0],
        radius: length(3),
        featureId: "edge_round",
      }),
      "fillet",
    );
    const snapshot = snapshotOf(kernel, rounded);
    // The blend faces are minted under the fillet's OWN feature with the
    // round_<i> roles; the untouched faces keep their box names.
    const blendNames = namesOf(snapshot, "face").filter((name) =>
      name?.startsWith("edge_round."),
    );
    expect(
      blendNames.some((name) => /^edge_round\.round_\d+$/.test(name ?? "")),
    ).toBe(true);
    expect(namesOf(snapshot, "face")).toContain("box.start");
    expect(namesOf(snapshot, "face")).toContain("box.end");
  });

  it("unions names on merged faces: both features' names on one face", async () => {
    const kernel = await createSpringrepKernel();
    const alpha = box(kernel, 20, 20, 10, "alpha");
    const beta = moved(kernel, box(kernel, 20, 20, 10, "beta"), 10, 0, 0);
    const merged = unwrapKernelResult(kernel.union([alpha, beta]), "union");
    const snapshot = snapshotOf(kernel, merged);
    // The overlap produces a plain 30×20×10 box whose coplanar faces
    // MERGED, carrying the union of both features' names — the multi-name
    // face is the identity payload's first-class case.
    expect(
      entityNamed(snapshot, "face", "alpha.start|beta.start").areaMm2,
    ).toBeCloseTo(600, 6);
    expect(
      entityNamed(snapshot, "face", "alpha.end|beta.end").areaMm2,
    ).toBeCloseTo(600, 6);
    expect(
      entityNamed(snapshot, "face", "alpha.v_min|beta.v_min").areaMm2,
    ).toBeCloseTo(300, 6);
    // The un-merged outer walls keep their single features' names.
    expect(entityNamed(snapshot, "face", "alpha.u_min").areaMm2).toBeCloseTo(
      200,
      6,
    );
    expect(entityNamed(snapshot, "face", "beta.u_max").areaMm2).toBeCloseTo(
      200,
      6,
    );
  });

  it("mints identical identity payloads on two fresh kernel instances (names are not allocation-derived)", async () => {
    const first = await createSpringrepKernel();
    const second = await createSpringrepKernel();
    const snapA = snapshotOf(first, plateWithBore(first));
    const snapB = snapshotOf(second, plateWithBore(second));
    // The anti-hash finding: OCCT's shape hashes were a completely fresh
    // set at every rebuild; construction names are equal, entity for
    // entity, across the two independent build lineages.
    expect(namesOf(snapB, "face")).toEqual(namesOf(snapA, "face"));
    expect(namesOf(snapB, "edge")).toEqual(namesOf(snapA, "edge"));
    expect(namesOf(snapB, "vertex")).toEqual(namesOf(snapA, "vertex"));
    // The measured geometry agrees to the exact-BREP band as well.
    for (let index = 0; index < snapA.entities.length; index += 1) {
      const a = snapA.entities[index];
      const b = snapB.entities[index];
      const measureA = a?.geometry.areaMm2 ?? a?.geometry.lengthMm ?? 0;
      const measureB = b?.geometry.areaMm2 ?? b?.geometry.lengthMm ?? 0;
      expect(measureB).toBeCloseTo(measureA, 9);
    }
    // And a dimension edit keeps every name (names are dimension-free).
    const bigger = box(first, 42, 20, 6, "plate");
    expect(namesOf(snapshotOf(first, bigger), "face")).toEqual(
      namesOf(snapshotOf(first, box(first, 30, 20, 10, "plate")), "face"),
    );
  });

  it("round-trips a persistent reference through cad-core across a dispose/rebuild cycle", async () => {
    const kernel = await createSpringrepKernel();
    let document = createDocument(createDocumentId("doc_topo"));
    const added = addBody(document, { id: plateBody, name: "Plate" });
    if (!added.ok) throw new Error(added.error.message);
    document = added.value.document;
    const feature = addFeature(document, {
      id: createFeatureId("feat_plate"),
      kind: "box",
      inputs: [],
      outputs: [plateBody],
    });
    if (!feature.ok) throw new Error(feature.error.message);
    document = feature.value.document;
    const provenance = referenceProvenance(document, plateBody);
    if (!provenance.ok) throw new Error(provenance.error.message);

    const v1 = box(kernel, 30, 20, 10, "plate");
    const v1Snapshot = snapshotOf(kernel, v1, plateBody, 1);
    // Mint face, edge, and vertex references — one per kind, the (kind,
    // ordinal) addresses the snapshot reported.
    const minted: TopologyEntityReference[] = [];
    for (const [kind, name] of [
      ["face", "plate.end"],
      ["edge", "plate.end|plate.u_max"],
      ["vertex", "plate.end&plate.u_max&plate.v_max"],
    ] as const) {
      const reference = mintTopologyReference(
        v1Snapshot,
        entityNamed(v1Snapshot, kind, name).ordinal,
        provenance.value,
        { id: createReferenceId(`ref_topo_${kind}`), kind },
      );
      if (!reference.ok) throw new Error(reference.error.message);
      expect(reference.value.identity).toEqual({
        kernelId: "springrep",
        schema: SPRINGREP_NAME_SCHEMA,
        data: { name },
      });
      minted.push(reference.value);
    }
    // Dispose the build-1 solid; rebuild the body at regeneration 2.
    kernel.dispose(v1);
    const v2 = box(kernel, 42, 20, 6, "plate");
    const v2Snapshot = snapshotOf(kernel, v2, plateBody, 2);
    const view = springrepTopologyView(kernel, {
      regeneration: 2,
      bodies: new Map([[plateBody, v2]]),
    });
    for (const [kind, name] of [
      ["face", "plate.end"],
      ["edge", "plate.end|plate.u_max"],
      ["vertex", "plate.end&plate.u_max&plate.v_max"],
    ] as const) {
      const reference = referenceOfKind(minted, kind);
      // Through the serialized form, as a document stores it.
      const parsed = parseTopologyReference(
        JSON.parse(JSON.stringify(serializeTopologyReference(reference))),
      );
      if (!parsed.ok) throw new Error(parsed.error.message);
      const resolved = resolveDocumentReference(document, parsed.value, view);
      if (!resolved.ok) throw new Error(resolved.error.message);
      expect(resolved.value.validity.state).toBe("valid");
      expect(resolved.value.validity.ordinal).toBe(
        entityNamed(v2Snapshot, kind, name).ordinal,
      );
    }
  });

  it("resolves the bore-wall reference valid on a rebuilt plate, and honestly missing under a rename", async () => {
    const kernel = await createSpringrepKernel();
    // The feature chain: feat_plate → plateBody, feat_drill →
    // drilledBody (one producing feature per body — the provenance rule).
    const drilledBody = createBodyId("body_topo_drilled");
    let document = createDocument(createDocumentId("doc_topo_bore"));
    for (const [id, name] of [
      [plateBody, "Plate"],
      [drilledBody, "Drilled"],
    ] as const) {
      const added = addBody(document, { id, name });
      if (!added.ok) throw new Error(added.error.message);
      document = added.value.document;
    }
    const plateFeature = addFeature(document, {
      id: createFeatureId("feat_plate"),
      kind: "box",
      inputs: [],
      outputs: [plateBody],
    });
    if (!plateFeature.ok) throw new Error(plateFeature.error.message);
    document = plateFeature.value.document;
    const drillFeature = addFeature(document, {
      id: createFeatureId("feat_drill"),
      kind: "subtract",
      inputs: [{ kind: "feature", id: createFeatureId("feat_plate") }],
      outputs: [drilledBody],
    });
    if (!drillFeature.ok) throw new Error(drillFeature.error.message);
    document = drillFeature.value.document;
    const provenance = referenceProvenance(document, drilledBody);
    if (!provenance.ok) throw new Error(provenance.error.message);

    const v1 = plateWithBore(kernel);
    const v1Snapshot = snapshotOf(kernel, v1, drilledBody, 1);
    const minted = mintTopologyReference(
      v1Snapshot,
      entityNamed(v1Snapshot, "face", "bore.side").ordinal,
      provenance.value,
      { id: createReferenceId("ref_bore_wall"), kind: "face" },
    );
    if (!minted.ok) throw new Error(minted.error.message);
    // Same scene, rebuilt on a fresh lineage: the wall's name survives,
    // and the reference resolves VALID at its (identical) ordinal.
    const rebuilt = plateWithBore(kernel);
    const rebuiltSnapshot = snapshotOf(kernel, rebuilt, drilledBody, 2);
    const view = springrepTopologyView(kernel, {
      regeneration: 2,
      bodies: new Map([[drilledBody, rebuilt]]),
    });
    const resolved = resolveDocumentReference(document, minted.value, view);
    if (!resolved.ok) throw new Error(resolved.error.message);
    expect(resolved.value.validity.state).toBe("valid");
    expect(resolved.value.validity.ordinal).toBe(
      entityNamed(rebuiltSnapshot, "face", "bore.side").ordinal,
    );
    // A body rebuilt under DIFFERENT feature names carries different
    // identities: the honest missing, never a guess.
    const renamed = snapshotOf(
      kernel,
      plateWithBore(kernel, "plate2", "bore2"),
      drilledBody,
      3,
    );
    const renamedResolved = resolveTopologyReference(minted.value, renamed);
    if (!renamedResolved.ok) throw new Error(renamedResolved.error.message);
    expect(renamedResolved.value.validity.state).toBe("missing");
  });

  it("ranks same-named entities by body-relative geometry: the sphere's two poles", async () => {
    const kernel = await createSpringrepKernel();
    const ball = unwrapKernelResult(
      kernel.createSphere({ featureId: "ball", radius: length(5) }),
      "sphere",
    );
    const snapshot = snapshotOf(kernel, ball);
    // One skin face, one seam meridian, and the poles as zero-length
    // edges — every pole entity touches only the one face, so they all
    // tie on "ball.skin" and the body-relative position ranks them.
    expect(
      snapshot.entities.filter((entity) => entity.kind === "face"),
    ).toHaveLength(1);
    const poles = snapshot.entities
      .filter((entity) => entity.kind === "vertex")
      .sort(
        (a, b) =>
          (a.geometry.pointAbsoluteMm?.[2] ?? 0) -
          (b.geometry.pointAbsoluteMm?.[2] ?? 0),
      );
    expect(poles).toHaveLength(2);
    expect(poles[0]?.identity?.data.name).toBe("ball.skin#0");
    expect(poles[1]?.identity?.data.name).toBe("ball.skin#1");
    expect(poles[0]?.geometry.pointAbsoluteMm?.[2]).toBeCloseTo(-5, 6);
    expect(poles[1]?.geometry.pointAbsoluteMm?.[2]).toBeCloseTo(5, 6);
    // The pole EDGES rank under the same rule, keyed by their
    // body-relative end point.
    expect(entityNamed(snapshot, "edge", "ball.skin#0").lengthMm).toBeCloseTo(
      0,
      9,
    );
    expect(entityNamed(snapshot, "edge", "ball.skin#1").lengthMm).toBeCloseTo(
      0,
      9,
    );
    // Rebuild at a different radius: same names, moved geometry — the
    // ranks are geometry-ordered, not dimension-bound.
    const bigger = unwrapKernelResult(
      kernel.createSphere({ featureId: "ball", radius: length(12) }),
      "bigger sphere",
    );
    const biggerPoles = snapshotOf(kernel, bigger)
      .entities.filter((entity) => entity.kind === "vertex")
      .sort(
        (a, b) =>
          (a.geometry.pointAbsoluteMm?.[2] ?? 0) -
          (b.geometry.pointAbsoluteMm?.[2] ?? 0),
      );
    expect(biggerPoles[0]?.identity?.data.name).toBe("ball.skin#0");
    expect(biggerPoles[1]?.identity?.data.name).toBe("ball.skin#1");
  });

  it("suffixes a genuine face-name tie #0/#1 stably across rebuilds (the symmetric split)", async () => {
    const kernel = await createSpringrepKernel();
    const splitOnce = (regeneration: number): TopologySnapshot => {
      const plate = box(kernel, 20, 20, 10, "plate");
      const wall = moved(kernel, box(kernel, 2, 20, 4), 9, 0, 6);
      const split = unwrapKernelResult(kernel.subtract(plate, [wall]), "split");
      return snapshotOf(kernel, split, plateBody, regeneration);
    };
    const first = splitOnce(1);
    // The wall splits the top face into two equal halves; SpringRep's
    // split rule KEEPS the name on both images, so they tie on
    // "plate.end" and the body-relative centroids order them.
    expect(entityNamed(first, "face", "plate.end#0").areaMm2).toBeCloseTo(
      180,
      6,
    );
    expect(entityNamed(first, "face", "plate.end#1").areaMm2).toBeCloseTo(
      180,
      6,
    );
    // The #0 half is the body-relative −x one; the rank follows the
    // centroid, not the walk order.
    const zeroCentroid = first.entities.find(
      (entity) =>
        entity.kind === "face" && entity.identity?.data.name === "plate.end#0",
    )?.geometry.centroidRelativeMm;
    const oneCentroid = first.entities.find(
      (entity) =>
        entity.kind === "face" && entity.identity?.data.name === "plate.end#1",
    )?.geometry.centroidRelativeMm;
    expect(zeroCentroid?.[0] ?? 0).toBeLessThan(oneCentroid?.[0] ?? 0);
    // A second build reproduces the same suffixed identities.
    const second = splitOnce(2);
    expect(namesOf(second, "face")).toEqual(namesOf(first, "face"));
  });

  it("refuses to guess when no geometry separates a tie (the pure ranking rule)", () => {
    expect(
      springrepRankDuplicateNames(
        ["a", "b", "a", "a"],
        [
          [0, 0, 1],
          [9, 9, 9],
          [0, 0, -1],
          [0, 0, 1],
        ],
      ),
    ).toEqual(["a#1", "b", "a#0", "a#1"]);
  });

  it("fails structured on disposed, foreign, sheet, and invalid-regeneration inputs; the view reports null", async () => {
    const kernel = await createSpringrepKernel();
    const other = await createSpringrepKernel();
    const solid = box(kernel, 10, 10, 10);
    const foreign = box(other, 10, 10, 10);
    expectKernelFailure(
      other.topologySnapshot(solid, { bodyId: plateBody, regeneration: 0 }),
      "kernel/solid-not-owned",
      "topologySnapshot of a handle this instance did not mint",
    );
    expectKernelFailure(
      kernel.topologySnapshot(foreign, { bodyId: plateBody, regeneration: 0 }),
      "kernel/solid-not-owned",
      "topologySnapshot of a foreign handle",
    );
    kernel.dispose(solid);
    expectKernelFailure(
      kernel.topologySnapshot(solid, { bodyId: plateBody, regeneration: 0 }),
      "kernel/solid-not-owned",
      "topologySnapshot of a disposed handle",
    );
    // Ownership resolves before the operand battery; an OWNED handle with
    // a bad regeneration is the invalid-operands case.
    expectKernelFailure(
      kernel.topologySnapshot(foreign, { bodyId: plateBody, regeneration: -1 }),
      "kernel/solid-not-owned",
      "topologySnapshot of a foreign handle at a negative regeneration",
    );
    const owned = box(kernel, 10, 10, 10);
    expectKernelFailure(
      kernel.topologySnapshot(owned, { bodyId: plateBody, regeneration: -1 }),
      "kernel/invalid-operands",
      "topologySnapshot at a negative regeneration",
    );
    // A sheet body declines structurally (the volume sheet gate): the
    // dual anchor needs the body's centre of mass.
    const sheet = unwrapKernelResult(
      kernel.createSheet({
        kind: "plane",
        placement: IDENTITY_PLACEMENT,
        uMin: length(0),
        uMax: length(10),
        vMin: length(0),
        vMax: length(10),
      }),
      "sheet fixture",
    );
    expectKernelFailure(
      kernel.topologySnapshot(sheet, { bodyId: plateBody, regeneration: 0 }),
      "kernel/unsupported-operation",
      "topologySnapshot of a sheet body",
    );
    // The view's no-throw discipline: every kernel failure — and every
    // body outside the map — answers null, the reference model's missing.
    const view = springrepTopologyView(kernel, {
      regeneration: 0,
      bodies: new Map([[plateBody, foreign]]),
    });
    expect(view.kernelId).toBe("springrep");
    expect(view.persistentTopology).toBe(true);
    expect(view.identitySchemas).toEqual([SPRINGREP_NAME_SCHEMA]);
    expect(view.snapshotOf(plateBody)).toBeNull();
    expect(view.snapshotOf(createBodyId("body_absent"))).toBeNull();
    // The capability flip is honest at every level.
    expect(kernel.capabilities.persistentTopology).toBe(true);
  });

  it("crosses the wire unchanged: the snapshot survives a JSON round trip field for field", async () => {
    const kernel = await createSpringrepKernel();
    const solid = plateWithBore(kernel);
    const snapshot = snapshotOf(kernel, solid, plateBody, 7);
    // The worker protocol carries the snapshot verbatim inside the
    // `solid.topology` result ({ snapshot }); the wire discipline is
    // JSON — every field here is a primitive, array, or plain object.
    // The cast restates what this test then verifies field by field.
    const onTheWire = JSON.parse(JSON.stringify(snapshot)) as TopologySnapshot;
    expect(onTheWire.kernelId).toBe(snapshot.kernelId);
    expect(onTheWire.persistentTopology).toBe(true);
    expect(onTheWire.identitySchemas).toEqual(snapshot.identitySchemas);
    expect(onTheWire.bodyId).toBe(snapshot.bodyId);
    expect(onTheWire.regeneration).toBe(snapshot.regeneration);
    expect(onTheWire.entities).toHaveLength(snapshot.entities.length);
    for (let index = 0; index < snapshot.entities.length; index += 1) {
      const local = snapshot.entities[index];
      const wire = onTheWire.entities[index];
      if (local === undefined || wire === undefined) {
        throw new Error("Invariant violation: equal-length entity lists.");
      }
      expect(wire.kind).toBe(local.kind);
      expect(wire.ordinal).toBe(local.ordinal);
      // Identity payload equality is the protocol's own comparison.
      if (local.identity === null) {
        expect(wire.identity).toBeNull();
      } else if (wire.identity !== null) {
        expect(
          topologyIdentityPayloadEqual(wire.identity, local.identity),
        ).toBe(true);
      }
      // Geometry crosses as its JSON form — JSON canonicalizes −0 to 0,
      // so the wire form is compared against the local geometry's own
      // JSON form (the wire carries exactly that, no more and no less).
      // The walk gives the equality its teeth: JSON.stringify nulls (or
      // drops) non-finite and undefined leaves identically on both sides,
      // so such a leaf would ride through the comparison as an
      // equal-but-corrupted pair — the walk is what fails it first.
      assertAllGeometryLeavesFinite(
        local.geometry,
        `entity ${String(local.ordinal)} (${local.kind})`,
      );
      expect(wire.geometry).toEqual(JSON.parse(JSON.stringify(local.geometry)));
    }
  });

  it("mints a null identity for an edge with no adjacent faces", () => {
    // The identity derivation is driven from the wire's validated shapes,
    // so the empty-faces edge is pinned at the derivation itself: an edge
    // whose `faces` list is empty carries no name material, and its
    // identity must be NULL — an empty-string identity would be a
    // fabricated name no rebuild can reproduce (the OCCT twin's
    // `base === ""` guard; the faces/vertices branches of the same
    // derivation already answer null for their unnamed cases).
    const topology: SpringrepTopology = {
      faces: [
        {
          ordinal: 0,
          names: ["box.start"],
          area: 100,
          centroid: [0, 0, 0],
        },
      ],
      edges: [{ ordinal: 0, length: 10, faces: [], vertices: [0] }],
      vertices: [{ ordinal: 0, position: [0, 0, 0] }],
    };
    const snapshot = springrepSnapshot(topology, [0, 0, 0], {
      bodyId: plateBody,
      regeneration: 1,
    });
    const edge = snapshot.entities.find((entity) => entity.kind === "edge");
    expect(edge).toBeDefined();
    expect(edge?.identity).toBeNull();
    // The named face of the same snapshot still mints its identity — the
    // null is the empty-faces derivation, not a systemic refusal.
    const face = snapshot.entities.find((entity) => entity.kind === "face");
    expect(face?.identity).not.toBeNull();
    expect(face?.identity?.data.name).toBe("box.start");
  });
});
