/**
 * SpringRep topology snapshots and the {@link TopologyView} implementation
 * (integration sub-phase 2d): the persistent-topology side of cad-core's
 * reference-resolution protocol — this package's mirror of
 * `cad-kernel-occt`'s `occt-topology.ts`. The pure assembler
 * {@link springrepSnapshot} turns the wrapper's `solid.topology`
 * enumeration (plus the body's centre of mass from `measure.massProperties`)
 * into a kernel-neutral {@link TopologySnapshot}; the document-level view —
 * the object `resolveDocumentReference` gates on — lives here as
 * {@link springrepTopologyView}. The kernel-side extension op that feeds
 * them is `SpringrepKernel.topologySnapshot` (declared in
 * `./springrep-kernel` beside the kernel's other extensions), and the
 * worker protocol needs no new wiring: the generic worker server already
 * dispatches `solid.topology` through its optional reporter, which Phase
 * 3's `hostSpringrepWorker` satisfies as the direct delegation
 * `topology: (solid, options) => kernel.topologySnapshot(solid, { bodyId:
 * options.bodyId, regeneration: options.regeneration })` — the OCCT host's
 * exact hook (`occt-worker.ts`), over a snapshot whose every field is a
 * JSON primitive, array, or plain object, so it crosses the wire verbatim
 * like the OCCT snapshot does.
 *
 * ## The `springrep-name/1` identity schema
 *
 * SpringRep's native model names faces after their constructing feature
 * (`BTreeSet<FaceName{feature, face}>`, rendered `feature.face` — a face
 * can carry SEVERAL names after a merge unions the contributors' names),
 * and its history rules keep names stable: splits keep them, merges union
 * them, blends self-name `<feature>.round_<i>` / `<feature>.bevel_<i>` /
 * `<feature>.corner`, lost faces vanish, reshaping keeps names — names
 * never depend on geometry or arena order. That is exactly the
 * construction-name regime OCCT's Phase N1 built over its history lists,
 * native here, so this kernel mints ONE schema:
 *
 * - `data = { name }` — the SAME payload shape as `occt-name/1`, one
 *   deterministic string per entity. `resolveTopologyReference` compares
 *   payload records key-by-key (`topologyIdentityPayloadEqual`), so the
 *   set-valued face names serialize into the string:
 * - a FACE's `name` is its full sorted native name set joined `|`
 *   (e.g. `a.end|b.start` — the multi-name merge case is first-class);
 * - an EDGE's `name` is the sorted MULTISET of its adjacent faces'
 *   renderings joined `|` (the snapshot's edge→face ordinals supply the
 *   adjacency; a seam lists its face twice, a degenerate pole edge once),
 *   where a face's rendering is its sorted name set joined `&` — the `&`
 *   keeps a multi-name face atomic, so `{x.a, x.b}|{x.c}` and
 *   `{x.a}|{x.b, x.c}` derive DIFFERENT edge names;
 * - a VERTEX's `name` is the sorted SET of its adjacent faces' renderings
 *   joined `&` (deduplicated — OCCT's set-vs-multiset discipline), the
 *   adjacency inverted from the edges' face and vertex lists.
 *
 * The separators assume a `feature.face` name carries no `|`, `&`, or
 * trailing `#<digits>` — true by construction: features are document-minted
 * ids or op contract names, faces are SpringRep's fixed role vocabulary
 * (`start`/`end`/`side`/`seg<i>`/`inner`/`skin`/`tube`/`round_<i>`/
 * `bevel_<i>`/`corner`), and OCCT's `|`/`&` conventions rest on the same
 * assumption.
 *
 * ## Identity collisions — the `#<rank>` tie discipline
 *
 * Entities of one kind sharing a base name (two boxes unioned under one
 * featureId carry identical face names; a sphere's two poles touch only
 * its one skin face) are ranked by their BODY-RELATIVE geometry and
 * suffixed `#<rank>` — {@link springrepRankDuplicateNames}, the exact
 * `occtRankDuplicateNames` discipline: the key is the entity's
 * body-relative centroid/point plus measure (an edge appends its sorted
 * body-relative end points, OCCT's sphere-pole key), the order is
 * lexicographic within a 1e-7 relative tolerance, a rank increments only
 * where geometry actually separates two members, and members no geometry
 * separates KEEP one shared name — the resolver's honest `ambiguous`,
 * never a guess. Names and ranks are construction- and geometry-derived,
 * so identical rebuilds reproduce them byte-for-byte (the anti-hash
 * property OCCT's hash schema lacked and Phase N1 restored).
 *
 * ## Measured geometry — and two documented omissions
 *
 * Faces carry `areaMm2` plus a DUAL-ANCHORED centroid (absolute +
 * body-relative-to-centroid, the centre of mass from
 * `measure.massProperties`); vertices the dual-anchored point pair; edges
 * `lengthMm`. Two descriptor fields OCCT records are OMITTED here, on
 * probed emptiness of the wire, never by guesswork:
 *
 * - `cylinderRadiusMm` — OCCT probes `BRepAdaptor_Surface` for the face's
 *   analytic cylinder radius; the wrapper's snapshot carries no surface
 *   typing (names, area, centroid only) and no per-face surface probe
 *   exists, so the field is omitted. cad-core's repair rule keeps it
 *   optional by design: an omitted field constrains nothing, and a
 *   reference minted on this kernel records no radius it cannot measure.
 * - the edge centroid (OCCT anchors edges with the dual-anchored
 *   `LinearProperties` centre of mass) — the snapshot reports an edge's
 *   `length` and its adjacent face/vertex ordinals but no edge position,
 *   and no per-edge measure op exists, so an edge descriptor records the
 *   primary measure only; the position rule constrains nothing when
 *   unrecorded. The vertices' dual-anchored points still give the tie
 *   ranking its edge key.
 *
 * A sheet body declines the snapshot structurally
 * (`kernel/unsupported-operation`, the `volume` op's sheet-gate
 * precedent): the dual anchor needs the body's centre of mass, and
 * `measure.massProperties` of an open shell carries no such mass. Faces
 * with an EMPTY native name set (a foreign STEP import no feature named)
 * mint `identity: null` — as does every edge/vertex whose derivation
 * reads one — while the entities a fully-named neighbourhood covers keep
 * their payloads: identity where mintable, geometry on EVERY entity, and
 * a null identity simply cannot back a persistent reference (cad-core's
 * `reference/mint-unavailable`).
 *
 * ## The cad-core consumption path
 *
 * `mintTopologyReference(snapshot, ordinal, provenance, { id, kind })`
 * freezes a snapshot entity's identity + geometry into a persistent
 * reference; `resolveDocumentReference(document, reference, view)` resolves
 * it through {@link springrepTopologyView}'s `snapshotOf` — equal payload
 * → `valid` at the entity's (possibly new) ordinal, no match → `missing`
 * with geometry repair the explicit way forward, several matches →
 * `ambiguous`. Because the payloads are construction-derived, the
 * reference survives dispose/rebuild — the property the whole persistent
 * selection model exists for; the tests pin the round trip end to end.
 *
 * No path here throws: the assembler is total over the wrapper's validated
 * wire shapes (its parse boundary rejects non-finite coordinates), and the
 * kernel op reports every failure as a structured `KernelError`.
 */

import type {
  BodyId,
  ReferenceVector3,
  TopologyEntitySnapshot,
  TopologyIdentityPayload,
  TopologySnapshot,
  TopologyView,
} from "@slopcad/cad-core";
import type { KernelSolid } from "@slopcad/cad-kernel";
import type { SpringrepTopology, SpringrepVec3 } from "./springrep-commands";
import type { SpringrepKernel } from "./springrep-kernel";

import { SPRINGREP_KERNEL_ID } from "./springrep-backend";

/**
 * The history-based name schema (sub-phase 2d): `data` carries `name` —
 * the deterministic construction name of the entity (see the module doc
 * for the per-kind derivation). Survives identical rebuilds, dimension
 * edits, and dispose/rebuild cycles: names are construction-derived, not
 * allocation-derived.
 */
export const SPRINGREP_NAME_SCHEMA = "springrep-name/1";

/** The identity schemas this producer mints: the name schema, and only it. */
export const SPRINGREP_TOPOLOGY_IDENTITY_SCHEMAS: readonly string[] =
  Object.freeze([SPRINGREP_NAME_SCHEMA]);

/** The rendering of one adjacent face inside a derived edge/vertex name. */
type FaceToken = string;

/**
 * Lexicographic tuple order over the ranking keys: -1, 0, 1, comparing
 * each pair within a 1e-7 relative tolerance — the exact
 * `occt-topology.ts` comparator, so identically-built bodies rank their
 * duplicates identically and geometry-equal members genuinely tie.
 */
function compareKeys(a: readonly number[], b: readonly number[]): number {
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    const scale = Math.max(1, Math.abs(left), Math.abs(right));
    if (Math.abs(left - right) > 1e-7 * scale) return left < right ? -1 : 1;
  }
  return 0;
}

/**
 * Turns base names into unique names: a base carried by one entity stays
 * as is; a base carried by several ranks them by their body-relative
 * geometric key and suffixes `#<rank>`. Entities whose keys tie (no
 * geometry separates them) share one rank, hence one name — the resolver's
 * honest `ambiguous`, never a guess. The exact `occtRankDuplicateNames`
 * rule (see the module doc).
 */
export function springrepRankDuplicateNames(
  bases: readonly string[],
  keys: readonly (readonly number[])[],
): string[] {
  const groups = new Map<string, number[]>();
  bases.forEach((base, index) => {
    const group = groups.get(base);
    if (group === undefined) groups.set(base, [index]);
    else group.push(index);
  });
  const names = [...bases];
  for (const [base, members] of groups) {
    if (members.length < 2) continue;
    const ordered = [...members].sort((left, right) =>
      compareKeys(keys[left] ?? [], keys[right] ?? []),
    );
    let rank = 0;
    ordered.forEach((member, position) => {
      const previous = position === 0 ? undefined : ordered[position - 1];
      if (
        previous !== undefined &&
        compareKeys(keys[previous] ?? [], keys[member] ?? []) !== 0
      ) {
        rank = position;
      }
      names[member] = `${base}#${String(rank)}`;
    });
  }
  return names;
}

/** The body-relative form of one absolute wire position. */
function relativeOf(
  absolute: SpringrepVec3,
  bodyCentroid: SpringrepVec3,
): ReferenceVector3 {
  return Object.freeze([
    absolute[0] - bodyCentroid[0],
    absolute[1] - bodyCentroid[1],
    absolute[2] - bodyCentroid[2],
  ]);
}

/** The absolute canonical triple of one wire position. */
function absoluteOf(position: SpringrepVec3): ReferenceVector3 {
  return Object.freeze([position[0], position[1], position[2]]);
}

/**
 * Assembles a kernel-neutral {@link TopologySnapshot} from the wrapper's
 * `solid.topology` enumeration and the body's centre of mass. Total over
 * the wire's validated shapes (see the module doc): it never throws and
 * never reads geometry it was not handed. The entity order follows the
 * wire's own walk — faces, then edges, then vertices, each kind's
 * ordinals from 0 — and the occurrence collapse is the wrapper's arena
 * discipline (each face, edge and vertex stored exactly once), passed
 * through unchanged: a snapshot ordinal IS the wire ordinal, which is what
 * makes the blend/edit ops' `(kind, ordinal)` addresses and this
 * snapshot's minted references the same address space.
 */
export function springrepSnapshot(
  topology: SpringrepTopology,
  bodyCentroid: SpringrepVec3,
  context: { readonly bodyId: BodyId; readonly regeneration: number },
): TopologySnapshot {
  // The faces first: their sorted name sets are the derivation source for
  // every kind's identity. A face the construction named nothing on keeps
  // its geometry but mints no payload. The wire's ordinals are the dense
  // walk indices, so every per-face list here indexes by face ordinal.
  const faceNames = topology.faces.map((face) => [...face.names].sort());
  const faceTokens: readonly (FaceToken | null)[] = faceNames.map((names) =>
    names.length === 0 ? null : names.join("&"),
  );
  const faceBases: readonly (string | null)[] = faceNames.map((names) =>
    names.length === 0 ? null : names.join("|"),
  );
  const tokenOf = (faceOrdinal: number): FaceToken | null =>
    faceTokens[faceOrdinal] ?? null;

  // Edges: the sorted multiset of the adjacent faces' renderings. One
  // unnamed adjacent face leaves the edge unnamed — a partial derivation
  // would mint a name no rebuild can reproduce (it would silently drop
  // the unnamed neighbour's contribution) — and an edge with NO adjacent
  // faces is unnamed the same way (an empty-string identity would be a
  // fabricated name, the OCCT twin's `base === ""` guard).
  const edgeBases: (string | null)[] = topology.edges.map((edge) => {
    const tokens: FaceToken[] = [];
    for (const faceOrdinal of edge.faces) {
      const token = tokenOf(faceOrdinal);
      if (token === null) return null;
      tokens.push(token);
    }
    if (tokens.length === 0) return null;
    return tokens.sort().join("|");
  });
  // Vertices: the sorted set of the adjacent faces' renderings, the
  // adjacency inverted from the edges (every edge hands its faces to each
  // of its end vertices).
  const vertexFaces = new Map<number, Set<number>>();
  for (const edge of topology.edges) {
    for (const vertexOrdinal of edge.vertices) {
      const faces = vertexFaces.get(vertexOrdinal);
      if (faces === undefined) {
        vertexFaces.set(vertexOrdinal, new Set(edge.faces));
      } else {
        for (const faceOrdinal of edge.faces) faces.add(faceOrdinal);
      }
    }
  }
  const vertexPositions = new Map<number, SpringrepVec3>();
  for (const vertex of topology.vertices) {
    vertexPositions.set(vertex.ordinal, vertex.position);
  }
  const vertexBases: (string | null)[] = topology.vertices.map((vertex) => {
    const ordinals = [...(vertexFaces.get(vertex.ordinal) ?? [])].sort(
      (left, right) => left - right,
    );
    if (ordinals.length === 0) return null;
    const tokens: FaceToken[] = [];
    for (const faceOrdinal of ordinals) {
      const token = tokenOf(faceOrdinal);
      if (token === null) return null;
      tokens.push(token);
    }
    return [...new Set(tokens)].sort().join("&");
  });

  // The ranking keys: faces rank by body-relative centroid then area
  // (OCCT's faceKeyOf), edges by their sorted body-relative end points
  // then length (OCCT's sphere-pole key — the end points are what
  // disambiguates same-named parallel edges), vertices by their
  // body-relative point. Each kind ranks independently (bases never
  // collide across kinds), the ranked names computed once per kind; the
  // unnamed entities' empty-string placeholders form groups whose ranked
  // names are never read — their identities stay null below.
  const faceKeys = topology.faces.map((face): readonly number[] => [
    ...relativeOf(face.centroid, bodyCentroid),
    face.area,
  ]);
  const edgeKeys = topology.edges.map((edge): readonly number[] => {
    const endpoints = edge.vertices
      .map((vertexOrdinal) => vertexPositions.get(vertexOrdinal))
      .filter((position): position is SpringrepVec3 => position !== undefined)
      .map((position) => relativeOf(position, bodyCentroid))
      .sort(compareKeys);
    return [...endpoints.flat(), edge.length];
  });
  const vertexKeys = topology.vertices.map((vertex): readonly number[] =>
    relativeOf(vertex.position, bodyCentroid),
  );
  const faceRanks = springrepRankDuplicateNames(
    faceBases.map((base) => base ?? ""),
    faceKeys,
  );
  const edgeRanks = springrepRankDuplicateNames(
    edgeBases.map((base) => base ?? ""),
    edgeKeys,
  );
  const vertexRanks = springrepRankDuplicateNames(
    vertexBases.map((base) => base ?? ""),
    vertexKeys,
  );

  const payloadOf = (
    base: string | null,
    rank: string | undefined,
  ): TopologyIdentityPayload | null =>
    base === null || rank === undefined
      ? null
      : Object.freeze({
          kernelId: SPRINGREP_KERNEL_ID,
          schema: SPRINGREP_NAME_SCHEMA,
          data: Object.freeze({ name: rank }),
        });

  const entities: TopologyEntitySnapshot[] = [];
  topology.faces.forEach((face, index) => {
    entities.push(
      Object.freeze({
        kind: "face",
        ordinal: face.ordinal,
        identity: payloadOf(faceBases[index] ?? null, faceRanks[index]),
        geometry: Object.freeze({
          areaMm2: face.area,
          centroidAbsoluteMm: absoluteOf(face.centroid),
          centroidRelativeMm: relativeOf(face.centroid, bodyCentroid),
        }),
      }),
    );
  });
  topology.edges.forEach((edge, index) => {
    entities.push(
      Object.freeze({
        kind: "edge",
        ordinal: edge.ordinal,
        identity: payloadOf(edgeBases[index] ?? null, edgeRanks[index]),
        geometry: Object.freeze({ lengthMm: edge.length }),
      }),
    );
  });
  topology.vertices.forEach((vertex, index) => {
    entities.push(
      Object.freeze({
        kind: "vertex",
        ordinal: vertex.ordinal,
        identity: payloadOf(vertexBases[index] ?? null, vertexRanks[index]),
        geometry: Object.freeze({
          pointAbsoluteMm: absoluteOf(vertex.position),
          pointRelativeMm: relativeOf(vertex.position, bodyCentroid),
        }),
      }),
    );
  });
  return Object.freeze({
    kernelId: SPRINGREP_KERNEL_ID,
    persistentTopology: true,
    identitySchemas: SPRINGREP_TOPOLOGY_IDENTITY_SCHEMAS,
    bodyId: context.bodyId,
    regeneration: context.regeneration,
    entities: Object.freeze(entities),
  });
}

/** Options of {@link springrepTopologyView}. */
export interface SpringrepTopologyViewOptions {
  /** The regeneration the view's snapshots report. */
  readonly regeneration: number;
  /**
   * The document bodies' current solids — the view's whole world: a body
   * absent from the map has no current regeneration result and reports a
   * null snapshot (the reference model's `missing`).
   */
  readonly bodies: ReadonlyMap<BodyId, KernelSolid>;
}

/**
 * The SpringRep implementation of cad-core's {@link TopologyView}: the
 * persistent-topology resolver surface `resolveDocumentReference` gates
 * on. `snapshotOf` answers with the kernel's own `topologySnapshot`
 * operation for bodies the map carries; a kernel failure (a disposed
 * handle, a sheet body) reports null — the honest "no current topology
 * for this body", the OCCT view's exact no-throw discipline.
 */
export function springrepTopologyView(
  kernel: SpringrepKernel,
  options: SpringrepTopologyViewOptions,
): TopologyView {
  return {
    kernelId: SPRINGREP_KERNEL_ID,
    persistentTopology: true,
    identitySchemas: SPRINGREP_TOPOLOGY_IDENTITY_SCHEMAS,
    snapshotOf(bodyId: BodyId): TopologySnapshot | null {
      const solid = options.bodies.get(bodyId);
      if (solid === undefined) return null;
      const snapshot = kernel.topologySnapshot(solid, {
        bodyId,
        regeneration: options.regeneration,
      });
      return snapshot.ok ? snapshot.value : null;
    },
  };
}
