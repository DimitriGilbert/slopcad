/**
 * The CAD document (Phase 6.1): the kernel-neutral root object that owns a
 * stable {@link DocumentId}, document-level parameters (a reused
 * {@link ParameterCollection}), body records, feature records, and the id
 * generator state that keeps ids unique across save/load.
 *
 * Id-space ownership: the document owns one id space shared by every entity
 * kind. Every add checks the document-wide registry (parameters, bodies, and
 * features together, keyed by the full id string) and rejects a colliding id
 * with `document/id-conflict` — cross-kind collisions are impossible by wire
 * prefix, but the registry enforces the invariant uniformly anyway. An
 * explicit id with a purely numeric payload (`body_000042`) additionally
 * claims that counter value in the generator, so a later generated id can
 * never collide with an explicit one; non-numeric payloads are unreachable
 * by the generator's zero-padded counters and need no claim. Both boundaries
 * of the numeric id space are closed by construction: every registrable
 * numeric payload is at most Number.MAX_SAFE_INTEGER (2^53 - 1) — larger
 * ones are rejected with `document/id-invalid` at every add and parse
 * boundary, so every registrable numeric payload is claimable — and the
 * generator never emits a payload beyond that bound either, refusing with a
 * structured `document/generator-exhausted` failure instead, so float64
 * rounding can never re-emit an already-generated id and duplicates are
 * impossible at both the explicit and the generated boundary. Parsing
 * revives the persisted generator state only after validating it
 * (`document/generator-state-invalid` instead of a leaked RangeError) and
 * raises it to at least every numeric id present in the document, so even a
 * tampered, lowered state cannot make a revived document re-emit an existing
 * id.
 *
 * Feature records are pure data: a feature kind string (real feature kinds
 * arrive with the geometry-kernel phases) plus declared inputs (typed
 * references to parameters, upstream features, or bodies) and outputs (body
 * ids). Every declared reference must resolve to a live entity at add time,
 * and removing a referenced entity is rejected (`document/in-use`), so the
 * invariant "all references resolve" holds at all times — the raw material
 * the Phase 6.2 dependency graph consumes. Removal never cascades: deleting
 * a feature leaves its output bodies in place until they are removed
 * explicitly.
 *
 * Everything here is immutable, frozen, JSON-serializable state, independent
 * of React, geometry kernels, and the browser. `serializeCadDocument` writes
 * a canonical fixed-key-order form and `parseCadDocument` validates untrusted
 * input strictly (unknown fields are ignored for forward compatibility) and
 * round-trips it exactly.
 */

import {
  type Appearance,
  BODY_FACE_APPEARANCE_LIMIT,
  type FaceAppearanceOverride,
  parseAppearance,
  serializeAppearance,
} from "./appearance";
import {
  buildDocumentConfiguration,
  CONFIGURATION_ERROR_CODES,
  type DocumentConfiguration,
  type DocumentConfigurationInput,
  getDocumentConfiguration,
  parseDocumentConfiguration,
  serializeDocumentConfiguration,
  type SerializedDocumentConfiguration,
} from "./configuration";
import {
  type DocumentMotorInput,
  type DocumentMotorRecord,
  type MotorTorqueSpeedPoint,
  buildDocumentMotorBody,
  getDocumentMotor,
  parseDocumentMotor,
  serializeDocumentMotor,
  type SerializedDocumentMotor,
} from "./motors";
import {
  type SimScenario,
  type SimScenarioBody,
  type SimScenarioInput,
  buildSimScenarioBody,
  getSimScenario,
  parseSimScenario,
  serializeSimScenario,
  type SerializedSimScenario,
} from "./simulation";
import {
  type SerializedSimStudy,
  type SimStudy,
  type SimStudyBody,
  type SimStudyInput,
  buildSimStudyBody,
  crossCheckSimStudy,
  getSimStudy,
  parseSimStudy,
  serializeSimStudy,
} from "./study";
import {
  type SerializedCurve,
  curveRecordProblems,
  parseSerializedCurve,
} from "./curve";
import { extractExpressionDependencies } from "./expression";
import {
  FEATURE_HISTORY_ERROR_CODES,
  reorderFeatureRecords,
} from "./feature-history";
import {
  type AnyCadId,
  type BodyId,
  CAD_ID_KINDS,
  CAD_ID_PREFIXES,
  CadIdGeneratorExhaustedError,
  type CadIdKind,
  createIdGenerator,
  type ConfigurationId,
  type DatumId,
  type CurveId,
  type DocumentId,
  type FeatureId,
  type IdGenerator,
  type IdGeneratorState,
  type JointId,
  type MateId,
  type OccurrenceId,
  parseBodyId,
  parseDatumId,
  parseCurveId,
  parseDocumentId,
  parseFeatureId,
  parseJointId,
  parseMateId,
  parseOccurrenceId,
  parseParameterId,
  type ParameterId,
  parseReferenceId,
  parseSectionId,
  type ReferenceId,
  type SectionId,
  parseSimulationId,
  type SimulationId,
  parseStudyId,
  type StudyId,
  parseSketchDocumentId,
  type SketchDocumentId,
  parseMotorId,
  type MotorId,
} from "./ids";
import {
  JOINT_KINDS,
  MATE_KINDS,
  MATE_VALUE_UNITS,
  parseAssemblyJoint,
  parseAssemblyMate,
  type DocumentJoint,
  type DocumentMate,
  type JointFrame,
  type JointKind,
  type MateEndpoint,
  type MateKind,
} from "./mates";
import {
  addParameter,
  EMPTY_PARAMETER_COLLECTION,
  getParameter,
  type Parameter,
  type ParameterCollection,
  type ParameterError,
  type ParameterInput,
  parseParameterCollection,
  removeParameter,
  renameParameter,
  serializeParameterCollection,
  type SerializedParameterCollection,
} from "./parameter";
import { findParameterCycle, parameterCycleError } from "./parameter-graph";
import { type ParseFailure, type ParseResult, fail, ok } from "./result";
import { CAD_DOCUMENT_FORMAT_VERSION } from "./version";

/**
 * A solid/body entry of the document, identified by its stable {@link BodyId}.
 *
 * Phase 44 grows the record with two DISPLAY flags — `visible` and
 * `isolated` — the body-management vocabulary: `visible: false` hides the
 * body from rendering (the projection filter's keep rule), `isolated:
 * true` marks it as one of the bodies that, whenever ANY body is
 * isolated, are the ONLY ones rendering. Both are optional with
 * visibility-on / isolation-off defaults, emitted on the wire exactly
 * when non-default (`visible: false`, `isolated: true`) — the
 * id-generator counter precedent — so documents that never touched the
 * flags serialize byte-identically to their pre-flag form, and an old
 * reader's tolerant body parse simply drops them (display state, never
 * model data: the flags change no geometry, feature, or parameter).
 */
export interface Body {
  readonly id: BodyId;
  readonly name: string;
  /**
   * Present exactly when the body is a SHEET body (Phase 48 — the second
   * body kind): an OPEN SHELL with open-shell semantics — it measures
   * (area, bounds), tessellates, and transforms, carries no volume, and
   * every solid-consuming feature declines it. Absent = the default SOLID
   * body (every pre-Phase-48 body), so solid-only documents serialize
   * byte-identically to their pre-kind form and an old reader's tolerant
   * body parse drops the field (a display-class marker on the record: no
   * geometry, feature, or parameter changes with it — the display-flags
   * additive precedent).
   */
  readonly kind?: "sheet";
  /** Present exactly when the body is hidden (`false`); default visible. */
  readonly visible?: boolean;
  /** Present exactly when the body is isolated (`true`); default not. */
  readonly isolated?: boolean;
  /**
   * The body's appearance record (Phase 59), absent = the scene's
   * documented default material — the display-flags additive precedent:
   * display state, never model data, so an old reader's tolerant body
   * parse drops it and documents without one serialize byte-identically
   * to their pre-appearance form.
   */
  readonly appearance?: Appearance;
  /**
   * Face-level appearance overrides (Phase 59), scoped to the body's
   * CURRENT topology snapshot's synthetic faces; absent = the body
   * appearance (or the scene default) applies whole. Same display-state
   * class as {@link Body.appearance}.
   */
  readonly faceAppearances?: readonly FaceAppearanceOverride[];
}

/** Input accepted by {@link addBody}; the id is generated when omitted. */
export interface BodyInput {
  readonly id?: BodyId;
  readonly name: string;
  /** Present exactly when the body is a sheet body; absent = solid. */
  readonly kind?: "sheet";
  /** Present exactly when the body is hidden (`false`); default visible. */
  readonly visible?: boolean;
  /** Present exactly when the body is isolated (`true`); default not. */
  readonly isolated?: boolean;
  /** The body's appearance record; absent = the scene default. */
  readonly appearance?: Appearance;
  /** Face-level appearance overrides; absent = none. */
  readonly faceAppearances?: readonly FaceAppearanceOverride[];
}

/**
 * A sketch document entity (Phase 26.1): the document-resident record of a
 * sketch, carrying its canonical serialized form verbatim (cad-core stays
 * sketch-format-agnostic — the sketch domain owns the payload's schema and
 * its parse/serialize; the document guarantees only identity, a name, and
 * JSON-safe fixed storage). Features reference a sketch record through a
 * `{ kind: "sketch" }` input.
 */
export interface DocumentSketch {
  readonly id: SketchDocumentId;
  readonly name: string;
  /** The sketch domain's canonical serialized sketch, stored verbatim. */
  readonly sketch: Readonly<Record<string, unknown>>;
}

/** Input accepted by {@link addDocumentSketch}. */
export interface DocumentSketchInput {
  readonly id?: SketchDocumentId;
  readonly name: string;
  readonly sketch: Readonly<Record<string, unknown>>;
}

/**
 * A persistent-reference entity (Phase 26.5): the document-resident record
 * of a Phase 22 {@link TopologyEntityReference} — face, edge, or vertex —
 * carrying its canonical serialized form verbatim (cad-core's persistent-
 * reference module owns the payload's schema and its parse/serialize; the
 * document guarantees only identity, a name, and JSON-safe fixed storage,
 * the exact discipline the sketch records follow). Features reference a
 * record through a `{ kind: "reference" }` input; the EXECUTOR resolves it
 * against the owning solid's current topology snapshot — a moved or
 * vanished entity surfaces there as a structured reference failure, never
 * as silent re-attachment.
 */
export interface DocumentReference {
  readonly id: ReferenceId;
  readonly name: string;
  /** The persistent-reference module's canonical serialized form, stored verbatim. */
  readonly reference: Readonly<Record<string, unknown>>;
}

/** Input accepted by {@link addDocumentReference}. */
export interface DocumentReferenceInput {
  readonly id?: ReferenceId;
  readonly name: string;
  readonly reference: Readonly<Record<string, unknown>>;
}

/**
 * A named datum entity (Phase 39): the document-resident record of datum
 * reference geometry — a plane, an axis, a point, or a coordinate system —
 * carrying its canonical serialized payload verbatim (the datum module owns
 * the payload's schema and its parse/resolve; the document guarantees only
 * identity, a name, and JSON-safe fixed storage — the sketch and
 * persistent-reference discipline). Features address a datum through a
 * `{ kind: "datum" }` input; the EXECUTOR resolves the payload against the
 * datum's definition, with reference-dependent definitions re-resolving
 * through the caller-supplied topology seam every regeneration.
 */
export interface DocumentDatum {
  readonly id: DatumId;
  readonly name: string;
  /** The datum module's canonical serialized payload, stored verbatim. */
  readonly datum: Readonly<Record<string, unknown>>;
}

/** Input accepted by {@link addDocumentDatum}. */
export interface DocumentDatumInput {
  readonly id?: DatumId;
  readonly name: string;
  readonly datum: Readonly<Record<string, unknown>>;
}

/**
 * A named 3D curve entity (Phase 47): the document-resident record of a
 * free-standing curve — interpolated spline, control spline, helix/spiral,
 * or equation curve — carrying the curve module's canonical serialized
 * payload verbatim (the curve module owns the payload's schema and its
 * parse; the document guarantees only identity, a name, and JSON-safe
 * frozen storage — the sketch/datum discipline). A curve is a RECORD, not
 * a body: sweep features address it through a `{ kind: "curve" }` input,
 * and the kernel's wire vocabulary re-derives its geometry from the same
 * payload every regeneration (the wire/record duality the roadmap pins).
 */
export interface DocumentCurve {
  readonly id: CurveId;
  readonly name: string;
  /** The curve module's canonical serialized payload, stored verbatim. */
  readonly curve: SerializedCurve;
}

/** Input accepted by {@link addDocumentCurve}. */
export interface DocumentCurveInput {
  readonly id?: CurveId;
  readonly name: string;
  readonly curve: SerializedCurve;
}

/** Result of {@link addDocumentCurve}: the next document plus the record. */
export interface DocumentCurveAddResult {
  readonly document: CadDocument;
  readonly curve: DocumentCurve;
}

/**
 * A typed reference to an entity a feature consumes. The `kind`/`id` pair is
 * validated for consistency (the id must carry the wire prefix of its
 * declared kind).
 */
export type FeatureInputRef =
  | { readonly kind: "parameter"; readonly id: ParameterId }
  | { readonly kind: "feature"; readonly id: FeatureId }
  | { readonly kind: "body"; readonly id: BodyId }
  | { readonly kind: "sketch"; readonly id: SketchDocumentId }
  | { readonly kind: "reference"; readonly id: ReferenceId }
  | { readonly kind: "datum"; readonly id: DatumId }
  | { readonly kind: "curve"; readonly id: CurveId };

/** The entity kinds a feature input may reference. */
export const FEATURE_INPUT_KINDS = [
  "parameter",
  "feature",
  "body",
  "sketch",
  "reference",
  "datum",
  "curve",
] as const;

export type FeatureInputKind = (typeof FEATURE_INPUT_KINDS)[number];

/**
 * A feature record: what the feature is (its kind string — real kinds arrive
 * with the geometry-kernel phases) and what it consumes and produces, as
 * typed references to stable ids. Inputs may reference parameters, upstream
 * features, and bodies; outputs are body ids. Order and duplicates are
 * preserved as declared — this is data for the dependency graph, not
 * behavior.
 */
export interface FeatureRecord {
  readonly id: FeatureId;
  readonly kind: string;
  readonly inputs: readonly FeatureInputRef[];
  readonly outputs: readonly BodyId[];
}

/** Input accepted by {@link addFeature}; the id is generated when omitted. */
export interface FeatureRecordInput {
  readonly id?: FeatureId;
  readonly kind: string;
  readonly inputs: readonly FeatureInputRef[];
  readonly outputs: readonly BodyId[];
}

/**
 * A parameter as accepted by {@link addDocumentParameter}; the id is
 * generated when omitted, unlike the collection-level {@link ParameterInput}.
 */
export type DocumentParameterInput = Omit<ParameterInput, "id"> & {
  readonly id?: ParameterId;
};

/** The CAD document: stable id, owned parameters, bodies, features, id space. */
export interface CadDocument {
  readonly id: DocumentId;
  readonly parameters: ParameterCollection;
  readonly bodies: readonly Body[];
  readonly features: readonly FeatureRecord[];
  /** The document's sketch entities, in add order (empty in older files). */
  readonly sketches: readonly DocumentSketch[];
  /**
   * The document's persistent-reference records, in add order (empty in
   * older files; Phase 26.5-additive).
   */
  readonly references: readonly DocumentReference[];
  /**
   * The document's named datum records, in add order (empty in older
   * files; Phase 39-additive).
   */
  readonly datums: readonly DocumentDatum[];
  /**
   * The document's section display records, in add order (empty in older
   * files; Phase 46-additive): non-destructive section planes the
   * viewport clips and measures on — display state persisted as a MODEL
   * ARTIFACT (the roadmap's document-record recommendation; the camera
   * overlay stays session-scoped instead).
   */
  readonly sections: readonly DocumentSection[];
  /**
   * The document's component occurrences, in add order (empty in older
   * files; Phase 50-additive): every document IS an assembly root — the
   * assembly-as-document decision (docs/architecture/
   * adr-assemblies-structure.md). Sub-assemblies are other documents
   * referenced as occurrence sources; nesting crosses document bounds.
   */
  readonly occurrences: readonly DocumentOccurrence[];
  /**
   * The document's 3D curve records, in add order (empty in older files;
   * Phase 47-additive).
   */
  readonly curves: readonly DocumentCurve[];
  /**
   * The document's assembly mate records, in add order (empty in older
   * files; Phase 51-additive): constraints between two occurrences'
   * mated topology through persistent references.
   */
  readonly mates: readonly DocumentMate[];
  /**
   * The document's assembly joint records, in add order (empty in older
   * files; Phase 51-additive): the motion vocabulary between two
   * occurrences.
   */
  readonly joints: readonly DocumentJoint[];
  /**
   * The document's configuration rows, in add order (empty in older files;
   * Phase 57-additive): named parameter-set rows over the SAME document —
   * parameter overrides, suppressed features, and hidden bodies — evaluated
   * into effective document views without duplicating any record
   * (docs/architecture/adr-configurations.md). Every id a row references
   * names a record of this document; the add path and the parse boundary
   * both enforce it.
   */
  readonly configurations: readonly DocumentConfiguration[];
  /**
   * The document's simulation scenarios, in add order (empty in older
   * files; Phase 61-additive): named rows of simulation intent over the
   * SAME document — kind, domain, boundary conditions, fluid and material
   * selections, gravity, motor selection, backend preference — the
   * configurations discipline applied to simulation (ROADMAP-SIM law S1,
   * docs/architecture/adr-simulation.md). Every body id a scenario
   * references names a body of this document and every motor selection
   * names a motor record; the add path and the parse boundary both
   * enforce it.
   */
  readonly simulations: readonly SimScenario[];
  /**
   * The document's motor records, in add order (empty in older files;
   * Phase 61-additive): named motor specs — DC brushed, BLDC, or
   * tabulated torque-speed curves, units authored in mN·m and rpm (the
   * materials precedent applied to motors). Scenarios select them by id.
   */
  readonly motors: readonly DocumentMotorRecord[];
  /**
   * The document's parametric optimization studies, in add order (empty
   * in older files; Phase 70b-additive — ROADMAP-SIM, the finale):
   * named rows of optimization intent over the SAME document — a bounded
   * genome over the parameter table (plus discrete named-record genes),
   * objectives selected among result-store summary scalars, constraints
   * parameter expressions the document already validates — the
   * configurations discipline applied once more (law S1's additive
   * precedent). Every scenario, parameter, and record choice a study
   * addresses names a record of this document; the add path and the
   * parse boundary both enforce it through the study module's
   * cross-check.
   */
  readonly studies: readonly SimStudy[];
  /**
   * Persisted counters of the document's id generator. Serializing this
   * state (and raising it past every numeric id at parse time) is what keeps
   * generated ids unique across save/load.
   */
  readonly idGeneratorState: IdGeneratorState;
}

/**
 * One section display record (Phase 46): a named, non-destructive section
 * plane — an AD-HOC plane (origin and unit-scale normal in canonical
 * millimetres, the resolved form a datum plane resolves to) with its kept
 * side and its display toggle. Up to {@link DOCUMENT_SECTION_LIMIT}
 * records address the viewport's clipping budget.
 */
export interface DocumentSection {
  readonly id: SectionId;
  /** The record's name (1-64 characters, the datum naming rule). */
  readonly name: string;
  /** The plane's world origin (mm), one component per axis, finite. */
  readonly origin: readonly [number, number, number];
  /** The plane's world normal, any finite non-zero vector (normalized on use). */
  readonly normal: readonly [number, number, number];
  /** `+1` keeps the normal's side, `−1` the opposite. */
  readonly keepSide: 1 | -1;
  /** Whether the viewport applies the record (off = persisted but inert). */
  readonly enabled: boolean;
}

/** How many section display records a document may carry (the clip budget). */
export const DOCUMENT_SECTION_LIMIT = 3;

/**
 * What an occurrence places into the assembly (Phase 50). A `body` source
 * addresses a body of the SAME document; a `document` source addresses
 * another document by the persistence layer's document id (an opaque,
 * project-stable string — cad-core never resolves it; the host does,
 * through the `@slopcad/api` documents router); a `component` source
 * addresses a registry component by its stable id (resolved by the host
 * through `@slopcad/cad-components`). Both opaque ids are validated as
 * non-empty strings of at most {@link OCCURRENCE_SOURCE_ID_MAX_LENGTH}
 * characters and are otherwise deliberately uninterpreted.
 */
export type OccurrenceSource =
  | { readonly kind: "body"; readonly bodyId: BodyId }
  | { readonly kind: "document"; readonly documentId: string }
  | { readonly kind: "component"; readonly componentId: string };

/** Longest accepted persistence-document / registry-component id. */
export const OCCURRENCE_SOURCE_ID_MAX_LENGTH = 128;

/**
 * The occurrence kinds a BOM table (Phase 53) distinguishes, declared per
 * occurrence: `default` (the wire-absent value — the row ships),
 * `phantom` (the row dissolves into its parent — sub-assembly headers),
 * and `purchased` (the row ships, geometry may not exist yet). Data only:
 * nothing in this phase consumes the flag beyond persistence and display.
 */
export const OCCURRENCE_BOM_FLAGS = [
  "default",
  "phantom",
  "purchased",
] as const;

export type OccurrenceBomFlag = (typeof OCCURRENCE_BOM_FLAGS)[number];

/**
 * How an occurrence is placed (Phase 50), resolved against the document's
 * datums by the executor: `identity` passes geometry through unmoved;
 * `offset` translates it; `datum` anchors it to a document datum's frame
 * (any datum kind resolves to a frame; a `cSys` is the canonical anchor)
 * with an optional further translation applied IN the anchor's frame.
 * Numeric today, parameter-driven transitively through the datum system —
 * the assembly ADR's documented reading of "from datum/parameters".
 */
export type OccurrencePlacement =
  | { readonly kind: "identity" }
  | {
      readonly kind: "offset";
      readonly translation: readonly [number, number, number];
    }
  | {
      readonly kind: "datum";
      readonly datumId: DatumId;
      readonly translation?: readonly [number, number, number];
    };

/**
 * A component occurrence (Phase 50): one placed reference to a source —
 * a body of this document, another document, or a registry component —
 * in the document's assembly. The record is pure structure: resolution
 * (source geometry, placement transforms, instance paths) lives in the
 * assembly module and runs at the executor boundary, never re-executing
 * the source's features.
 */
export interface DocumentOccurrence {
  readonly id: OccurrenceId;
  /** The occurrence's name (1-64 characters, the datum naming rule). */
  readonly name: string;
  readonly source: OccurrenceSource;
  readonly placement: OccurrencePlacement;
  /**
   * The BOM structure flag (`phantom`/`purchased`) — present exactly when
   * non-default, the id-generator counter precedent, so a flagless
   * occurrence serializes byte-identically to its pre-flag form.
   */
  readonly bomFlag?: Exclude<OccurrenceBomFlag, "default">;
}

/** Input accepted by {@link addOccurrence}; the id is generated when omitted. */
export interface DocumentOccurrenceInput {
  readonly id?: OccurrenceId;
  readonly name: string;
  readonly source: OccurrenceSource;
  readonly placement?: OccurrencePlacement;
  /** Absent/`"default"` stores as the wire-absent default. */
  readonly bomFlag?: OccurrenceBomFlag;
}

/** A kind-tagged view of any entity resolvable by id within a document. */
export type DocumentEntity =
  | { readonly kind: "parameter"; readonly parameter: Parameter }
  | { readonly kind: "body"; readonly body: Body }
  | { readonly kind: "feature"; readonly feature: FeatureRecord }
  | { readonly kind: "sketch"; readonly sketch: DocumentSketch }
  | { readonly kind: "datum"; readonly datum: DocumentDatum }
  | { readonly kind: "curve"; readonly curve: DocumentCurve };

/** Result of {@link addBody}: the next document plus the added body. */
export interface BodyAddResult {
  readonly document: CadDocument;
  readonly body: Body;
}

/** Result of {@link addFeature}: the next document plus the added record. */
export interface FeatureAddResult {
  readonly document: CadDocument;
  readonly feature: FeatureRecord;
}

/** Result of {@link addDocumentParameter}: next document plus the parameter. */
export interface DocumentParameterAddResult {
  readonly document: CadDocument;
  readonly parameter: Parameter;
}

/** Result of {@link addDocumentSketch}: next document plus the sketch. */
export interface DocumentSketchAddResult {
  readonly document: CadDocument;
  readonly sketch: DocumentSketch;
}

/** Result of {@link addDocumentReference}: next document plus the record. */
export interface DocumentReferenceAddResult {
  readonly document: CadDocument;
  readonly reference: DocumentReference;
}

/** Result of {@link addDocumentDatum}: next document plus the record. */
export interface DocumentDatumAddResult {
  readonly document: CadDocument;
  readonly datum: DocumentDatum;
}

/** Result of {@link addOccurrence}: the next document plus the occurrence. */
export interface OccurrenceAddResult {
  readonly document: CadDocument;
  readonly occurrence: DocumentOccurrence;
}

/** Stable failure codes produced when document input is rejected. */
export const DOCUMENT_ERROR_CODES = {
  malformed: "document/malformed",
  versionUnsupported: "document/version-unsupported",
  generatorStateInvalid: "document/generator-state-invalid",
  generatorExhausted: "document/generator-exhausted",
  idInvalid: "document/id-invalid",
  idConflict: "document/id-conflict",
  bodyNameInvalid: "document/body-name-invalid",
  bodyAppearanceInvalid: "document/body-appearance-invalid",
  sketchNameInvalid: "document/sketch-name-invalid",
  sketchPayloadInvalid: "document/sketch-payload-invalid",
  referenceNameInvalid: "document/reference-name-invalid",
  referencePayloadInvalid: "document/reference-payload-invalid",
  datumNameInvalid: "document/datum-name-invalid",
  sectionNameInvalid: "document/section-name-invalid",
  sectionLimitExceeded: "document/section-limit-exceeded",
  occurrenceNameInvalid: "assembly/occurrence-name-invalid",
  occurrenceSourceInvalid: "assembly/occurrence-source-invalid",
  occurrenceSourceUnknown: "assembly/occurrence-source-unknown",
  occurrencePlacementInvalid: "assembly/occurrence-placement-invalid",
  occurrenceBomFlagInvalid: "assembly/occurrence-bom-flag-invalid",
  curveNameInvalid: "document/curve-name-invalid",
  curvePayloadInvalid: "document/curve-payload-invalid",
  mateInvalid: "assembly/mate-invalid",
  jointInvalid: "assembly/joint-invalid",
  occurrenceInUse: "assembly/occurrence-in-use",
  configurationInvalid: "document/configuration-invalid",
  configurationUnknownParameter: "document/configuration-unknown-parameter",
  configurationUnknownFeature: "document/configuration-unknown-feature",
  configurationUnknownBody: "document/configuration-unknown-body",
  configurationInUse: "document/configuration-in-use",
  simulationInvalid: "document/simulation-invalid",
  simulationUnknownBody: "document/simulation-unknown-body",
  simulationUnknownMotor: "document/simulation-unknown-motor",
  simulationInUse: "document/simulation-in-use",
  motorInvalid: "document/motor-invalid",
  studyInvalid: "document/study-invalid",
  studyInUse: "document/study-in-use",
  datumPayloadInvalid: "document/datum-payload-invalid",
  featureKindInvalid: "document/feature-kind-invalid",
  inputKindInvalid: "document/input-kind-invalid",
  inputUnknown: "document/input-unknown",
  inputOrderInvalid: "document/input-order-invalid",
  outputUnknown: "document/output-unknown",
  notFound: "document/not-found",
  inUse: "document/in-use",
  reorderInvalid: "document/reorder-invalid",
} as const;

export type DocumentErrorCode =
  (typeof DOCUMENT_ERROR_CODES)[keyof typeof DOCUMENT_ERROR_CODES];

/** Structured failure describing why document input was rejected. */
export interface DocumentError extends ParseFailure {
  readonly code: DocumentErrorCode;
}

function docError(
  code: DocumentErrorCode,
  message: string,
  input: unknown,
): DocumentError {
  return { code, message, input };
}

function isPlainRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

const BODY_NAME_MAX_LENGTH = 64;

function validateBodyName(name: unknown): ParseResult<string, DocumentError> {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name.length > BODY_NAME_MAX_LENGTH
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.bodyNameInvalid,
        `A body name must be a string of 1-${BODY_NAME_MAX_LENGTH} characters.`,
        name,
      ),
    );
  }
  return ok(name);
}

/**
 * Validates a body-record appearance payload (Phase 59): the record's
 * appearance through {@link parseAppearance} and its face overrides
 * against the snapshot-scoping rules (integer face indices, the
 * {@link BODY_FACE_APPEARANCE_LIMIT} budget, each override's appearance
 * parsed through the same gate). The document's own structured failure
 * (`document/body-appearance-invalid`) wraps every rejection so the
 * command layer reports one code regardless of which field refused.
 */
function validateBodyAppearance(
  appearance: Appearance | undefined,
  faceAppearances: readonly FaceAppearanceOverride[] | undefined,
): ParseResult<
  {
    readonly appearance?: Appearance;
    readonly faceAppearances?: readonly FaceAppearanceOverride[];
  },
  DocumentError
> {
  const docFailure = (
    message: string,
    input: unknown,
  ): ParseResult<
    {
      readonly appearance?: Appearance;
      readonly faceAppearances?: readonly FaceAppearanceOverride[];
    },
    DocumentError
  > =>
    fail(docError(DOCUMENT_ERROR_CODES.bodyAppearanceInvalid, message, input));
  if (appearance !== undefined) {
    const parsed = parseAppearance(appearance);
    if (!parsed.ok) {
      return docFailure(
        `The body's appearance record is invalid: ${parsed.error.message}`,
        appearance,
      );
    }
  }
  if (faceAppearances !== undefined) {
    if (faceAppearances.length > BODY_FACE_APPEARANCE_LIMIT) {
      return docFailure(
        `A body carries at most ${String(BODY_FACE_APPEARANCE_LIMIT)} face appearance overrides.`,
        faceAppearances.length,
      );
    }
    for (const override of faceAppearances) {
      if (
        typeof override.face !== "number" ||
        !Number.isInteger(override.face) ||
        override.face < 0
      ) {
        return docFailure(
          "A face appearance override's face must be a non-negative integer (a synthetic face index of the body's topology snapshot).",
          override,
        );
      }
      const parsed = parseAppearance(override.appearance);
      if (!parsed.ok) {
        return docFailure(
          `A face appearance override's appearance is invalid: ${parsed.error.message}`,
          override,
        );
      }
    }
  }
  return ok({
    ...(appearance === undefined ? {} : { appearance }),
    ...(faceAppearances === undefined ? {} : { faceAppearances }),
  });
}

const FEATURE_KIND_PATTERN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

/**
 * Validates untrusted input as a feature kind string: 1-64 characters,
 * starting with a letter, drawn from letters, digits, dots, underscores, and
 * hyphens (real feature kinds arrive with the geometry-kernel phases). The
 * command layer reuses this so a serialized feature command and a document
 * feature record validate their kind through one source of truth.
 */
export function parseFeatureKind(
  kind: unknown,
): ParseResult<string, DocumentError> {
  if (typeof kind !== "string" || !FEATURE_KIND_PATTERN.test(kind)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.featureKindInvalid,
        "A feature kind must be 1-64 characters, start with a letter, and use only letters, digits, dots, underscores, and hyphens (real feature kinds arrive with the geometry-kernel phases).",
        kind,
      ),
    );
  }
  return ok(kind);
}

/**
 * Validates untrusted input as a {@link FeatureInputRef}: a plain object
 * whose `kind`/`id` pair is consistent (the id must carry the wire prefix of
 * its declared kind). The command layer reuses this so serialized commands
 * and feature records parse input references through one source of truth.
 */
export function parseFeatureInputRef(
  input: unknown,
): ParseResult<FeatureInputRef, DocumentError> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A feature input must be a plain object with kind and id fields.",
        input,
      ),
    );
  }
  const { kind } = input;
  if (kind === "parameter") {
    const parsed = parseParameterId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A parameter input reference must carry a valid parameter id: ${parsed.error.message}`,
          input,
        ),
      );
    }
    return ok(Object.freeze({ kind, id: parsed.value }));
  }
  if (kind === "feature") {
    const parsed = parseFeatureId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A feature input reference must carry a valid feature id: ${parsed.error.message}`,
          input,
        ),
      );
    }
    return ok(Object.freeze({ kind, id: parsed.value }));
  }
  if (kind === "body") {
    const parsed = parseBodyId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A body input reference must carry a valid body id: ${parsed.error.message}`,
          input,
        ),
      );
    }
    return ok(Object.freeze({ kind, id: parsed.value }));
  }
  if (kind === "sketch") {
    const parsed = parseSketchDocumentId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A sketch input reference must carry a valid sketch id: ${parsed.error.message}`,
          input,
        ),
      );
    }
    return ok(Object.freeze({ kind, id: parsed.value }));
  }
  if (kind === "reference") {
    const parsed = parseReferenceId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A reference input reference must carry a valid reference id: ${parsed.error.message}`,
          input,
        ),
      );
    }
    return ok(Object.freeze({ kind, id: parsed.value }));
  }
  if (kind === "datum") {
    const parsed = parseDatumId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A datum input reference must carry a valid datum id: ${parsed.error.message}`,
          input,
        ),
      );
    }
    return ok(Object.freeze({ kind, id: parsed.value }));
  }
  if (kind === "curve") {
    const parsed = parseCurveId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A curve input reference must carry a valid curve id: ${parsed.error.message}`,
          input,
        ),
      );
    }
    return ok(Object.freeze({ kind, id: parsed.value }));
  }
  return fail(
    docError(
      DOCUMENT_ERROR_CODES.inputKindInvalid,
      `A feature input kind must be one of: ${FEATURE_INPUT_KINDS.join(", ")}.`,
      input,
    ),
  );
}

function parseFeatureInputRefs(
  input: unknown,
): ParseResult<readonly FeatureInputRef[], DocumentError> {
  if (!Array.isArray(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "Feature inputs must be an array of input references.",
        input,
      ),
    );
  }
  const refs: FeatureInputRef[] = [];
  for (const entry of input) {
    const parsed = parseFeatureInputRef(entry);
    if (!parsed.ok) return parsed;
    refs.push(parsed.value);
  }
  return ok(Object.freeze(refs));
}

function parseBodyIdList(
  input: unknown,
): ParseResult<readonly BodyId[], DocumentError> {
  if (!Array.isArray(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "Feature outputs must be an array of body ids.",
        input,
      ),
    );
  }
  const ids: BodyId[] = [];
  for (const entry of input) {
    const parsed = parseBodyId(entry);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A feature output must be a valid body id: ${parsed.error.message}`,
          entry,
        ),
      );
    }
    ids.push(parsed.value);
  }
  return ok(Object.freeze(ids));
}

const NUMERIC_PAYLOAD_PATTERN = /^\d+$/;

/**
 * Keeps the registrable numeric id space inside the claimable range. Claims
 * are honored only up to Number.MAX_SAFE_INTEGER, and the generator never
 * emits beyond that bound either (see {@link generateId}), so a purely
 * numeric payload above it could never be claimed nor safely regenerated.
 * Rejecting such ids here — at every add and parse boundary, with the
 * stable `document/id-invalid` code — is what makes the claimable range
 * (numeric payloads of at most Number.MAX_SAFE_INTEGER) and the registrable
 * range coincide exactly, instead of leaving an unclaimable no-man's-land
 * above the bound.
 */
function unclaimablePayloadError(
  kind: CadIdKind,
  id: string,
): DocumentError | undefined {
  const payload = id.slice(CAD_ID_PREFIXES[kind].length + 1);
  if (!NUMERIC_PAYLOAD_PATTERN.test(payload)) return undefined;
  if (Number(payload) <= Number.MAX_SAFE_INTEGER) return undefined;
  return docError(
    DOCUMENT_ERROR_CODES.idInvalid,
    `A ${kind} id with a numeric payload above Number.MAX_SAFE_INTEGER (${Number.MAX_SAFE_INTEGER}) is outside the generator's claimable range and could collide with a generated id; use a non-numeric payload or a numeric value of at most ${Number.MAX_SAFE_INTEGER}.`,
    id,
  );
}

/**
 * Claims an explicit id's counter value in the generator state. Generated
 * ids are `<prefix>_<zero-padded counter>`, so only a purely numeric payload
 * can ever collide with a future emission. The add and parse boundaries
 * reject payloads above Number.MAX_SAFE_INTEGER first (see
 * {@link unclaimablePayloadError}), so the skip below is a backstop that
 * only shields direct branded-id callers (createDocument) from poisoning a
 * counter with an inexact value.
 */
function claimExplicitId(
  state: IdGeneratorState,
  kind: CadIdKind,
  id: string,
): IdGeneratorState {
  const payload = id.slice(CAD_ID_PREFIXES[kind].length + 1);
  if (!NUMERIC_PAYLOAD_PATTERN.test(payload)) return state;
  const value = Number(payload);
  if (value > Number.MAX_SAFE_INTEGER) return state;
  return state[kind] >= value
    ? state
    : Object.freeze({ ...state, [kind]: value });
}

/** Component-wise maximum of two generator states. */
function raiseGeneratorState(
  base: IdGeneratorState,
  floor: IdGeneratorState,
): IdGeneratorState {
  const raised: Record<CadIdKind, number> = {
    document: Math.max(base.document, floor.document),
    parameter: Math.max(base.parameter, floor.parameter),
    feature: Math.max(base.feature, floor.feature),
    body: Math.max(base.body, floor.body),
    reference: Math.max(base.reference, floor.reference),
    sketch: Math.max(base.sketch, floor.sketch),
    datum: Math.max(base.datum, floor.datum),
    section: Math.max(base.section, floor.section),
    occurrence: Math.max(base.occurrence, floor.occurrence),
    curve: Math.max(base.curve, floor.curve),
    sheet: Math.max(base.sheet, floor.sheet),
    drawingView: Math.max(base.drawingView, floor.drawingView),
    mate: Math.max(base.mate, floor.mate),
    joint: Math.max(base.joint, floor.joint),
    configuration: Math.max(base.configuration, floor.configuration),
    simulation: Math.max(base.simulation, floor.simulation),
    motor: Math.max(base.motor, floor.motor),
    study: Math.max(base.study, floor.study),
  };
  return Object.freeze(raised);
}

/** An id freshly emitted by the document's generator plus the advanced state. */
interface GeneratedId<I extends AnyCadId> {
  readonly id: I;
  readonly state: IdGeneratorState;
}

/**
 * Emits the next id of a kind from the document's own generator. The
 * generator's structural exhaustion refusal — a counter already at
 * Number.MAX_SAFE_INTEGER, beyond which float64 rounding could re-emit an
 * existing id — is converted here into a `document/generator-exhausted`
 * failure, so the caller's document stays untouched and the caller learns
 * of the refusal through the same structured channel as every other
 * rejection.
 */
function generateId<I extends AnyCadId>(
  state: IdGeneratorState,
  nextId: (generator: IdGenerator) => I,
): ParseResult<GeneratedId<I>, DocumentError> {
  const generator = createIdGenerator(state);
  try {
    const id = nextId(generator);
    return ok({ id, state: generator.state() });
  } catch (error) {
    if (!(error instanceof CadIdGeneratorExhaustedError)) throw error;
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.generatorExhausted,
        `The document's id generator can no longer emit ${error.kind} ids: its counter has reached Number.MAX_SAFE_INTEGER (${Number.MAX_SAFE_INTEGER}) and numeric payloads beyond it are outside the generator's contract. Add the entity with an explicit id instead.`,
        state,
      ),
    );
  }
}

function isIdRegistered(document: CadDocument, id: string): boolean {
  return (
    document.parameters.parameters.some((parameter) => parameter.id === id) ||
    document.bodies.some((body) => body.id === id) ||
    document.features.some((feature) => feature.id === id) ||
    document.sketches.some((sketch) => sketch.id === id) ||
    document.references.some((reference) => reference.id === id) ||
    document.datums.some((datum) => datum.id === id) ||
    document.sections.some((section) => section.id === id) ||
    document.occurrences.some((occurrence) => occurrence.id === id) ||
    document.curves.some((curve) => curve.id === id) ||
    document.mates.some((mate) => mate.id === id) ||
    document.joints.some((joint) => joint.id === id) ||
    document.configurations.some((configuration) => configuration.id === id) ||
    document.simulations.some((scenario) => scenario.id === id) ||
    document.motors.some((motor) => motor.id === id) ||
    document.studies.some((study) => study.id === id)
  );
}

/**
 * The structured in-use refusal when a CONFIGURATION references the entity:
 * removing a parameter, feature, or body a configuration row names would
 * silently dangle the row, so removal refuses until the row drops or is
 * edited (the occurrence-in-use precedent — removal never cascades).
 */
function configurationInUseError(
  document: CadDocument,
  kind: "parameter" | "feature" | "body",
  id: string,
): DocumentError | undefined {
  const holder = document.configurations.find((configuration) =>
    kind === "parameter"
      ? configuration.parameterOverrides.some(
          (override) => override.parameterId === id,
        )
      : kind === "feature"
        ? configuration.suppressedFeatures.some((featureId) => featureId === id)
        : configuration.hiddenBodies.some((bodyId) => bodyId === id),
  );
  if (holder === undefined) return undefined;
  return docError(
    DOCUMENT_ERROR_CODES.configurationInUse,
    `${kind === "parameter" ? "Parameter" : kind === "feature" ? "Feature" : "Body"} "${id}" is referenced by configuration "${holder.id}".`,
    id,
  );
}

/**
 * The structured in-use refusal when a SIMULATION references the entity:
 * removing a body a scenario's domain or material assignments name would
 * silently dangle the scenario, so removal refuses until the scenario
 * drops or is edited (`document/simulation-in-use`, the
 * configuration-in-use precedent — removal never cascades).
 */
function simulationInUseError(
  document: CadDocument,
  id: string,
): DocumentError | undefined {
  const holder = document.simulations.find(
    (scenario) =>
      (scenario.domain.kind === "body" &&
        scenario.domain.bodyIds.some((bodyId) => bodyId === id)) ||
      scenario.materials.some((row) => row.bodyId === id),
  );
  if (holder === undefined) return undefined;
  return docError(
    DOCUMENT_ERROR_CODES.simulationInUse,
    `Body "${id}" is referenced by simulation scenario "${holder.id}".`,
    id,
  );
}

/**
 * The structured in-use refusal when a scenario selects a MOTOR: removing
 * a motor record a scenario names would silently dangle its selection, so
 * removal refuses until the scenario drops or is edited.
 */
function motorInUseError(
  document: CadDocument,
  id: string,
): DocumentError | undefined {
  const holder = document.simulations.find(
    (scenario) => scenario.motorId === id,
  );
  if (holder === undefined) return undefined;
  return docError(
    DOCUMENT_ERROR_CODES.simulationInUse,
    `Motor "${id}" is selected by simulation scenario "${holder.id}".`,
    id,
  );
}

/**
 * The structured in-use refusal when a STUDY references the entity
 * (Phase 70b): removing a parameter a study's genome addresses, a motor a
 * discrete gene offers as a choice, or the scenario a study runs would
 * silently dangle the study, so removal refuses until the study drops or
 * is re-saved (`document/study-in-use`, the configuration-in-use
 * precedent — removal never cascades).
 */
function studyInUseError(
  document: CadDocument,
  kind: "parameter" | "motor" | "simulation",
  id: string,
): DocumentError | undefined {
  const holder = document.studies.find((study) =>
    kind === "parameter"
      ? study.genes.some(
          (gene) => gene.kind === "parameter" && gene.parameterId === id,
        )
      : kind === "motor"
        ? study.genes.some(
            (gene) =>
              gene.kind === "discrete" &&
              gene.choices.some((choice) => choice === id),
          )
        : study.scenarioId === id,
  );
  if (holder === undefined) return undefined;
  const label =
    kind === "parameter"
      ? "Parameter"
      : kind === "motor"
        ? "Motor"
        : "Simulation scenario";
  return docError(
    DOCUMENT_ERROR_CODES.studyInUse,
    `${label} "${id}" is referenced by study "${holder.id}".`,
    id,
  );
}

function featureInputResolves(
  document: CadDocument,
  ref: FeatureInputRef,
): boolean {
  if (ref.kind === "parameter") {
    return document.parameters.parameters.some(
      (parameter) => parameter.id === ref.id,
    );
  }
  if (ref.kind === "feature") {
    return document.features.some((feature) => feature.id === ref.id);
  }
  if (ref.kind === "sketch") {
    return document.sketches.some((sketch) => sketch.id === ref.id);
  }
  if (ref.kind === "reference") {
    return document.references.some((reference) => reference.id === ref.id);
  }
  if (ref.kind === "datum") {
    return document.datums.some((datum) => datum.id === ref.id);
  }
  if (ref.kind === "curve") {
    return document.curves.some((curve) => curve.id === ref.id);
  }
  return document.bodies.some((body) => body.id === ref.id);
}

/**
 * Creates an empty document under the given stable id. The document's own id
 * claims its counter in the generator state when its payload is numeric, so
 * later document-id emissions can never collide with it.
 */
export function createDocument(id: DocumentId): CadDocument {
  return Object.freeze({
    id,
    parameters: EMPTY_PARAMETER_COLLECTION,
    bodies: Object.freeze([]),
    features: Object.freeze([]),
    sketches: Object.freeze([]),
    references: Object.freeze([]),
    datums: Object.freeze([]),
    sections: Object.freeze([]),
    occurrences: Object.freeze([]),
    curves: Object.freeze([]),
    mates: Object.freeze([]),
    joints: Object.freeze([]),
    configurations: Object.freeze([]),
    simulations: Object.freeze([]),
    motors: Object.freeze([]),
    studies: Object.freeze([]),
    idGeneratorState: claimExplicitId(
      createIdGenerator().state(),
      "document",
      id,
    ),
  });
}

/** Returns the body with the given id, or undefined. */
export function getBody(document: CadDocument, id: BodyId): Body | undefined {
  return document.bodies.find((body) => body.id === id);
}

/** Returns the feature record with the given id, or undefined. */
export function getFeature(
  document: CadDocument,
  id: FeatureId,
): FeatureRecord | undefined {
  return document.features.find((feature) => feature.id === id);
}

/** Returns the sketch record with the given id, or undefined. */
export function getDocumentSketch(
  document: CadDocument,
  id: SketchDocumentId,
): DocumentSketch | undefined {
  return document.sketches.find((sketch) => sketch.id === id);
}

/** Returns the document-level parameter with the given id, or undefined. */
export function getDocumentParameter(
  document: CadDocument,
  id: ParameterId,
): Parameter | undefined {
  return getParameter(document.parameters, id);
}

/** Resolves any entity id (parameter, body, or feature) within the document. */
export function getDocumentEntity(
  document: CadDocument,
  id: AnyCadId,
): DocumentEntity | undefined {
  const parameter = document.parameters.parameters.find(
    (candidate) => candidate.id === id,
  );
  if (parameter !== undefined) return { kind: "parameter", parameter };
  const body = document.bodies.find((candidate) => candidate.id === id);
  if (body !== undefined) return { kind: "body", body };
  const feature = document.features.find((candidate) => candidate.id === id);
  if (feature !== undefined) return { kind: "feature", feature };
  const sketch = document.sketches.find((candidate) => candidate.id === id);
  if (sketch !== undefined) return { kind: "sketch", sketch };
  const datum = document.datums.find((candidate) => candidate.id === id);
  if (datum !== undefined) return { kind: "datum", datum };
  const curve = document.curves.find((candidate) => candidate.id === id);
  if (curve !== undefined) return { kind: "curve", curve };
  return undefined;
}

/**
 * Adds a body. Without an explicit id a deterministic id is generated from
 * the document's own generator; with one, the id is validated against the
 * document-wide registry (rejecting collisions with any entity kind) and its
 * numeric payload claims the generator counter.
 */
export function addBody(
  document: CadDocument,
  input: BodyInput,
): ParseResult<BodyAddResult, DocumentError> {
  const name = validateBodyName(input.name);
  if (!name.ok) return name;
  let id: BodyId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextBodyId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseBodyId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A body id must be a valid body id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    const unclaimable = unclaimablePayloadError("body", parsed.value);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, parsed.value)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `An entity with id "${parsed.value}" already exists in document "${document.id}".`,
          input,
        ),
      );
    }
    id = parsed.value;
    idGeneratorState = claimExplicitId(idGeneratorState, "body", parsed.value);
  }
  const appearanceCheck = validateBodyAppearance(
    input.appearance,
    input.faceAppearances,
  );
  if (!appearanceCheck.ok) return appearanceCheck;
  const body = Object.freeze({
    id,
    name: name.value,
    ...(input.kind === "sheet" ? { kind: "sheet" as const } : {}),
    ...(input.visible === undefined ? {} : { visible: input.visible }),
    ...(input.isolated === undefined ? {} : { isolated: input.isolated }),
    ...appearanceCheck.value,
  });
  return ok({
    document: Object.freeze({
      ...document,
      bodies: Object.freeze([...document.bodies, body]),
      idGeneratorState,
    }),
    body,
  });
}

/**
 * Updates a body's mutable record fields (Phase 44): the display name, the
 * two display flags, and — Phase 59 — the appearance record and its
 * face-level overrides. Only the fields the update CARRIES change — a
 * rename keeps the flags and the appearance, a visibility toggle keeps the
 * name — so each concern rides its own `body.update` command and undo
 * replays exactly what happened. `appearance: null` / `faceAppearances:
 * null` CLEAR the record (back to the scene default), the wire-absent
 * state; the name (when carried) follows {@link addBody}'s validation; the
 * flags (when carried) must be real booleans, never smuggled truthy values.
 */
export function updateBody(
  document: CadDocument,
  id: BodyId,
  input: {
    readonly name?: string;
    readonly visible?: boolean;
    readonly isolated?: boolean;
    readonly appearance?: Appearance | null;
    readonly faceAppearances?: readonly FaceAppearanceOverride[] | null;
  },
): ParseResult<CadDocument, DocumentError> {
  const body = getBody(document, id);
  if (body === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No body with id "${id}" exists in document "${document.id}".`,
        id,
      ),
    );
  }
  if (
    input.name === undefined &&
    input.visible === undefined &&
    input.isolated === undefined &&
    input.appearance === undefined &&
    input.faceAppearances === undefined
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A body update must carry at least one of a name, a visible flag, an isolated flag, an appearance record, or face appearance overrides.",
        input,
      ),
    );
  }
  let name = body.name;
  if (input.name !== undefined) {
    const validated = validateBodyName(input.name);
    if (!validated.ok) return validated;
    name = validated.value;
  }
  const visible = input.visible === undefined ? body.visible : input.visible;
  const isolated =
    input.isolated === undefined ? body.isolated : input.isolated;
  const appearance =
    input.appearance === undefined ? body.appearance : input.appearance;
  const faceAppearances =
    input.faceAppearances === undefined
      ? body.faceAppearances
      : input.faceAppearances;
  const appearanceCheck = validateBodyAppearance(
    appearance ?? undefined,
    faceAppearances ?? undefined,
  );
  if (!appearanceCheck.ok) return appearanceCheck;
  return ok(
    Object.freeze({
      ...document,
      bodies: Object.freeze(
        document.bodies.map((candidate) =>
          candidate.id === id
            ? Object.freeze({
                id,
                name,
                // The sheet kind (Phase 48) is record identity, not an
                // update field: the rebuild must carry it through.
                ...(body.kind === "sheet" ? { kind: "sheet" as const } : {}),
                ...(visible === undefined ? {} : { visible }),
                ...(isolated === undefined ? {} : { isolated }),
                // null clears the record back to the wire-absent default.
                ...(appearance === null || appearance === undefined
                  ? {}
                  : { appearance }),
                ...(faceAppearances === null || faceAppearances === undefined
                  ? {}
                  : { faceAppearances }),
              })
            : candidate,
        ),
      ),
    }),
  );
}

/**
 * Removes the body with the given id. Refused with `in-use` while any feature
 * declares the body as an input or output; removal never cascades.
 */
export function removeBody(
  document: CadDocument,
  id: BodyId,
): ParseResult<CadDocument, DocumentError> {
  if (getBody(document, id) === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No body with id "${id}" exists in document "${document.id}".`,
        id,
      ),
    );
  }
  const blocking = document.features.find(
    (feature) =>
      feature.outputs.includes(id) ||
      feature.inputs.some((ref) => ref.kind === "body" && ref.id === id),
  );
  if (blocking !== undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.inUse,
        `Body "${id}" is referenced by feature "${blocking.id}".`,
        id,
      ),
    );
  }
  const configurationUse = configurationInUseError(document, "body", id);
  if (configurationUse !== undefined) return fail(configurationUse);
  const simulationUse = simulationInUseError(document, id);
  if (simulationUse !== undefined) return fail(simulationUse);
  return ok(
    Object.freeze({
      ...document,
      bodies: Object.freeze(document.bodies.filter((body) => body.id !== id)),
    }),
  );
}

/**
 * Adds a feature record. The kind string and every input/output reference
 * are validated; each declared input must resolve to a live parameter,
 * feature, or body, and each output to an existing body. Without an explicit
 * id a deterministic id is generated from the document's own generator.
 */
export function addFeature(
  document: CadDocument,
  input: FeatureRecordInput,
): ParseResult<FeatureAddResult, DocumentError> {
  const kind = parseFeatureKind(input.kind);
  if (!kind.ok) return kind;
  const inputs = parseFeatureInputRefs(input.inputs);
  if (!inputs.ok) return inputs;
  const outputs = parseBodyIdList(input.outputs);
  if (!outputs.ok) return outputs;
  let id: FeatureId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextFeatureId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseFeatureId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A feature id must be a valid feature id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    const unclaimable = unclaimablePayloadError("feature", parsed.value);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, parsed.value)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `An entity with id "${parsed.value}" already exists in document "${document.id}".`,
          input,
        ),
      );
    }
    id = parsed.value;
    idGeneratorState = claimExplicitId(
      idGeneratorState,
      "feature",
      parsed.value,
    );
  }
  for (const ref of inputs.value) {
    if (!featureInputResolves(document, ref)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.inputUnknown,
          `Feature input (${ref.kind} "${ref.id}") does not resolve to an entity in document "${document.id}".`,
          input,
        ),
      );
    }
  }
  for (const output of outputs.value) {
    if (getBody(document, output) === undefined) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.outputUnknown,
          `Feature output body "${output}" does not exist in document "${document.id}".`,
          input,
        ),
      );
    }
  }
  const feature = Object.freeze({
    id,
    kind: kind.value,
    inputs: inputs.value,
    outputs: outputs.value,
  });
  return ok({
    document: Object.freeze({
      ...document,
      features: Object.freeze([...document.features, feature]),
      idGeneratorState,
    }),
    feature,
  });
}

/**
 * Removes the feature record with the given id. Refused with `in-use` while
 * another feature declares it as an input; removal never cascades, so the
 * removed feature's output bodies remain in the document.
 */
export function removeFeature(
  document: CadDocument,
  id: FeatureId,
): ParseResult<CadDocument, DocumentError> {
  if (getFeature(document, id) === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No feature with id "${id}" exists in document "${document.id}".`,
        id,
      ),
    );
  }
  const blocking = document.features.find((feature) =>
    feature.inputs.some((ref) => ref.kind === "feature" && ref.id === id),
  );
  if (blocking !== undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.inUse,
        `Feature "${id}" is referenced by feature "${blocking.id}".`,
        id,
      ),
    );
  }
  const configurationUse = configurationInUseError(document, "feature", id);
  if (configurationUse !== undefined) return fail(configurationUse);
  return ok(
    Object.freeze({
      ...document,
      features: Object.freeze(
        document.features.filter((feature) => feature.id !== id),
      ),
    }),
  );
}

/**
 * The mutable fields of a feature record — everything except its identity —
 * as accepted by {@link updateFeature}. Semantics are wholesale replacement
 * (Phase 7 `feature.update` semantics): the record ends with exactly these
 * kind, inputs, and outputs.
 */
export interface FeatureRecordUpdate {
  readonly kind: string;
  readonly inputs: readonly FeatureInputRef[];
  readonly outputs: readonly BodyId[];
}

/** Result of {@link updateFeature}: the next document plus the replaced record. */
export interface FeatureUpdateResult {
  readonly document: CadDocument;
  readonly feature: FeatureRecord;
}

/**
 * Replaces a feature record's mutable fields — kind, inputs, and outputs —
 * keeping its id, its position in the feature list, the document's id
 * generator state, and every other feature (downstream references point at
 * the stable id, so they survive the update unchanged).
 *
 * The replacement is validated exactly like {@link addFeature} (kind shape,
 * input reference shape and resolution, output existence), plus one rule
 * that add-time validation gets for free and an update would otherwise
 * lose: a feature input of kind `feature` must reference a feature declared
 * *earlier* in the feature list (`document/input-order-invalid` otherwise —
 * this also covers self-reference). The feature list is kept backward-
 * referencable because {@link parseCadDocument} rebuilds documents by
 * replaying the records in order, so an update that introduced a forward or
 * self reference would produce a document that no longer round-trips through
 * {@link serializeCadDocument} and {@link parseCadDocument} exactly.
 */
export function updateFeature(
  document: CadDocument,
  id: FeatureId,
  update: FeatureRecordUpdate,
): ParseResult<FeatureUpdateResult, DocumentError> {
  const kind = parseFeatureKind(update.kind);
  if (!kind.ok) return kind;
  const inputs = parseFeatureInputRefs(update.inputs);
  if (!inputs.ok) return inputs;
  const outputs = parseBodyIdList(update.outputs);
  if (!outputs.ok) return outputs;
  const index = document.features.findIndex((feature) => feature.id === id);
  if (index < 0) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No feature with id "${id}" exists in document "${document.id}".`,
        id,
      ),
    );
  }
  for (const ref of inputs.value) {
    if (ref.kind === "feature") {
      const target = document.features.findIndex(
        (feature) => feature.id === ref.id,
      );
      if (target < 0) {
        return fail(
          docError(
            DOCUMENT_ERROR_CODES.inputUnknown,
            `Feature input (feature "${ref.id}") does not resolve to an entity in document "${document.id}".`,
            update,
          ),
        );
      }
      if (target >= index) {
        return fail(
          docError(
            DOCUMENT_ERROR_CODES.inputOrderInvalid,
            `Feature "${id}" cannot reference feature "${ref.id}" as an input: feature inputs must reference features declared earlier in the document, so the record list stays replayable in order.`,
            update,
          ),
        );
      }
      continue;
    }
    if (!featureInputResolves(document, ref)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.inputUnknown,
          `Feature input (${ref.kind} "${ref.id}") does not resolve to an entity in document "${document.id}".`,
          update,
        ),
      );
    }
  }
  for (const output of outputs.value) {
    if (getBody(document, output) === undefined) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.outputUnknown,
          `Feature output body "${output}" does not exist in document "${document.id}".`,
          update,
        ),
      );
    }
  }
  const feature = Object.freeze({
    id,
    kind: kind.value,
    inputs: inputs.value,
    outputs: outputs.value,
  });
  const features = [...document.features];
  features[index] = feature;
  return ok({
    document: Object.freeze({
      ...document,
      features: Object.freeze(features),
    }),
    feature,
  });
}

/**
 * Moves the feature `id` to immediately after `afterFeatureId` (or to the
 * front when the anchor is `null`) — the Phase 20 reorder as a document
 * substrate operation. The move and its validation are the pure
 * {@link reorderFeatureRecords} rule (the input-order replayability rule is
 * enforced on the RESULT), with failures remapped to this module's stable
 * codes: an unknown moved feature is `document/not-found`; an invalid
 * anchor or an order-rule violation is `document/reorder-invalid`. Like
 * every substrate operation it is pure: the input document is untouched,
 * records keep their identities, and the id generator state is unchanged.
 */
export function reorderFeature(
  document: CadDocument,
  id: FeatureId,
  afterFeatureId: FeatureId | null,
): ParseResult<CadDocument, DocumentError> {
  const reordered = reorderFeatureRecords(
    document.features,
    id,
    afterFeatureId,
  );
  if (!reordered.ok) {
    const code =
      reordered.error.code === FEATURE_HISTORY_ERROR_CODES.reorderUnknownFeature
        ? DOCUMENT_ERROR_CODES.notFound
        : DOCUMENT_ERROR_CODES.reorderInvalid;
    return fail(docError(code, reordered.error.message, reordered.error.input));
  }
  return ok(Object.freeze({ ...document, features: reordered.value }));
}

/**
 * Adds a document-level parameter through the reused collection machinery.
 * The id is checked against the document-wide registry first (a duplicate is
 * `document/id-conflict`); the collection's own structured failures (name
 * conflicts, invalid values, expressions, metadata) propagate unchanged.
 * Without an explicit id a deterministic parameter id is generated.
 */
export function addDocumentParameter(
  document: CadDocument,
  input: DocumentParameterInput,
): ParseResult<DocumentParameterAddResult, DocumentError | ParameterError> {
  let id: ParameterId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextParameterId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const unclaimable = unclaimablePayloadError("parameter", input.id);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, input.id)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `An entity with id "${input.id}" already exists in document "${document.id}".`,
          input,
        ),
      );
    }
    id = input.id;
    idGeneratorState = claimExplicitId(idGeneratorState, "parameter", input.id);
  }
  const added = addParameter(document.parameters, { ...input, id });
  if (!added.ok) return added;
  const parameter = getParameter(added.value, id);
  if (parameter === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        `The added parameter "${id}" could not be read back from the collection.`,
        input,
      ),
    );
  }
  return ok({
    document: Object.freeze({
      ...document,
      parameters: added.value,
      idGeneratorState,
    }),
    parameter,
  });
}

/**
 * The structured blockers of a parameter deletion: the names of the OTHER
 * parameters whose stored expressions read it, and the features whose
 * declared inputs consume it. Carried on the refusal's `input` so the
 * command surface (and any host above it) can render each blocker class
 * precisely, and pinned by the delete-command tests.
 */
export interface ParameterDeleteBlockers {
  /** Names of the parameters whose stored expressions reference the target. */
  readonly variables: readonly string[];
  /** The features whose inputs consume the target, with their kinds. */
  readonly features: readonly {
    readonly id: FeatureId;
    readonly kind: string;
  }[];
}

/**
 * Renames a document-level parameter through the collection machinery:
 * the name moves AND every stored expression identifier referencing the old
 * name is rewritten to the new one in the same pure transition (feature
 * inputs reference parameters BY ID, so they are untouched — the rewrite is
 * expression-lexical only). The collection's structured failures (not-found,
 * name rules, uniqueness) propagate unchanged.
 *
 * The rewrite is graph-preserving by name isomorphism — every reference
 * still resolves through the same names to the same ids — so a rename
 * cannot close a cycle that did not already exist; the one reachable corner
 * is a pre-existing DANGLING reference (a name no parameter owned until
 * this rename gave it one, possible only through the bulk substrate or the
 * parse boundary, never the command vocabulary). The cycle guard here turns
 * that corner into the structured `parameter/cycle` refusal — with the
 * closing chain named — instead of a silently-cycling document.
 */
export function renameDocumentParameter(
  document: CadDocument,
  id: ParameterId,
  name: string,
): ParseResult<CadDocument, DocumentError | ParameterError> {
  const renamed = renameParameter(document.parameters, id, name);
  if (!renamed.ok) return renamed;
  const cycle = findParameterCycle(renamed.value);
  if (cycle !== null) {
    return fail(
      parameterCycleError(cycle, renamed.value, "Renaming this parameter"),
    );
  }
  return ok(Object.freeze({ ...document, parameters: renamed.value }));
}

/**
 * Removes a document-level parameter. Refused with `in-use` while ANY
 * reference remains, naming every blocker in the one structured refusal:
 * the parameters whose stored expressions read it (by name) and the
 * features whose declared inputs consume it (by id and kind) — the
 * expression readers are the vocabulary the expression variables render,
 * the feature consumers the `document/in-use` guard has always enforced.
 * Configurations keep their own later guard (`configuration-in-use`, the
 * same order the body/feature removals use). Unknown ids surface the
 * collection's `parameter/not-found`.
 */
export function removeDocumentParameter(
  document: CadDocument,
  id: ParameterId,
): ParseResult<CadDocument, DocumentError | ParameterError> {
  const target = getParameter(document.parameters, id);
  const variables =
    target === undefined
      ? []
      : document.parameters.parameters
          .filter(
            (parameter) =>
              parameter.id !== id &&
              parameter.expression !== null &&
              extractExpressionDependencies(parameter.expression).has(
                target.name,
              ),
          )
          .map((parameter) => parameter.name);
  const features = document.features
    .filter((feature) =>
      feature.inputs.some((ref) => ref.kind === "parameter" && ref.id === id),
    )
    .map((feature) => ({ id: feature.id, kind: feature.kind }));
  if (target !== undefined && (variables.length > 0 || features.length > 0)) {
    const parts: string[] = [];
    if (variables.length > 0) {
      parts.push(
        variables.length === 1
          ? `the variable "${String(variables[0])}" reads it in its stored expression`
          : `the variables ${variables.map((name) => `"${name}"`).join(", ")} read it in their stored expressions`,
      );
    }
    if (features.length > 0) {
      parts.push(
        features.length === 1
          ? `the feature "${String(features[0]?.id)}" (${String(features[0]?.kind)}) consumes it as an input`
          : `the features ${features.map((feature) => `"${feature.id}" (${feature.kind})`).join(", ")} consume it as inputs`,
      );
    }
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.inUse,
        `Parameter "${target.name}" is still referenced: ${parts.join("; ")}.`,
        Object.freeze({
          variables,
          features,
        }) satisfies ParameterDeleteBlockers,
      ),
    );
  }
  const configurationUse = configurationInUseError(document, "parameter", id);
  if (configurationUse !== undefined) return fail(configurationUse);
  const studyUse = studyInUseError(document, "parameter", id);
  if (studyUse !== undefined) return fail(studyUse);
  const removed = removeParameter(document.parameters, id);
  if (!removed.ok) return removed;
  return ok(Object.freeze({ ...document, parameters: removed.value }));
}

/** A sketch name shares the body name rules (1-64 characters). */
function validateSketchName(name: unknown): ParseResult<string, DocumentError> {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name.length > BODY_NAME_MAX_LENGTH
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.sketchNameInvalid,
        `A sketch name must be a string of 1-${BODY_NAME_MAX_LENGTH} characters.`,
        name,
      ),
    );
  }
  return ok(name);
}

/** A sketch payload must be a plain object (its schema is the sketch domain's). */
function validateSketchPayload(
  sketch: unknown,
): ParseResult<Readonly<Record<string, unknown>>, DocumentError> {
  if (!isPlainRecord(sketch)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.sketchPayloadInvalid,
        "A sketch record's payload must be a plain object (the sketch domain's canonical serialized form).",
        sketch,
      ),
    );
  }
  return ok(sketch);
}

/**
 * Deep-freezes plain serialized data (the sketch payload's contract shape —
 * acyclic records and arrays): a recursive copy with every level frozen,
 * non-container values passing through untouched. The stored sketch record
 * thereby owns its payload outright — nothing stays shared with, or
 * mutable through, the caller's input.
 */
function deepFreezePlainData(value: unknown): unknown {
  if (Array.isArray(value)) {
    return Object.freeze(value.map(deepFreezePlainData));
  }
  if (isPlainRecord(value)) {
    const frozen: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      frozen[key] = deepFreezePlainData(entry);
    }
    return Object.freeze(frozen);
  }
  return value;
}

function frozenSketchPayload(
  payload: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  // The recursion preserves the payload's shape (record in, record out).
  return deepFreezePlainData(payload) as Readonly<Record<string, unknown>>;
}

function frozenReferencePayload(
  payload: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  // The recursion preserves the payload's shape (record in, record out).
  return deepFreezePlainData(payload) as Readonly<Record<string, unknown>>;
}

/**
 * Adds a sketch document entity. The payload is stored verbatim (deeply
 * frozen — a recursive freeze over its plain data); its schema is the
 * sketch domain's, validated there on use.
 */
export function addDocumentSketch(
  document: CadDocument,
  input: DocumentSketchInput,
): ParseResult<DocumentSketchAddResult, DocumentError> {
  const name = validateSketchName(input.name);
  if (!name.ok) return name;
  const payload = validateSketchPayload(input.sketch);
  if (!payload.ok) return payload;
  let id: SketchDocumentId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextSketchDocumentId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseSketchDocumentId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A sketch id must be a valid sketch id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    const unclaimable = unclaimablePayloadError("sketch", parsed.value);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, parsed.value)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `An entity with id "${parsed.value}" already exists in document "${document.id}".`,
          input,
        ),
      );
    }
    id = parsed.value;
    idGeneratorState = claimExplicitId(
      idGeneratorState,
      "sketch",
      parsed.value,
    );
  }
  const sketch = Object.freeze({
    id,
    name: name.value,
    sketch: frozenSketchPayload(payload.value),
  });
  return ok({
    document: Object.freeze({
      ...document,
      sketches: Object.freeze([...document.sketches, sketch]),
      idGeneratorState,
    }),
    sketch,
  });
}

/**
 * Removes the sketch record with the given id. Refused with `in-use` while
 * any feature declares it as an input; removal never cascades.
 */
export function removeDocumentSketch(
  document: CadDocument,
  id: SketchDocumentId,
): ParseResult<CadDocument, DocumentError> {
  if (getDocumentSketch(document, id) === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No sketch with id "${id}" exists in document "${document.id}".`,
        id,
      ),
    );
  }
  const blocking = document.features.find((feature) =>
    feature.inputs.some((ref) => ref.kind === "sketch" && ref.id === id),
  );
  if (blocking !== undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.inUse,
        `Sketch "${id}" is referenced by feature "${blocking.id}".`,
        id,
      ),
    );
  }
  return ok(
    Object.freeze({
      ...document,
      sketches: Object.freeze(
        document.sketches.filter((sketch) => sketch.id !== id),
      ),
    }),
  );
}

/** Authored fields {@link updateDocumentSketch} may change; absent = unchanged. */
export interface DocumentSketchUpdate {
  readonly name?: string;
  readonly sketch?: Readonly<Record<string, unknown>>;
}

/**
 * Updates one sketch record's authored fields — the name, the payload, or
 * both — with every changed field re-validated exactly as
 * {@link addDocumentSketch} validates it (the body.update partial-update
 * discipline): only the carried fields move, so a rename keeps the stored
 * payload and a payload replace keeps the name. An unknown id is the
 * structured not-found refusal; a payload replace is legal even while a
 * feature consumes the sketch — the consuming feature re-derives the new
 * profile at the next regeneration, exactly like an in-panel sketch edit.
 */
export function updateDocumentSketch(
  document: CadDocument,
  id: SketchDocumentId,
  update: DocumentSketchUpdate,
): ParseResult<CadDocument, DocumentError> {
  const existing = getDocumentSketch(document, id);
  if (existing === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No sketch with id "${id}" exists in document "${document.id}".`,
        id,
      ),
    );
  }
  let name = existing.name;
  if (update.name !== undefined) {
    const checked = validateSketchName(update.name);
    if (!checked.ok) return checked;
    name = checked.value;
  }
  let sketch = existing.sketch;
  if (update.sketch !== undefined) {
    const checked = validateSketchPayload(update.sketch);
    if (!checked.ok) return checked;
    sketch = frozenSketchPayload(checked.value);
  }
  return ok(
    Object.freeze({
      ...document,
      sketches: Object.freeze(
        document.sketches.map((record) =>
          record.id === id
            ? Object.freeze({ ...record, name, sketch })
            : record,
        ),
      ),
    }),
  );
}

/** A reference name shares the body name rules (1-64 characters). */
function validateReferenceName(
  name: unknown,
): ParseResult<string, DocumentError> {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name.length > BODY_NAME_MAX_LENGTH
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.referenceNameInvalid,
        `A reference name must be a string of 1-${BODY_NAME_MAX_LENGTH} characters.`,
        name,
      ),
    );
  }
  return ok(name);
}

/** A reference payload must be a plain object (its schema is the persistent-reference module's). */
function validateReferencePayload(
  reference: unknown,
): ParseResult<Readonly<Record<string, unknown>>, DocumentError> {
  if (!isPlainRecord(reference)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.referencePayloadInvalid,
        "A reference record's payload must be a plain object (the persistent-reference module's canonical serialized form).",
        reference,
      ),
    );
  }
  return ok(reference);
}

/**
 * Adds a persistent-reference document entity. The payload is stored
 * verbatim (deeply frozen, the sketch discipline); its schema is the
 * persistent-reference module's, validated there on use
 * (`parseTopologyReference`).
 */
export function addDocumentReference(
  document: CadDocument,
  input: DocumentReferenceInput,
): ParseResult<DocumentReferenceAddResult, DocumentError> {
  const name = validateReferenceName(input.name);
  if (!name.ok) return name;
  const payload = validateReferencePayload(input.reference);
  if (!payload.ok) return payload;
  let id: ReferenceId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextReferenceId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseReferenceId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A reference id must be a valid reference id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    const unclaimable = unclaimablePayloadError("reference", parsed.value);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, parsed.value)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `An entity with id "${parsed.value}" already exists in document "${document.id}".`,
          input,
        ),
      );
    }
    id = parsed.value;
    idGeneratorState = claimExplicitId(
      idGeneratorState,
      "reference",
      parsed.value,
    );
  }
  const reference = Object.freeze({
    id,
    name: name.value,
    reference: frozenReferencePayload(payload.value),
  });
  return ok({
    document: Object.freeze({
      ...document,
      references: Object.freeze([...document.references, reference]),
      idGeneratorState,
    }),
    reference,
  });
}

/**
 * Removes the reference record with the given id. Refused with `in-use`
 * while any feature declares it as an input; removal never cascades.
 */
export function removeDocumentReference(
  document: CadDocument,
  id: ReferenceId,
): ParseResult<CadDocument, DocumentError> {
  if (getDocumentReference(document, id) === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No reference with id "${id}" exists in document "${document.id}".`,
        id,
      ),
    );
  }
  const blocking = document.features.find((feature) =>
    feature.inputs.some((ref) => ref.kind === "reference" && ref.id === id),
  );
  if (blocking !== undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.inUse,
        `Reference "${id}" is referenced by feature "${blocking.id}".`,
        id,
      ),
    );
  }
  return ok(
    Object.freeze({
      ...document,
      references: Object.freeze(
        document.references.filter((reference) => reference.id !== id),
      ),
    }),
  );
}

/**
 * Returns the reference record with the given id, or undefined.
 */
export function getDocumentReference(
  document: CadDocument,
  id: ReferenceId,
): DocumentReference | undefined {
  return document.references.find((reference) => reference.id === id);
}

/** A datum name shares the body name rules (1-64 characters). */
function validateDatumName(name: unknown): ParseResult<string, DocumentError> {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name.length > BODY_NAME_MAX_LENGTH
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.datumNameInvalid,
        `A datum name must be a string of 1-${BODY_NAME_MAX_LENGTH} characters.`,
        name,
      ),
    );
  }
  return ok(name);
}

/**
 * A datum payload must be a plain object (its schema is the datum module's,
 * validated there on use through `parseDatumPayload`).
 */
function validateDatumPayload(
  datum: unknown,
): ParseResult<Readonly<Record<string, unknown>>, DocumentError> {
  if (!isPlainRecord(datum)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.datumPayloadInvalid,
        "A datum record's payload must be a plain object (the datum module's canonical serialized form).",
        datum,
      ),
    );
  }
  return ok(datum);
}

function frozenDatumPayload(
  payload: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  // The recursion preserves the payload's shape (record in, record out).
  return deepFreezePlainData(payload) as Readonly<Record<string, unknown>>;
}

/**
 * Adds a named datum document entity. The payload is stored verbatim
 * (deeply frozen, the sketch discipline); its schema is the datum module's,
 * validated there on use (`parseDatumPayload`).
 */
export function addDocumentDatum(
  document: CadDocument,
  input: DocumentDatumInput,
): ParseResult<DocumentDatumAddResult, DocumentError> {
  const name = validateDatumName(input.name);
  if (!name.ok) return name;
  const payload = validateDatumPayload(input.datum);
  if (!payload.ok) return payload;
  let id: DatumId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextDatumId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseDatumId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A datum id must be a valid datum id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    const unclaimable = unclaimablePayloadError("datum", parsed.value);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, parsed.value)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `An entity with id "${parsed.value}" already exists in document "${document.id}".`,
          input,
        ),
      );
    }
    id = parsed.value;
    idGeneratorState = claimExplicitId(idGeneratorState, "datum", parsed.value);
  }
  const datum = Object.freeze({
    id,
    name: name.value,
    datum: frozenDatumPayload(payload.value),
  });
  return ok({
    document: Object.freeze({
      ...document,
      datums: Object.freeze([...document.datums, datum]),
      idGeneratorState,
    }),
    datum,
  });
}

/**
 * Removes the datum record with the given id. Refused with `in-use` while
 * any feature declares it as an input; removal never cascades.
 */
export function removeDocumentDatum(
  document: CadDocument,
  id: DatumId,
): ParseResult<CadDocument, DocumentError> {
  if (getDocumentDatum(document, id) === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No datum with id "${id}" exists in document "${document.id}".`,
        id,
      ),
    );
  }
  const blocking = document.features.find((feature) =>
    feature.inputs.some((ref) => ref.kind === "datum" && ref.id === id),
  );
  if (blocking !== undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.inUse,
        `Datum "${id}" is referenced by feature "${blocking.id}".`,
        id,
      ),
    );
  }
  return ok(
    Object.freeze({
      ...document,
      datums: Object.freeze(document.datums.filter((datum) => datum.id !== id)),
    }),
  );
}

/**
 * Returns the datum record with the given id, or undefined.
 */
export function getDocumentDatum(
  document: CadDocument,
  id: DatumId,
): DocumentDatum | undefined {
  return document.datums.find((datum) => datum.id === id);
}

/**
 * Validates an occurrence source against its document (Phase 50): a
 * `body` source must address an existing body of the SAME document; the
 * opaque `document`/`component` ids are validated as bounded non-empty
 * strings and are otherwise resolved by the host, never here.
 */
function validateOccurrenceSource(
  document: CadDocument,
  source: OccurrenceSource,
): DocumentError | undefined {
  if (source.kind === "body") {
    if (!document.bodies.some((body) => body.id === source.bodyId)) {
      return docError(
        DOCUMENT_ERROR_CODES.occurrenceSourceUnknown,
        `The occurrence's body source ${String(source.bodyId)} does not exist in this document.`,
        source,
      );
    }
    return undefined;
  }
  const opaqueId =
    source.kind === "document" ? source.documentId : source.componentId;
  if (
    typeof opaqueId !== "string" ||
    opaqueId.length === 0 ||
    opaqueId.length > OCCURRENCE_SOURCE_ID_MAX_LENGTH
  ) {
    return docError(
      DOCUMENT_ERROR_CODES.occurrenceSourceInvalid,
      `A ${source.kind} source id must be a string of 1-${OCCURRENCE_SOURCE_ID_MAX_LENGTH} characters.`,
      source,
    );
  }
  return undefined;
}

/**
 * Validates an occurrence placement structurally: finite translation
 * triples and, for a `datum` anchor, an existing document datum. Frame
 * RESOLUTION (the datum's geometry, topology-dependent definitions) runs
 * at the executor boundary through the assembly module's resolver seam —
 * the same split the datum feature inputs use.
 */
function validateOccurrencePlacement(
  document: CadDocument,
  placement: OccurrencePlacement,
): DocumentError | undefined {
  const translationInvalid = (
    translation: readonly [number, number, number] | undefined,
  ): boolean =>
    translation !== undefined &&
    (translation.length !== 3 ||
      translation.some((component) => !Number.isFinite(component)));
  if (placement.kind === "identity") return undefined;
  if (placement.kind === "offset") {
    if (translationInvalid(placement.translation)) {
      return docError(
        DOCUMENT_ERROR_CODES.occurrencePlacementInvalid,
        "An offset placement must carry a finite xyz translation triple.",
        placement,
      );
    }
    return undefined;
  }
  if (!document.datums.some((datum) => datum.id === placement.datumId)) {
    return docError(
      DOCUMENT_ERROR_CODES.occurrencePlacementInvalid,
      `The occurrence's datum anchor ${String(placement.datumId)} does not exist in this document.`,
      placement,
    );
  }
  if (translationInvalid(placement.translation)) {
    return docError(
      DOCUMENT_ERROR_CODES.occurrencePlacementInvalid,
      "A datum placement's optional translation must be a finite xyz triple.",
      placement,
    );
  }
  return undefined;
}

/** Normalizes authored placement input: absent becomes identity, triples detach. */
function normalizeOccurrencePlacement(
  placement: OccurrencePlacement | undefined,
): OccurrencePlacement {
  if (placement === undefined) return { kind: "identity" };
  if (placement.kind === "offset") {
    return {
      kind: "offset",
      translation: [
        placement.translation[0],
        placement.translation[1],
        placement.translation[2],
      ],
    };
  }
  if (placement.kind === "datum") {
    return placement.translation === undefined
      ? { kind: "datum", datumId: placement.datumId }
      : {
          kind: "datum",
          datumId: placement.datumId,
          translation: [
            placement.translation[0],
            placement.translation[1],
            placement.translation[2],
          ],
        };
  }
  return placement;
}

/**
 * Adds one component occurrence (Phase 50) — the datum builders'
 * discipline: an explicit id must be well formed and unclaimed (or the
 * next generated id is minted), the name carries the datum naming rule,
 * the source must address an existing body when it names one, the datum
 * anchor must exist when the placement names one, and the BOM flag must
 * be a declared value.
 */
export function addOccurrence(
  document: CadDocument,
  input: DocumentOccurrenceInput,
): ParseResult<OccurrenceAddResult, DocumentError> {
  const name =
    typeof input.name === "string" &&
    input.name.length >= 1 &&
    input.name.length <= 64
      ? input.name
      : null;
  if (name === null) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.occurrenceNameInvalid,
        "An occurrence name must be a string of 1-64 characters.",
        input.name,
      ),
    );
  }
  const sourceError = validateOccurrenceSource(document, input.source);
  if (sourceError !== undefined) return fail(sourceError);
  const placement = normalizeOccurrencePlacement(input.placement);
  const placementError = validateOccurrencePlacement(document, placement);
  if (placementError !== undefined) return fail(placementError);
  if (
    input.bomFlag !== undefined &&
    !OCCURRENCE_BOM_FLAGS.includes(input.bomFlag)
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.occurrenceBomFlagInvalid,
        `An occurrence BOM flag must be one of: ${OCCURRENCE_BOM_FLAGS.join(", ")}.`,
        input.bomFlag,
      ),
    );
  }
  let id: OccurrenceId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextOccurrenceId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseOccurrenceId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `An occurrence id must be a valid occurrence id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    const unclaimable = unclaimablePayloadError("occurrence", parsed.value);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, parsed.value)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `The occurrence id ${String(parsed.value)} is already registered in this document.`,
          parsed.value,
        ),
      );
    }
    id = parsed.value;
  }
  const bomFlag: DocumentOccurrence["bomFlag"] =
    input.bomFlag === undefined || input.bomFlag === "default"
      ? undefined
      : input.bomFlag;
  const occurrence: DocumentOccurrence = Object.freeze({
    id,
    name,
    source: input.source,
    placement,
    ...(bomFlag === undefined ? {} : { bomFlag }),
  });
  return ok({
    document: Object.freeze({
      ...document,
      occurrences: Object.freeze([...document.occurrences, occurrence]),
      idGeneratorState,
    }),
    occurrence,
  });
}

/**
 * Removes one occurrence by id (structured not-found refusal otherwise).
 * Nothing in the document references an occurrence — features consume
 * bodies/sketches/datums, not placements — EXCEPT the Phase 51 mates and
 * joints, which address occurrences directly: removal is refused with
 * `assembly/occurrence-in-use` while any survives, the document model's
 * `document/in-use` discipline applied to the assembly vocabulary (drop
 * the mates/joints first). Sub-assembly EDGES cross documents and are
 * the host's graph.
 */
export function removeOccurrence(
  document: CadDocument,
  id: OccurrenceId,
): ParseResult<CadDocument, DocumentError> {
  if (!document.occurrences.some((occurrence) => occurrence.id === id)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No occurrence ${String(id)} exists in this document.`,
        id,
      ),
    );
  }
  const mate = document.mates.find(
    (candidate) =>
      candidate.first.occurrenceId === id ||
      candidate.second.occurrenceId === id,
  );
  if (mate !== undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.occurrenceInUse,
        `The occurrence ${String(id)} is addressed by mate ${mate.id}; remove the mate first.`,
        id,
      ),
    );
  }
  const joint = document.joints.find(
    (candidate) =>
      candidate.baseOccurrenceId === id || candidate.occurrenceId === id,
  );
  if (joint !== undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.occurrenceInUse,
        `The occurrence ${String(id)} is addressed by joint ${joint.id}; remove the joint first.`,
        id,
      ),
    );
  }
  return ok(
    Object.freeze({
      ...document,
      occurrences: Object.freeze(
        document.occurrences.filter((occurrence) => occurrence.id !== id),
      ),
    }),
  );
}

/** Authored fields {@link updateOccurrence} may change; absent = unchanged. */
export interface OccurrenceUpdate {
  readonly name?: string;
  readonly source?: OccurrenceSource;
  readonly placement?: OccurrencePlacement;
  /** `"default"` clears the flag back to the wire-absent default. */
  readonly bomFlag?: OccurrenceBomFlag;
}

/**
 * Updates one occurrence's authored fields (Phase 50) — name, source,
 * placement, BOM flag — with every changed field re-validated exactly as
 * {@link addOccurrence} validates it; an unknown id is the structured
 * not-found refusal.
 */
export function updateOccurrence(
  document: CadDocument,
  id: OccurrenceId,
  update: OccurrenceUpdate,
): ParseResult<CadDocument, DocumentError> {
  const existing = document.occurrences.find(
    (occurrence) => occurrence.id === id,
  );
  if (existing === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No occurrence ${String(id)} exists in this document.`,
        id,
      ),
    );
  }
  let name = existing.name;
  if (update.name !== undefined) {
    if (
      typeof update.name !== "string" ||
      update.name.length === 0 ||
      update.name.length > 64
    ) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.occurrenceNameInvalid,
          "An occurrence name must be a string of 1-64 characters.",
          update.name,
        ),
      );
    }
    name = update.name;
  }
  let source = existing.source;
  if (update.source !== undefined) {
    const sourceError = validateOccurrenceSource(document, update.source);
    if (sourceError !== undefined) return fail(sourceError);
    source = update.source;
  }
  let placement = existing.placement;
  if (update.placement !== undefined) {
    const next = normalizeOccurrencePlacement(update.placement);
    const placementError = validateOccurrencePlacement(document, next);
    if (placementError !== undefined) return fail(placementError);
    placement = next;
  }
  let bomFlag = existing.bomFlag;
  if (update.bomFlag !== undefined) {
    if (!OCCURRENCE_BOM_FLAGS.includes(update.bomFlag)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.occurrenceBomFlagInvalid,
          `An occurrence BOM flag must be one of: ${OCCURRENCE_BOM_FLAGS.join(", ")}.`,
          update.bomFlag,
        ),
      );
    }
    bomFlag = update.bomFlag === "default" ? undefined : update.bomFlag;
  }
  return ok(
    Object.freeze({
      ...document,
      occurrences: Object.freeze(
        document.occurrences.map((occurrence) =>
          occurrence.id === id
            ? Object.freeze({
                ...occurrence,
                name,
                source,
                placement,
                ...(bomFlag === undefined ? {} : { bomFlag }),
              })
            : occurrence,
        ),
      ),
    }),
  );
}

/** Reads one occurrence by id, or `undefined`. */
export function getOccurrence(
  document: CadDocument,
  id: OccurrenceId,
): DocumentOccurrence | undefined {
  return document.occurrences.find((occurrence) => occurrence.id === id);
}

function validateCurveName(name: unknown): ParseResult<string, DocumentError> {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name.length > BODY_NAME_MAX_LENGTH
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.curveNameInvalid,
        `A curve name must be a string of 1-${BODY_NAME_MAX_LENGTH} characters.`,
        name,
      ),
    );
  }
  return ok(name);
}

/**
 * A curve payload must parse through the curve module's own
 * {@link parseSerializedCurve} and pass the shared semantic battery
 * ({@link curveRecordProblems}) — a document never stores a curve whose
 * geometry cannot be re-derived.
 */
function validateCurvePayload(
  curve: unknown,
): ParseResult<SerializedCurve, DocumentError> {
  const parsed = parseSerializedCurve(curve);
  if (!parsed.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.curvePayloadInvalid,
        `A curve record's payload was rejected: ${parsed.error.message}`,
        curve,
      ),
    );
  }
  const problems = curveRecordProblems(parsed.value);
  if (problems.length > 0) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.curvePayloadInvalid,
        `A curve record's payload was rejected: ${problems[0]?.message ?? "the curve is semantically invalid."}`,
        curve,
      ),
    );
  }
  return ok(parsed.value);
}

/**
 * Adds a named 3D curve document entity. The payload is validated through
 * the curve module's own parser and semantic battery, then stored deeply
 * frozen (the sketch/datum discipline).
 */
export function addDocumentCurve(
  document: CadDocument,
  input: DocumentCurveInput,
): ParseResult<DocumentCurveAddResult, DocumentError> {
  const name = validateCurveName(input.name);
  if (!name.ok) return name;
  const payload = validateCurvePayload(input.curve);
  if (!payload.ok) return payload;
  let id: CurveId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextCurveId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseCurveId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A curve id must be a valid curve id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    const unclaimable = unclaimablePayloadError("curve", parsed.value);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, parsed.value)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `An entity with id "${parsed.value}" already exists in document "${document.id}".`,
          input,
        ),
      );
    }
    id = parsed.value;
    idGeneratorState = claimExplicitId(idGeneratorState, "curve", parsed.value);
  }
  const record = Object.freeze({
    id,
    name: name.value,
    curve: deepFreezePlainData(payload.value) as SerializedCurve,
  });
  return ok({
    document: Object.freeze({
      ...document,
      curves: Object.freeze([...document.curves, record]),
      idGeneratorState,
    }),
    curve: record,
  });
}

/**
 * Removes the curve record with the given id. Refused with `in-use` while
 * any feature declares it as an input; removal never cascades.
 */
export function removeDocumentCurve(
  document: CadDocument,
  id: CurveId,
): ParseResult<CadDocument, DocumentError> {
  if (getDocumentCurve(document, id) === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No curve with id "${id}" exists in document "${document.id}".`,
        id,
      ),
    );
  }
  const blocking = document.features.find((feature) =>
    feature.inputs.some((ref) => ref.kind === "curve" && ref.id === id),
  );
  if (blocking !== undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.inUse,
        `Curve "${id}" is referenced by feature "${blocking.id}".`,
        id,
      ),
    );
  }
  return ok(
    Object.freeze({
      ...document,
      curves: Object.freeze(document.curves.filter((curve) => curve.id !== id)),
    }),
  );
}

/**
 * Returns the curve record with the given id, or undefined.
 */
export function getDocumentCurve(
  document: CadDocument,
  id: CurveId,
): DocumentCurve | undefined {
  return document.curves.find((curve) => curve.id === id);
}

// ---------------------------------------------------------------------------
// Assembly mates and joints (Phase 51)
// ---------------------------------------------------------------------------

/** Input of {@link addMate}: the record's authored fields. */
export interface DocumentMateInput {
  /** An explicit id (`mat_…`), or absent to generate the next one. */
  readonly id?: MateId;
  readonly name: string;
  readonly kind: MateKind;
  readonly first: MateEndpoint;
  readonly second: MateEndpoint;
  /** The kind's parameter (mm for `distance`, degrees for `angle`). */
  readonly value?: number;
}

/** Result of {@link addMate}: the next document plus the record. */
export interface DocumentMateAddResult {
  readonly document: CadDocument;
  readonly mate: DocumentMate;
}

/**
 * Adds one assembly mate (Phase 51): two endpoints — each an occurrence
 * of this document plus a persistent reference id resolving against that
 * occurrence's source topology — constrained by one mate kind. Every
 * address must resolve at add time (the feature inputs' discipline): an
 * unknown occurrence or reference is a structured refusal, never a
 * dangling record.
 */
export function addMate(
  document: CadDocument,
  input: DocumentMateInput,
): ParseResult<DocumentMateAddResult, DocumentError> {
  const name =
    typeof input.name === "string" &&
    input.name.length >= 1 &&
    input.name.length <= 64
      ? input.name
      : null;
  if (name === null) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.mateInvalid,
        "A mate name must be a string of 1-64 characters.",
        input.name,
      ),
    );
  }
  if (!MATE_KINDS.includes(input.kind)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.mateInvalid,
        `A mate kind must be one of: ${MATE_KINDS.join(", ")}.`,
        input.kind,
      ),
    );
  }
  const endpoints = [input.first, input.second];
  for (const endpoint of endpoints) {
    if (
      !document.occurrences.some(
        (occurrence) => occurrence.id === endpoint.occurrenceId,
      )
    ) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.mateInvalid,
          `A mate endpoint addresses occurrence ${String(endpoint.occurrenceId)}, which does not exist in this document.`,
          endpoint,
        ),
      );
    }
    if (
      !document.references.some(
        (reference) => reference.id === endpoint.referenceId,
      )
    ) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.mateInvalid,
          `A mate endpoint's reference ${String(endpoint.referenceId)} does not exist in this document; mint the persistent reference first.`,
          endpoint,
        ),
      );
    }
  }
  if (input.first.occurrenceId === input.second.occurrenceId) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.mateInvalid,
        "A mate's two endpoints must address different occurrences: an occurrence cannot be constrained to itself.",
        input,
      ),
    );
  }
  const unit = MATE_VALUE_UNITS[input.kind];
  if (unit === undefined) {
    if (input.value !== undefined) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.mateInvalid,
          `A ${input.kind} mate takes no value; only distance (mm) and angle (deg) mates carry one.`,
          input.value,
        ),
      );
    }
  } else if (
    typeof input.value !== "number" ||
    !Number.isFinite(input.value) ||
    input.value < 0
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.mateInvalid,
        `A ${input.kind} mate's value must be a finite non-negative ${unit} number.`,
        input.value,
      ),
    );
  }
  let id: MateId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextMateId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseMateId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A mate id must be a valid mate id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    const unclaimable = unclaimablePayloadError("mate", parsed.value);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, parsed.value)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `The mate id ${String(parsed.value)} is already registered in this document.`,
          parsed.value,
        ),
      );
    }
    id = parsed.value;
  }
  const mate: DocumentMate = Object.freeze({
    id,
    name,
    kind: input.kind,
    first: input.first,
    second: input.second,
    ...(input.value === undefined ? {} : { value: input.value }),
  });
  return ok({
    document: Object.freeze({
      ...document,
      mates: Object.freeze([...document.mates, mate]),
      idGeneratorState,
    }),
    mate,
  });
}

/** Removes one mate by id (structured not-found refusal otherwise). */
export function removeMate(
  document: CadDocument,
  id: MateId,
): ParseResult<CadDocument, DocumentError> {
  if (!document.mates.some((mate) => mate.id === id)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No mate ${String(id)} exists in this document.`,
        id,
      ),
    );
  }
  return ok(
    Object.freeze({
      ...document,
      mates: Object.freeze(document.mates.filter((mate) => mate.id !== id)),
    }),
  );
}

/** Authored fields {@link updateMate} may change; absent = unchanged. */
export interface MateUpdate {
  readonly name?: string;
  readonly kind?: MateKind;
  readonly first?: MateEndpoint;
  readonly second?: MateEndpoint;
  /**
   * The kind's parameter (mm for `distance`, degrees for `angle`);
   * `null` clears a stored value — legal only when the merged kind takes
   * none, re-validated like {@link addMate}'s.
   */
  readonly value?: number | null;
}

/**
 * Updates one mate's authored fields (name, kind, endpoints, value) —
 * the body.update partial-update discipline: only the carried fields
 * move, and the MERGED record must still satisfy every {@link addMate}
 * rule (endpoints exist, address different occurrences, and the value is
 * present exactly for the value-bearing kinds). An unknown id is the
 * structured not-found refusal.
 */
export function updateMate(
  document: CadDocument,
  id: MateId,
  update: MateUpdate,
): ParseResult<CadDocument, DocumentError> {
  const existing = document.mates.find((mate) => mate.id === id);
  if (existing === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No mate ${String(id)} exists in this document.`,
        id,
      ),
    );
  }
  const merged = {
    name: update.name ?? existing.name,
    kind: update.kind ?? existing.kind,
    first: update.first ?? existing.first,
    second: update.second ?? existing.second,
    value: update.value === null ? undefined : (update.value ?? existing.value),
  };
  if (merged.name.length === 0 || merged.name.length > 64) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.mateInvalid,
        "A mate name must be a string of 1-64 characters.",
        merged.name,
      ),
    );
  }
  for (const endpoint of [merged.first, merged.second]) {
    if (
      !document.occurrences.some(
        (occurrence) => occurrence.id === endpoint.occurrenceId,
      )
    ) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.mateInvalid,
          `A mate endpoint addresses occurrence ${String(endpoint.occurrenceId)}, which does not exist in this document.`,
          endpoint,
        ),
      );
    }
    if (
      !document.references.some(
        (reference) => reference.id === endpoint.referenceId,
      )
    ) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.mateInvalid,
          `A mate endpoint's reference ${String(endpoint.referenceId)} does not exist in this document; mint the persistent reference first.`,
          endpoint,
        ),
      );
    }
  }
  if (merged.first.occurrenceId === merged.second.occurrenceId) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.mateInvalid,
        "A mate's two endpoints must address different occurrences: an occurrence cannot be constrained to itself.",
        merged,
      ),
    );
  }
  const unit = MATE_VALUE_UNITS[merged.kind];
  if (unit === undefined) {
    if (merged.value !== undefined) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.mateInvalid,
          `A ${merged.kind} mate takes no value; only distance (mm) and angle (deg) mates carry one.`,
          merged.value,
        ),
      );
    }
  } else if (
    typeof merged.value !== "number" ||
    !Number.isFinite(merged.value) ||
    merged.value < 0
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.mateInvalid,
        `A ${merged.kind} mate's value must be a finite non-negative ${unit} number.`,
        merged.value,
      ),
    );
  }
  return ok(
    Object.freeze({
      ...document,
      mates: Object.freeze(
        document.mates.map((mate) =>
          mate.id === id
            ? Object.freeze(
                // Rebuilt field-by-field (no `...mate` spread): a cleared
                // value must actually drop the key — absent means no
                // parameter, exactly as addMate writes it.
                merged.value === undefined
                  ? {
                      id: mate.id,
                      name: merged.name,
                      kind: merged.kind,
                      first: merged.first,
                      second: merged.second,
                    }
                  : {
                      id: mate.id,
                      name: merged.name,
                      kind: merged.kind,
                      first: merged.first,
                      second: merged.second,
                      value: merged.value,
                    },
              )
            : mate,
        ),
      ),
    }),
  );
}

/** Input of {@link addJoint}: the record's authored fields. */
export interface DocumentJointInput {
  /** An explicit id (`jnt_…`), or absent to generate the next one. */
  readonly id?: JointId;
  readonly name: string;
  readonly kind: JointKind;
  readonly baseOccurrenceId: OccurrenceId;
  readonly occurrenceId: OccurrenceId;
  /** Required for every kind except `rigid` (see the joint frame rules). */
  readonly frame?: JointFrame;
  /** Viscous damping coefficient (N·m·s/rad rotational / N·s/m translational); optional, ≥ 0. */
  readonly viscousDampingNPerMSPerRad?: number;
  /** Coulomb friction-loss magnitude (N·m rotational / N translational); optional, ≥ 0. */
  readonly frictionLossNPerM?: number;
}

/** Result of {@link addJoint}: the next document plus the record. */
export interface DocumentJointAddResult {
  readonly document: CadDocument;
  readonly joint: DocumentJoint;
}

/**
 * Adds one assembly joint (Phase 51): the motion vocabulary between a
 * base occurrence and a mobilized one, about the joint frame in the
 * base's local coordinates. The frame rules match the parse boundary:
 * axis-bearing kinds require a finite origin and a non-zero finite axis,
 * `ball` requires the origin and rejects an axis, `rigid` rejects a
 * frame.
 */
export function addJoint(
  document: CadDocument,
  input: DocumentJointInput,
): ParseResult<DocumentJointAddResult, DocumentError> {
  const name =
    typeof input.name === "string" &&
    input.name.length >= 1 &&
    input.name.length <= 64
      ? input.name
      : null;
  if (name === null) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.jointInvalid,
        "A joint name must be a string of 1-64 characters.",
        input.name,
      ),
    );
  }
  if (!JOINT_KINDS.includes(input.kind)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.jointInvalid,
        `A joint kind must be one of: ${JOINT_KINDS.join(", ")}.`,
        input.kind,
      ),
    );
  }
  for (const id of [input.baseOccurrenceId, input.occurrenceId]) {
    if (!document.occurrences.some((occurrence) => occurrence.id === id)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.jointInvalid,
          `A joint addresses occurrence ${String(id)}, which does not exist in this document.`,
          id,
        ),
      );
    }
  }
  if (input.baseOccurrenceId === input.occurrenceId) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.jointInvalid,
        "A joint's two occurrences must differ: a joint of an occurrence with itself constrains nothing and mobilizes nothing.",
        input,
      ),
    );
  }
  let frame: JointFrame | undefined;
  if (input.kind === "rigid") {
    if (input.frame !== undefined) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.jointInvalid,
          "A rigid joint carries no frame: it removes every relative degree of freedom, so it has no axis or origin to state.",
          input.frame,
        ),
      );
    }
  } else {
    const candidate = input.frame;
    if (
      candidate === undefined ||
      !candidate.origin.every((component) => Number.isFinite(component))
    ) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.jointInvalid,
          `A ${input.kind} joint's frame must carry a finite origin triple.`,
          input.frame,
        ),
      );
    }
    if (input.kind === "ball") {
      if (candidate.axis !== undefined) {
        return fail(
          docError(
            DOCUMENT_ERROR_CODES.jointInvalid,
            "A ball joint's frame carries only its centre: rotation is free about every axis through it.",
            candidate.axis,
          ),
        );
      }
      frame = { origin: [...candidate.origin] };
    } else {
      const axis = candidate.axis;
      if (
        axis === undefined ||
        !axis.every((component) => Number.isFinite(component)) ||
        (axis[0] === 0 && axis[1] === 0 && axis[2] === 0)
      ) {
        return fail(
          docError(
            DOCUMENT_ERROR_CODES.jointInvalid,
            `A ${input.kind} joint's frame must carry a non-zero finite axis triple.`,
            candidate.axis,
          ),
        );
      }
      frame = { origin: [...candidate.origin], axis: [...axis] };
    }
  }
  for (const [field, value] of [
    ["viscous damping", input.viscousDampingNPerMSPerRad],
    ["friction loss", input.frictionLossNPerM],
  ] as const) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.jointInvalid,
          `A joint's ${field} field must be a finite non-negative number when present.`,
          value,
        ),
      );
    }
  }
  let id: JointId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextJointId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseJointId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A joint id must be a valid joint id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    const unclaimable = unclaimablePayloadError("joint", parsed.value);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, parsed.value)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `The joint id ${String(parsed.value)} is already registered in this document.`,
          parsed.value,
        ),
      );
    }
    id = parsed.value;
  }
  const joint: DocumentJoint = Object.freeze({
    id,
    name,
    kind: input.kind,
    baseOccurrenceId: input.baseOccurrenceId,
    occurrenceId: input.occurrenceId,
    ...(frame === undefined ? {} : { frame }),
    ...(input.viscousDampingNPerMSPerRad === undefined
      ? {}
      : { viscousDampingNPerMSPerRad: input.viscousDampingNPerMSPerRad }),
    ...(input.frictionLossNPerM === undefined
      ? {}
      : { frictionLossNPerM: input.frictionLossNPerM }),
  });
  return ok({
    document: Object.freeze({
      ...document,
      joints: Object.freeze([...document.joints, joint]),
      idGeneratorState,
    }),
    joint,
  });
}

/** Removes one joint by id (structured not-found refusal otherwise). */
export function removeJoint(
  document: CadDocument,
  id: JointId,
): ParseResult<CadDocument, DocumentError> {
  if (!document.joints.some((joint) => joint.id === id)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No joint ${String(id)} exists in this document.`,
        id,
      ),
    );
  }
  return ok(
    Object.freeze({
      ...document,
      joints: Object.freeze(document.joints.filter((joint) => joint.id !== id)),
    }),
  );
}

/** Authored fields {@link updateJoint} may change; absent = unchanged. */
export interface JointUpdate {
  readonly name?: string;
  readonly kind?: JointKind;
  readonly baseOccurrenceId?: OccurrenceId;
  readonly occurrenceId?: OccurrenceId;
  /** The joint frame; `null` clears it (legal only merged into `rigid`). */
  readonly frame?: JointFrame | null;
  /** `null` clears the stored damping field. */
  readonly viscousDampingNPerMSPerRad?: number | null;
  /** `null` clears the stored friction-loss field. */
  readonly frictionLossNPerM?: number | null;
}

/**
 * Updates one joint's authored fields (name, kind, occurrences, frame,
 * friction fields) — the body.update partial-update discipline: only the
 * carried fields move, and the MERGED record must still satisfy every
 * {@link addJoint} rule (the occurrences exist and differ, and the frame
 * rules follow the merged kind: axis-bearing kinds require the origin and
 * a non-zero axis, `ball` rejects an axis, `rigid` rejects a frame). An
 * unknown id is the structured not-found refusal.
 */
export function updateJoint(
  document: CadDocument,
  id: JointId,
  update: JointUpdate,
): ParseResult<CadDocument, DocumentError> {
  const existing = document.joints.find((joint) => joint.id === id);
  if (existing === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No joint ${String(id)} exists in this document.`,
        id,
      ),
    );
  }
  const merged = {
    name: update.name ?? existing.name,
    kind: update.kind ?? existing.kind,
    baseOccurrenceId: update.baseOccurrenceId ?? existing.baseOccurrenceId,
    occurrenceId: update.occurrenceId ?? existing.occurrenceId,
    frame: update.frame === null ? undefined : (update.frame ?? existing.frame),
    viscousDampingNPerMSPerRad:
      update.viscousDampingNPerMSPerRad === null
        ? undefined
        : (update.viscousDampingNPerMSPerRad ??
          existing.viscousDampingNPerMSPerRad),
    frictionLossNPerM:
      update.frictionLossNPerM === null
        ? undefined
        : (update.frictionLossNPerM ?? existing.frictionLossNPerM),
  };
  if (merged.name.length === 0 || merged.name.length > 64) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.jointInvalid,
        "A joint name must be a string of 1-64 characters.",
        merged.name,
      ),
    );
  }
  for (const occurrenceId of [merged.baseOccurrenceId, merged.occurrenceId]) {
    if (!document.occurrences.some((entry) => entry.id === occurrenceId)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.jointInvalid,
          `A joint addresses occurrence ${String(occurrenceId)}, which does not exist in this document.`,
          occurrenceId,
        ),
      );
    }
  }
  if (merged.baseOccurrenceId === merged.occurrenceId) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.jointInvalid,
        "A joint's two occurrences must differ: a joint of an occurrence with itself constrains nothing and mobilizes nothing.",
        merged,
      ),
    );
  }
  let frame: JointFrame | undefined;
  if (merged.kind === "rigid") {
    if (merged.frame !== undefined) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.jointInvalid,
          "A rigid joint carries no frame: it removes every relative degree of freedom, so it has no axis or origin to state.",
          merged.frame,
        ),
      );
    }
  } else {
    const candidate = merged.frame;
    if (
      candidate === undefined ||
      !candidate.origin.every((component) => Number.isFinite(component))
    ) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.jointInvalid,
          `A ${merged.kind} joint's frame must carry a finite origin triple.`,
          candidate,
        ),
      );
    }
    if (merged.kind === "ball") {
      if (candidate.axis !== undefined) {
        return fail(
          docError(
            DOCUMENT_ERROR_CODES.jointInvalid,
            "A ball joint's frame carries only its centre: rotation is free about every axis through it.",
            candidate.axis,
          ),
        );
      }
      frame = { origin: [...candidate.origin] };
    } else {
      const axis = candidate.axis;
      if (
        axis === undefined ||
        !axis.every((component) => Number.isFinite(component)) ||
        (axis[0] === 0 && axis[1] === 0 && axis[2] === 0)
      ) {
        return fail(
          docError(
            DOCUMENT_ERROR_CODES.jointInvalid,
            `A ${merged.kind} joint's frame must carry a non-zero finite axis triple.`,
            candidate.axis,
          ),
        );
      }
      frame = { origin: [...candidate.origin], axis: [...axis] };
    }
  }
  for (const [field, value] of [
    ["viscous damping", merged.viscousDampingNPerMSPerRad],
    ["friction loss", merged.frictionLossNPerM],
  ] as const) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.jointInvalid,
          `A joint's ${field} field must be a finite non-negative number when present.`,
          value,
        ),
      );
    }
  }
  return ok(
    Object.freeze({
      ...document,
      joints: Object.freeze(
        document.joints.map((joint) =>
          joint.id === id
            ? Object.freeze({
                // Rebuilt field-by-field: cleared optional fields must
                // actually drop their keys (absent means unset).
                id: joint.id,
                name: merged.name,
                kind: merged.kind,
                baseOccurrenceId: merged.baseOccurrenceId,
                occurrenceId: merged.occurrenceId,
                ...(frame === undefined ? {} : { frame }),
                ...(merged.viscousDampingNPerMSPerRad === undefined
                  ? {}
                  : {
                      viscousDampingNPerMSPerRad:
                        merged.viscousDampingNPerMSPerRad,
                    }),
                ...(merged.frictionLossNPerM === undefined
                  ? {}
                  : { frictionLossNPerM: merged.frictionLossNPerM }),
              })
            : joint,
        ),
      ),
    }),
  );
}

/** Result of {@link addDocumentConfiguration}: the next document plus the record. */
export interface DocumentConfigurationAddResult {
  readonly document: CadDocument;
  readonly configuration: DocumentConfiguration;
}

/**
 * Cross-checks a configuration row against the document it rides on: every
 * override must name a live parameter of a matching dimensional type, every
 * suppressed id a live feature, every hidden id a live body. The add path
 * and the parse boundary share this so a hand-written document can never
 * carry a row the effective view would refuse.
 */
function configurationRecordProblems(
  document: CadDocument,
  configuration: DocumentConfiguration,
): DocumentError | undefined {
  for (const override of configuration.parameterOverrides) {
    const parameter = getDocumentParameter(document, override.parameterId);
    if (parameter === undefined) {
      return docError(
        DOCUMENT_ERROR_CODES.configurationUnknownParameter,
        `Configuration "${configuration.name}" overrides parameter "${override.parameterId}", which does not exist in document "${document.id}".`,
        override,
      );
    }
    if (parameter.value.dimension !== override.value.dimension) {
      return docError(
        DOCUMENT_ERROR_CODES.configurationInvalid,
        `Configuration "${configuration.name}" overrides parameter "${override.parameterId}" with a ${override.value.dimension} value, but the parameter is a ${parameter.value.dimension}.`,
        override,
      );
    }
  }
  for (const featureId of configuration.suppressedFeatures) {
    if (getFeature(document, featureId) === undefined) {
      return docError(
        DOCUMENT_ERROR_CODES.configurationUnknownFeature,
        `Configuration "${configuration.name}" suppresses feature "${featureId}", which does not exist in document "${document.id}".`,
        featureId,
      );
    }
  }
  for (const bodyId of configuration.hiddenBodies) {
    if (getBody(document, bodyId) === undefined) {
      return docError(
        DOCUMENT_ERROR_CODES.configurationUnknownBody,
        `Configuration "${configuration.name}" hides body "${bodyId}", which does not exist in document "${document.id}".`,
        bodyId,
      );
    }
  }
  return undefined;
}

/**
 * Adds one configuration row (Phase 57): a named parameter-set over the SAME
 * document — overrides, suppressed features, hidden bodies. Every
 * referenced id must name a live record of this document and every
 * overridden value must carry its parameter's dimensional type; ids and
 * names are unique within the document (a generated `cfg_…` id when
 * omitted). The row never mutates the base document state it lenses.
 */
/** A parseable synthetic id validating an id-absent configuration add. */
const PLACEHOLDER_CONFIGURATION_ID = "cfg_000000";

export function addDocumentConfiguration(
  document: CadDocument,
  input: DocumentConfigurationInput,
): ParseResult<DocumentConfigurationAddResult, DocumentError> {
  // The row is validated through the module's build boundary with a
  // synthetic parseable id when one was not supplied (generation below
  // replaces it), so the id-absent add path validates the same fields the
  // explicit-id path does.
  const built = buildDocumentConfiguration(
    input.id === undefined ? PLACEHOLDER_CONFIGURATION_ID : input.id,
    input.name,
    input.parameterOverrides,
    input.suppressedFeatures,
    input.hiddenBodies,
  );
  if (!built.ok) {
    return fail(
      docError(
        input.id !== undefined &&
          built.error.code === CONFIGURATION_ERROR_CODES.idInvalid
          ? DOCUMENT_ERROR_CODES.idInvalid
          : DOCUMENT_ERROR_CODES.configurationInvalid,
        built.error.message,
        input,
      ),
    );
  }
  if (
    document.configurations.some(
      (configuration) => configuration.name === built.value.name,
    )
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.configurationInvalid,
        `A configuration named "${built.value.name}" already exists in document "${document.id}".`,
        input,
      ),
    );
  }
  let id: ConfigurationId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextConfigurationId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    id = built.value.id;
    const unclaimable = unclaimablePayloadError("configuration", id);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, id)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `An entity with id "${id}" already exists in document "${document.id}".`,
          input,
        ),
      );
    }
    idGeneratorState = claimExplicitId(idGeneratorState, "configuration", id);
  }
  const problems = configurationRecordProblems(document, built.value);
  if (problems !== undefined) return fail(problems);
  // The generated id replaces the synthetic placeholder the build
  // validated with; an explicit id already IS the built one.
  const configuration =
    id === built.value.id ? built.value : Object.freeze({ ...built.value, id });
  return ok({
    document: Object.freeze({
      ...document,
      configurations: Object.freeze([
        ...document.configurations,
        configuration,
      ]),
      idGeneratorState,
    }),
    configuration,
  });
}

/** Removes one configuration row by id (structured not-found refusal). */
export function removeDocumentConfiguration(
  document: CadDocument,
  id: ConfigurationId,
): ParseResult<CadDocument, DocumentError> {
  if (getDocumentConfiguration(document.configurations, id) === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No configuration ${String(id)} exists in document "${document.id}".`,
        id,
      ),
    );
  }
  return ok(
    Object.freeze({
      ...document,
      configurations: Object.freeze(
        document.configurations.filter(
          (configuration) => configuration.id !== id,
        ),
      ),
    }),
  );
}

/** The mutable fields of a configuration row — everything but its identity. */
export interface DocumentConfigurationUpdate {
  readonly name: string;
  readonly parameterOverrides?: DocumentConfigurationInput["parameterOverrides"];
  readonly suppressedFeatures?: readonly FeatureId[];
  readonly hiddenBodies?: readonly BodyId[];
}

/**
 * Replaces a configuration row's mutable fields — name, overrides,
 * suppressed features, hidden bodies — keeping its id and list position,
 * validated exactly like {@link addDocumentConfiguration}.
 */
export function updateDocumentConfiguration(
  document: CadDocument,
  id: ConfigurationId,
  update: DocumentConfigurationUpdate,
): ParseResult<CadDocument, DocumentError> {
  const existing = getDocumentConfiguration(document.configurations, id);
  if (existing === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No configuration ${String(id)} exists in document "${document.id}".`,
        id,
      ),
    );
  }
  const built = buildDocumentConfiguration(
    existing.id,
    update.name,
    update.parameterOverrides,
    update.suppressedFeatures,
    update.hiddenBodies,
  );
  if (!built.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.configurationInvalid,
        built.error.message,
        update,
      ),
    );
  }
  if (
    document.configurations.some(
      (configuration) =>
        configuration.id !== id && configuration.name === built.value.name,
    )
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.configurationInvalid,
        `A configuration named "${built.value.name}" already exists in document "${document.id}".`,
        update,
      ),
    );
  }
  const problems = configurationRecordProblems(document, built.value);
  if (problems !== undefined) return fail(problems);
  return ok(
    Object.freeze({
      ...document,
      configurations: Object.freeze(
        document.configurations.map((configuration) =>
          configuration.id === id ? built.value : configuration,
        ),
      ),
    }),
  );
}

// ---------------------------------------------------------------------------
// Simulation scenarios (Phase 61 — the configurations discipline, law S1)
// ---------------------------------------------------------------------------

/** Result of {@link addDocumentSimulation}: the next document plus the record. */
export interface DocumentSimulationAddResult {
  readonly document: CadDocument;
  readonly scenario: SimScenario;
}

/**
 * Cross-checks a scenario row against the document it rides on: every body
 * a body-derived domain names, every body a material assignment names, and
 * a selected motor must be live records of this document. Material ids are
 * consumer-layer records (the `DocumentMaterialRecord` resolver seam) and
 * are shape-validated at the module boundary, not existence-checked here.
 * The add path and the parse boundary share this so a hand-written file
 * can never carry a row the compile boundary would refuse.
 */
function simulationRecordProblems(
  document: CadDocument,
  scenario: SimScenarioBody,
): DocumentError | undefined {
  if (scenario.domain.kind === "body") {
    for (const bodyId of scenario.domain.bodyIds) {
      if (getBody(document, bodyId) === undefined) {
        return docError(
          DOCUMENT_ERROR_CODES.simulationUnknownBody,
          `Scenario "${scenario.name}" derives its domain from body "${bodyId}", which does not exist in document "${document.id}".`,
          bodyId,
        );
      }
    }
  }
  for (const assignment of scenario.materials) {
    if (getBody(document, assignment.bodyId) === undefined) {
      return docError(
        DOCUMENT_ERROR_CODES.simulationUnknownBody,
        `Scenario "${scenario.name}" assigns material to body "${assignment.bodyId}", which does not exist in document "${document.id}".`,
        assignment,
      );
    }
  }
  if (
    scenario.motorId !== undefined &&
    getDocumentMotor(document.motors, scenario.motorId) === undefined
  ) {
    return docError(
      DOCUMENT_ERROR_CODES.simulationUnknownMotor,
      `Scenario "${scenario.name}" selects motor "${scenario.motorId}", which does not exist in document "${document.id}".`,
      scenario.motorId,
    );
  }
  const dynamics = scenario.dynamics;
  if (dynamics !== undefined) {
    if (
      dynamics.motorJointId !== undefined &&
      !document.joints.some((joint) => joint.id === dynamics.motorJointId)
    ) {
      return docError(
        DOCUMENT_ERROR_CODES.simulationInvalid,
        `Scenario "${scenario.name}" rides its motor on joint "${String(dynamics.motorJointId)}", which does not exist in document "${document.id}".`,
        dynamics.motorJointId,
      );
    }
    const occurrenceIds = new Set(
      document.occurrences.map((occurrence) => occurrence.id),
    );
    for (const load of dynamics.loads ?? []) {
      const target =
        load.kind === "flow-force"
          ? { kind: "occurrence", id: load.occurrenceId as string }
          : { kind: "joint", id: load.jointId as string };
      const exists =
        load.kind === "flow-force"
          ? occurrenceIds.has(load.occurrenceId)
          : document.joints.some((joint) => joint.id === load.jointId);
      if (!exists) {
        return docError(
          DOCUMENT_ERROR_CODES.simulationInvalid,
          `Scenario "${scenario.name}" couples a ${target.kind === "occurrence" ? "flow-force load to occurrence" : "torque estimate to joint"} "${target.id}", which does not exist in document "${document.id}".`,
          target.id,
        );
      }
    }
  }
  return undefined;
}

/**
 * Adds one simulation scenario row (Phase 61): a named row of simulation
 * intent over the SAME document — kind, domain, boundary conditions,
 * fluid and material selections, gravity, motor selection, backend
 * preference. Every referenced body and motor must name a live record of
 * this document; ids and names are unique within the document (a
 * generated `sim_…` id when omitted). The row never mutates the document
 * state it lenses.
 */
export function addDocumentSimulation(
  document: CadDocument,
  input: SimScenarioInput,
): ParseResult<DocumentSimulationAddResult, DocumentError> {
  // The row is validated through the module's build boundary (identity
  // aside), so the id-absent add path validates the same fields the
  // explicit-id path does; the id itself is validated below.
  const built = buildSimScenarioBody(
    input.name,
    input.kind,
    input.domain,
    input.conditions,
    input.fluid,
    input.materials,
    input.gravityMPerS2,
    input.motorId,
    input.backend,
    input.stepBudget,
    input.gridConvergence,
    input.thermal,
    input.flow3d,
    input.dynamics,
    input.combustion,
    input.structural,
  );
  if (!built.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.simulationInvalid,
        built.error.message,
        input,
      ),
    );
  }
  if (
    document.simulations.some((scenario) => scenario.name === built.value.name)
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.simulationInvalid,
        `A simulation scenario named "${built.value.name}" already exists in document "${document.id}".`,
        input,
      ),
    );
  }
  let id: SimulationId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextSimulationId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseSimulationId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A simulation id must be a valid simulation id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    id = parsed.value;
    const unclaimable = unclaimablePayloadError("simulation", id);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, id)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `An entity with id "${id}" already exists in document "${document.id}".`,
          input,
        ),
      );
    }
    idGeneratorState = claimExplicitId(idGeneratorState, "simulation", id);
  }
  const problems = simulationRecordProblems(document, built.value);
  if (problems !== undefined) return fail(problems);
  const scenario = Object.freeze({ ...built.value, id }) as SimScenario;
  return ok({
    document: Object.freeze({
      ...document,
      simulations: Object.freeze([...document.simulations, scenario]),
      idGeneratorState,
    }),
    scenario,
  });
}

/** Removes one simulation scenario row by id (structured not-found refusal). */
export function removeDocumentSimulation(
  document: CadDocument,
  id: SimulationId,
): ParseResult<CadDocument, DocumentError> {
  if (getSimScenario(document.simulations, id) === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No simulation scenario ${String(id)} exists in document "${document.id}".`,
        id,
      ),
    );
  }
  const studyUse = studyInUseError(document, "simulation", id);
  if (studyUse !== undefined) return fail(studyUse);
  return ok(
    Object.freeze({
      ...document,
      simulations: Object.freeze(
        document.simulations.filter((scenario) => scenario.id !== id),
      ),
    }),
  );
}

/** The mutable fields of a scenario row — everything but its identity. */
export interface DocumentSimulationUpdate {
  readonly name: string;
  readonly kind: SimScenarioInput["kind"];
  readonly domain: SimScenarioInput["domain"];
  readonly conditions?: SimScenarioInput["conditions"];
  readonly fluid: SimScenarioInput["fluid"];
  readonly materials?: SimScenarioInput["materials"];
  readonly gravityMPerS2?: SimScenarioInput["gravityMPerS2"];
  readonly stepBudget?: SimScenarioInput["stepBudget"];
  readonly gridConvergence?: SimScenarioInput["gridConvergence"];
  readonly thermal?: SimScenarioInput["thermal"];
  readonly flow3d?: SimScenarioInput["flow3d"];
  readonly dynamics?: SimScenarioInput["dynamics"];
  readonly combustion?: SimScenarioInput["combustion"];
  readonly structural?: SimScenarioInput["structural"];
  readonly motorId?: SimScenarioInput["motorId"];
  readonly backend?: SimScenarioInput["backend"];
}

/**
 * Replaces a scenario row's mutable fields — name, kind, domain,
 * conditions, selections, gravity, motor, backend — keeping its id and
 * list position, validated exactly like {@link addDocumentSimulation}.
 */
export function updateDocumentSimulation(
  document: CadDocument,
  id: SimulationId,
  update: DocumentSimulationUpdate,
): ParseResult<CadDocument, DocumentError> {
  const existing = getSimScenario(document.simulations, id);
  if (existing === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No simulation scenario ${String(id)} exists in document "${document.id}".`,
        id,
      ),
    );
  }
  const built = buildSimScenarioBody(
    update.name,
    update.kind,
    update.domain,
    update.conditions,
    update.fluid,
    update.materials,
    update.gravityMPerS2,
    update.motorId,
    update.backend,
    update.stepBudget,
    update.gridConvergence,
    update.thermal,
    update.flow3d,
    update.dynamics,
    update.combustion,
    update.structural,
  );
  if (!built.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.simulationInvalid,
        built.error.message,
        update,
      ),
    );
  }
  if (
    document.simulations.some(
      (scenario) => scenario.id !== id && scenario.name === built.value.name,
    )
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.simulationInvalid,
        `A simulation scenario named "${built.value.name}" already exists in document "${document.id}".`,
        update,
      ),
    );
  }
  const problems = simulationRecordProblems(document, built.value);
  if (problems !== undefined) return fail(problems);
  return ok(
    Object.freeze({
      ...document,
      simulations: Object.freeze(
        document.simulations.map((scenario) =>
          scenario.id === id
            ? Object.freeze({ ...built.value, id: scenario.id })
            : scenario,
        ),
      ),
    }),
  );
}

// ---------------------------------------------------------------------------
// Motor records (Phase 61 — the materials precedent, §7.9 ruling)
// ---------------------------------------------------------------------------

/** Result of {@link addDocumentMotor}: the next document plus the record. */
export interface DocumentMotorAddResult {
  readonly document: CadDocument;
  readonly motor: DocumentMotorRecord;
}

/**
 * Adds one motor record (Phase 61): a named motor spec — DC brushed, BLDC,
 * or tabulated — with parameters authored in datasheet units (mN·m, rpm)
 * and converted to SI only at the sim S4 boundary. Ids and names are
 * unique within the document (a generated `mot_…` id when omitted).
 */
export function addDocumentMotor(
  document: CadDocument,
  input: DocumentMotorInput,
): ParseResult<DocumentMotorAddResult, DocumentError> {
  const built = buildDocumentMotorBody(
    input.name,
    input.kind,
    input.stallTorqueMNm,
    input.noLoadSpeedRpm,
    input.nominalVoltageV,
    input.points,
    input.rotorInertiaKgM2,
  );
  if (!built.ok) {
    return fail(
      docError(DOCUMENT_ERROR_CODES.motorInvalid, built.error.message, input),
    );
  }
  if (document.motors.some((motor) => motor.name === built.value.name)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.motorInvalid,
        `A motor named "${built.value.name}" already exists in document "${document.id}".`,
        input,
      ),
    );
  }
  let id: MotorId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextMotorId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseMotorId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A motor id must be a valid motor id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    id = parsed.value;
    const unclaimable = unclaimablePayloadError("motor", id);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, id)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `An entity with id "${id}" already exists in document "${document.id}".`,
          input,
        ),
      );
    }
    idGeneratorState = claimExplicitId(idGeneratorState, "motor", id);
  }
  const motor = Object.freeze({ ...built.value, id }) as DocumentMotorRecord;
  return ok({
    document: Object.freeze({
      ...document,
      motors: Object.freeze([...document.motors, motor]),
      idGeneratorState,
    }),
    motor,
  });
}

/**
 * Removes one motor record by id. Refused with `simulation-in-use` while
 * any scenario selects it; removal never cascades.
 */
export function removeDocumentMotor(
  document: CadDocument,
  id: MotorId,
): ParseResult<CadDocument, DocumentError> {
  if (getDocumentMotor(document.motors, id) === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No motor ${String(id)} exists in document "${document.id}".`,
        id,
      ),
    );
  }
  const inUse = motorInUseError(document, id);
  if (inUse !== undefined) return fail(inUse);
  const studyUse = studyInUseError(document, "motor", id);
  if (studyUse !== undefined) return fail(studyUse);
  return ok(
    Object.freeze({
      ...document,
      motors: Object.freeze(document.motors.filter((motor) => motor.id !== id)),
    }),
  );
}

/** The mutable fields of a motor record — everything but its identity. */
export interface DocumentMotorUpdate {
  readonly name: string;
  readonly kind: DocumentMotorInput["kind"];
  readonly stallTorqueMNm?: number;
  readonly noLoadSpeedRpm?: number;
  readonly nominalVoltageV?: number;
  readonly points?: readonly MotorTorqueSpeedPoint[];
  readonly rotorInertiaKgM2?: number;
}

/**
 * Replaces a motor record's mutable fields — name, kind, parameters —
 * keeping its id and list position, validated exactly like
 * {@link addDocumentMotor}.
 */
export function updateDocumentMotor(
  document: CadDocument,
  id: MotorId,
  update: DocumentMotorUpdate,
): ParseResult<CadDocument, DocumentError> {
  const existing = getDocumentMotor(document.motors, id);
  if (existing === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No motor ${String(id)} exists in document "${document.id}".`,
        id,
      ),
    );
  }
  const built = buildDocumentMotorBody(
    update.name,
    update.kind,
    update.stallTorqueMNm,
    update.noLoadSpeedRpm,
    update.nominalVoltageV,
    update.points,
    update.rotorInertiaKgM2,
  );
  if (!built.ok) {
    return fail(
      docError(DOCUMENT_ERROR_CODES.motorInvalid, built.error.message, update),
    );
  }
  if (
    document.motors.some(
      (motor) => motor.id !== id && motor.name === built.value.name,
    )
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.motorInvalid,
        `A motor named "${built.value.name}" already exists in document "${document.id}".`,
        update,
      ),
    );
  }
  return ok(
    Object.freeze({
      ...document,
      motors: Object.freeze(
        document.motors.map((motor) =>
          motor.id === id
            ? (Object.freeze({ ...built.value, id }) as DocumentMotorRecord)
            : motor,
        ),
      ),
    }),
  );
}

// ---------------------------------------------------------------------------
// Study records (Phase 70b — the configurations precedent once more)
// ---------------------------------------------------------------------------

/** Result of {@link addDocumentStudy}: the next document plus the record. */
export interface DocumentStudyAddResult {
  readonly document: CadDocument;
  readonly study: SimStudy;
}

/**
 * Runs the study module's cross-check against THIS document's records and
 * converts every problem into one structured `document/study-invalid`
 * refusal (the simulation-record precedent: one failure naming them all).
 */
function studyRecordProblems(
  document: CadDocument,
  body: SimStudyBody,
): DocumentError | undefined {
  const problems = crossCheckSimStudy(body, {
    parameters: document.parameters,
    motors: document.motors,
    simulations: document.simulations,
  });
  if (problems.length === 0) return undefined;
  return docError(
    DOCUMENT_ERROR_CODES.studyInvalid,
    problems.map((problem) => problem.message).join(" "),
    Object.freeze(problems),
  );
}

/**
 * Adds one optimization study row (Phase 70b): a named row of optimization
 * intent over the SAME document — the genome (bounded parameter genes plus
 * discrete named-record genes), the objectives (result-summary scalar
 * selections), the constraints (parameter expressions), and the NSGA-II
 * algorithm/budget fields. The scenario, every parameter gene, and every
 * discrete choice must name a live record of this document (the study
 * module's cross-check, one refusal naming every problem); ids and names
 * are unique within the document (a generated `study_…` id when omitted).
 */
export function addDocumentStudy(
  document: CadDocument,
  input: SimStudyInput,
): ParseResult<DocumentStudyAddResult, DocumentError> {
  const built = buildSimStudyBody(
    input.name,
    input.scenarioId,
    input.genes,
    input.objectives,
    input.constraints,
    input.population,
    input.generations,
    input.mutationRate,
    input.crossoverRate,
    input.seed,
    input.maxEvaluations,
  );
  if (!built.ok) {
    return fail(
      docError(DOCUMENT_ERROR_CODES.studyInvalid, built.error.message, input),
    );
  }
  if (document.studies.some((study) => study.name === built.value.name)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.studyInvalid,
        `A study named "${built.value.name}" already exists in document "${document.id}".`,
        input,
      ),
    );
  }
  let id: StudyId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextStudyId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseStudyId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A study id must be a valid study id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    id = parsed.value;
    const unclaimable = unclaimablePayloadError("study", id);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, id)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `An entity with id "${id}" already exists in document "${document.id}".`,
          input,
        ),
      );
    }
    idGeneratorState = claimExplicitId(idGeneratorState, "study", id);
  }
  const problems = studyRecordProblems(document, built.value);
  if (problems !== undefined) return fail(problems);
  const study = Object.freeze({ ...built.value, id }) as SimStudy;
  return ok({
    document: Object.freeze({
      ...document,
      studies: Object.freeze([...document.studies, study]),
      idGeneratorState,
    }),
    study,
  });
}

/** Removes one optimization study row by id (structured not-found refusal). */
export function removeDocumentStudy(
  document: CadDocument,
  id: StudyId,
): ParseResult<CadDocument, DocumentError> {
  if (getSimStudy(document.studies, id) === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No study ${String(id)} exists in document "${document.id}".`,
        id,
      ),
    );
  }
  return ok(
    Object.freeze({
      ...document,
      studies: Object.freeze(
        document.studies.filter((study) => study.id !== id),
      ),
    }),
  );
}

/** The mutable fields of a study row — everything but its identity. */
export interface DocumentStudyUpdate {
  readonly name: string;
  readonly scenarioId: SimStudyInput["scenarioId"];
  readonly genes?: SimStudyInput["genes"];
  readonly objectives?: SimStudyInput["objectives"];
  readonly constraints?: SimStudyInput["constraints"];
  readonly population?: number;
  readonly generations?: number;
  readonly mutationRate?: number;
  readonly crossoverRate?: number;
  readonly seed?: number;
  readonly maxEvaluations?: number;
}

/**
 * Replaces a study row's mutable fields — name, scenario, genome,
 * objectives, constraints, algorithm and budget — keeping its id and list
 * position, validated exactly like {@link addDocumentStudy}.
 */
export function updateDocumentStudy(
  document: CadDocument,
  id: StudyId,
  update: DocumentStudyUpdate,
): ParseResult<CadDocument, DocumentError> {
  const existing = getSimStudy(document.studies, id);
  if (existing === undefined) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No study ${String(id)} exists in document "${document.id}".`,
        id,
      ),
    );
  }
  const built = buildSimStudyBody(
    update.name,
    update.scenarioId,
    update.genes,
    update.objectives,
    update.constraints,
    update.population,
    update.generations,
    update.mutationRate,
    update.crossoverRate,
    update.seed,
    update.maxEvaluations,
  );
  if (!built.ok) {
    return fail(
      docError(DOCUMENT_ERROR_CODES.studyInvalid, built.error.message, update),
    );
  }
  if (
    document.studies.some(
      (study) => study.id !== id && study.name === built.value.name,
    )
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.studyInvalid,
        `A study named "${built.value.name}" already exists in document "${document.id}".`,
        update,
      ),
    );
  }
  const problems = studyRecordProblems(document, built.value);
  if (problems !== undefined) return fail(problems);
  return ok(
    Object.freeze({
      ...document,
      studies: Object.freeze(
        document.studies.map((study) =>
          study.id === id
            ? (Object.freeze({ ...built.value, id }) as SimStudy)
            : study,
        ),
      ),
    }),
  );
}

/** Input of {@link addDocumentSection}: the record's authored fields. */
export interface DocumentSectionInput {
  /** An explicit id (`sec_…`), or absent to generate the next one. */
  readonly id?: SectionId;
  readonly name: string;
  readonly origin: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly keepSide: 1 | -1;
  readonly enabled: boolean;
}

/** Result of {@link addDocumentSection}: the next document plus the record. */
export interface DocumentSectionAddResult {
  readonly document: CadDocument;
  readonly section: DocumentSection;
}

/**
 * Adds one section display record (Phase 46) — the datum builders'
 * discipline: an explicit id must be well formed and unclaimed (or the
 * next generated id is minted), the name carries the datum naming rule,
 * the plane must be finite with a non-zero normal, and the document's
 * record budget ({@link DOCUMENT_SECTION_LIMIT}) is a structured refusal,
 * not a silent drop.
 */
export function addDocumentSection(
  document: CadDocument,
  input: DocumentSectionInput,
): ParseResult<DocumentSectionAddResult, DocumentError> {
  if (document.sections.length >= DOCUMENT_SECTION_LIMIT) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.sectionLimitExceeded,
        `A document carries at most ${String(DOCUMENT_SECTION_LIMIT)} section display records (the viewport's clipping budget).`,
        input.name,
      ),
    );
  }
  const name =
    typeof input.name === "string" &&
    input.name.length >= 1 &&
    input.name.length <= 64
      ? input.name
      : null;
  if (name === null) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.sectionNameInvalid,
        "A section name must be a string of 1-64 characters.",
        input.name,
      ),
    );
  }
  const planeOk =
    input.origin.every((component) => Number.isFinite(component)) &&
    input.normal.every((component) => Number.isFinite(component)) &&
    input.normal[0] * input.normal[0] +
      input.normal[1] * input.normal[1] +
      input.normal[2] * input.normal[2] >
      0;
  if (!planeOk) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A section plane must carry a finite origin and a non-zero finite normal.",
        { origin: input.origin, normal: input.normal },
      ),
    );
  }
  let id: SectionId;
  let idGeneratorState = document.idGeneratorState;
  if (input.id === undefined) {
    const generated = generateId(idGeneratorState, (generator) =>
      generator.nextSectionId(),
    );
    if (!generated.ok) return generated;
    id = generated.value.id;
    idGeneratorState = generated.value.state;
  } else {
    const parsed = parseSectionId(input.id);
    if (!parsed.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idInvalid,
          `A section id must be a valid section id: ${parsed.error.message}`,
          input.id,
        ),
      );
    }
    const unclaimable = unclaimablePayloadError("section", parsed.value);
    if (unclaimable !== undefined) return fail(unclaimable);
    if (isIdRegistered(document, parsed.value)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.idConflict,
          `The section id ${String(parsed.value)} is already registered in this document.`,
          parsed.value,
        ),
      );
    }
    id = parsed.value;
  }
  const origin: readonly [number, number, number] = [
    input.origin[0],
    input.origin[1],
    input.origin[2],
  ];
  const normal: readonly [number, number, number] = [
    input.normal[0],
    input.normal[1],
    input.normal[2],
  ];
  const section: DocumentSection = Object.freeze({
    id,
    name,
    origin,
    normal,
    keepSide: input.keepSide === -1 ? -1 : 1,
    enabled: input.enabled === true,
  });
  return ok({
    document: Object.freeze({
      ...document,
      sections: Object.freeze([...document.sections, section]),
      idGeneratorState,
    }),
    section,
  });
}

/**
 * Flips one section record's display toggle in place (Phase 46): the
 * record persists either way — `enabled` is display state, and an unknown
 * id is the structured not-found refusal.
 */
export function setDocumentSectionEnabled(
  document: CadDocument,
  id: SectionId,
  enabled: boolean,
): ParseResult<CadDocument, DocumentError> {
  if (!document.sections.some((section) => section.id === id)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.notFound,
        `No section display record ${String(id)} exists in this document.`,
        id,
      ),
    );
  }
  return ok(
    Object.freeze({
      ...document,
      sections: Object.freeze(
        document.sections.map((section) =>
          section.id === id ? { ...section, enabled } : section,
        ),
      ),
    }),
  );
}

/** Reads one section display record by id, or `undefined`. */
export function getDocumentSection(
  document: CadDocument,
  id: SectionId,
): DocumentSection | undefined {
  return document.sections.find((section) => section.id === id);
}

/** Canonical JSON form of a body (the Phase 44 display flags ride only when non-default). */
export interface SerializedBody {
  readonly id: string;
  readonly name: string;
  /** Present exactly when the body is a sheet; absent = solid (additive). */
  readonly kind?: "sheet";
  /** Present exactly when the body is hidden; absent = visible (additive). */
  readonly visible?: false;
  /** Present exactly when the body is isolated; absent = not (additive). */
  readonly isolated?: true;
  /**
   * Present exactly when the body carries an appearance record (Phase 59,
   * additive display state); absent = the scene default.
   */
  readonly appearance?: Appearance;
  /**
   * Present exactly when the body carries face appearance overrides
   * (Phase 59, additive display state).
   */
  readonly faceAppearances?: readonly FaceAppearanceOverride[];
}

/** Canonical JSON form of a feature input reference. */
export interface SerializedFeatureInputRef {
  readonly kind: string;
  readonly id: string;
}

/** Canonical JSON form of a feature record. */
export interface SerializedFeatureRecord {
  readonly id: string;
  readonly kind: string;
  readonly inputs: readonly SerializedFeatureInputRef[];
  readonly outputs: readonly string[];
}

/**
 * Canonical JSON form of the id generator state. The `sketch` counter is
 * Phase 26.1-additive, the `datum` counter Phase 39-additive, the
 * `section` counter Phase 46-additive, the `curve` counter
 * Phase 47-additive, the `occurrence` counter Phase 50-additive, and the
 * `study` counter Phase 70a-additive (ROADMAP-SIM): each
 * is emitted exactly when
 * nonzero, so documents that never carried ids of that kind serialize
 * byte-identically to their earlier form; parsing defaults an absent
 * counter to zero.
 */
export type SerializedIdGeneratorState = Omit<
  IdGeneratorState,
  | "sketch"
  | "datum"
  | "section"
  | "occurrence"
  | "curve"
  | "sheet"
  | "drawingView"
  | "mate"
  | "joint"
  | "configuration"
  | "simulation"
  | "motor"
  | "study"
> & {
  readonly sketch?: number;
  readonly datum?: number;
  readonly section?: number;
  readonly occurrence?: number;
  readonly curve?: number;
  readonly sheet?: number;
  readonly drawingView?: number;
  readonly mate?: number;
  readonly joint?: number;
  readonly configuration?: number;
  readonly simulation?: number;
  readonly motor?: number;
  readonly study?: number;
};

function serializeIdGeneratorState(
  state: IdGeneratorState,
): SerializedIdGeneratorState {
  return {
    document: state.document,
    parameter: state.parameter,
    feature: state.feature,
    body: state.body,
    reference: state.reference,
    ...(state.sketch === 0 ? {} : { sketch: state.sketch }),
    ...(state.datum === 0 ? {} : { datum: state.datum }),
    ...(state.section === 0 ? {} : { section: state.section }),
    ...(state.occurrence === 0 ? {} : { occurrence: state.occurrence }),
    ...(state.curve === 0 ? {} : { curve: state.curve }),
    ...(state.sheet === 0 ? {} : { sheet: state.sheet }),
    ...(state.drawingView === 0 ? {} : { drawingView: state.drawingView }),
    ...(state.mate === 0 ? {} : { mate: state.mate }),
    ...(state.joint === 0 ? {} : { joint: state.joint }),
    ...(state.configuration === 0
      ? {}
      : { configuration: state.configuration }),
    ...(state.simulation === 0 ? {} : { simulation: state.simulation }),
    ...(state.motor === 0 ? {} : { motor: state.motor }),
    ...(state.study === 0 ? {} : { study: state.study }),
  };
}

/** Canonical JSON form of a whole document, in fixed key order. */
export interface SerializedCadDocument {
  readonly formatVersion: number;
  readonly id: string;
  readonly idGenerator: SerializedIdGeneratorState;
  readonly parameters: SerializedParameterCollection;
  readonly bodies: readonly SerializedBody[];
  readonly features: readonly SerializedFeatureRecord[];
  /** Present exactly when the document carries sketch entities (additive). */
  readonly sketches?: readonly {
    readonly id: string;
    readonly name: string;
    readonly sketch: Readonly<Record<string, unknown>>;
  }[];
  /** Present exactly when the document carries reference records (additive). */
  readonly references?: readonly {
    readonly id: string;
    readonly name: string;
    readonly reference: Readonly<Record<string, unknown>>;
  }[];
  /** Present exactly when the document carries section records (additive). */
  readonly sections?: readonly {
    readonly id: string;
    readonly name: string;
    readonly origin: readonly [number, number, number];
    readonly normal: readonly [number, number, number];
    readonly keepSide: 1 | -1;
    readonly enabled: boolean;
  }[];
  /** Present exactly when the document carries datum records (additive). */
  readonly datums?: readonly {
    readonly id: string;
    readonly name: string;
    readonly datum: Readonly<Record<string, unknown>>;
  }[];
  /** Present exactly when the document carries occurrences (additive). */
  readonly occurrences?: readonly {
    readonly id: string;
    readonly name: string;
    readonly source: OccurrenceSource;
    readonly placement: OccurrencePlacement;
    readonly bomFlag?: Exclude<OccurrenceBomFlag, "default">;
  }[];
  /** Present exactly when the document carries curve records (additive). */
  readonly curves?: readonly {
    readonly id: string;
    readonly name: string;
    readonly curve: SerializedCurve;
  }[];
  /** Present exactly when the document carries mate records (additive). */
  readonly mates?: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: MateKind;
    readonly first: MateEndpoint;
    readonly second: MateEndpoint;
    readonly value?: number;
  }[];
  /** Present exactly when the document carries joint records (additive). */
  readonly joints?: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: JointKind;
    readonly baseOccurrenceId: string;
    readonly occurrenceId: string;
    readonly frame?: {
      readonly origin: readonly [number, number, number];
      readonly axis?: readonly [number, number, number];
    };
    readonly viscousDampingNPerMSPerRad?: number;
    readonly frictionLossNPerM?: number;
  }[];
  /** Present exactly when the document carries configuration rows (additive). */
  readonly configurations?: readonly SerializedDocumentConfiguration[];
  /** Present exactly when the document carries simulation scenarios (additive). */
  readonly simulations?: readonly SerializedSimScenario[];
  /** Present exactly when the document carries motor records (additive). */
  readonly motors?: readonly SerializedDocumentMotor[];
  /** Present exactly when the document carries study records (additive). */
  readonly studies?: readonly SerializedSimStudy[];
}

/** Serializes a document to its canonical, deterministic JSON form. */
export function serializeCadDocument(
  document: CadDocument,
): SerializedCadDocument {
  return {
    formatVersion: CAD_DOCUMENT_FORMAT_VERSION,
    id: document.id,
    idGenerator: serializeIdGeneratorState(document.idGeneratorState),
    parameters: serializeParameterCollection(document.parameters),
    bodies: document.bodies.map((body) => ({
      id: body.id,
      name: body.name,
      // The sheet kind rides only when present (Phase 48) — the display
      // flags' additive precedent — so solid-only documents serialize
      // byte-identically to their pre-kind form.
      ...(body.kind === "sheet" ? { kind: "sheet" as const } : {}),
      // The display flags ride only when non-default (Phase 44) — the
      // id-generator counter precedent — so a flagless document
      // serializes byte-identically to its pre-flag form.
      ...(body.visible === undefined || body.visible
        ? {}
        : { visible: false as const }),
      ...(body.isolated === undefined || !body.isolated
        ? {}
        : { isolated: true as const }),
      // The appearance records (Phase 59) ride only when present — the
      // display-flags additive precedent — so an appearanceless document
      // serializes byte-identically to its pre-appearance form.
      ...(body.appearance === undefined
        ? {}
        : { appearance: serializeAppearance(body.appearance) }),
      ...(body.faceAppearances === undefined
        ? {}
        : {
            faceAppearances: body.faceAppearances.map((override) => ({
              face: override.face,
              appearance: serializeAppearance(override.appearance),
            })),
          }),
    })),
    features: document.features.map((feature) => ({
      id: feature.id,
      kind: feature.kind,
      inputs: feature.inputs.map((ref) => ({ kind: ref.kind, id: ref.id })),
      outputs: [...feature.outputs],
    })),
    // Additive (Phase 26.1): emitted only when sketches exist, so documents
    // from before sketches serialize byte-identically to their old form.
    ...(document.sketches.length === 0
      ? {}
      : {
          sketches: document.sketches.map((sketch) => ({
            id: sketch.id,
            name: sketch.name,
            sketch: sketch.sketch,
          })),
        }),
    // Additive (Phase 26.5): emitted only when reference records exist, so
    // documents from before references serialize byte-identically to their
    // old form.
    ...(document.references.length === 0
      ? {}
      : {
          references: document.references.map((reference) => ({
            id: reference.id,
            name: reference.name,
            reference: reference.reference,
          })),
        }),
    // Additive (Phase 39): emitted only when datum records exist, so
    // documents from before datums serialize byte-identically to their
    // old form.
    ...(document.datums.length === 0
      ? {}
      : {
          datums: document.datums.map((datum) => ({
            id: datum.id,
            name: datum.name,
            datum: datum.datum,
          })),
        }),
    // Additive (Phase 46): emitted only when section display records
    // exist, so documents from before sections serialize byte-identically
    // to their old form.
    ...(document.sections.length === 0
      ? {}
      : {
          sections: document.sections.map((section) => ({
            id: section.id,
            name: section.name,
            origin: [...section.origin],
            normal: [...section.normal],
            keepSide: section.keepSide,
            enabled: section.enabled,
          })),
        }),
    // Additive (Phase 50): emitted only when occurrences exist, so
    // documents from before assemblies serialize byte-identically to
    // their old form. The BOM flag rides only when non-default (the
    // id-generator counter precedent).
    ...(document.occurrences.length === 0
      ? {}
      : {
          occurrences: document.occurrences.map((occurrence) => ({
            id: occurrence.id,
            name: occurrence.name,
            source: occurrence.source,
            placement: occurrence.placement,
            ...(occurrence.bomFlag === undefined
              ? {}
              : { bomFlag: occurrence.bomFlag }),
          })),
        }),
    // Additive (Phase 47): emitted only when curve records exist, so
    // documents from before curves serialize byte-identically to their
    // old form.
    ...(document.curves.length === 0
      ? {}
      : {
          curves: document.curves.map((curve) => ({
            id: curve.id,
            name: curve.name,
            curve: curve.curve,
          })),
        }),
    // Additive (Phase 51): emitted only when mate/joint records exist,
    // so documents from before the assembly vocabulary serialize
    // byte-identically to their pre-mate form.
    ...(document.mates.length === 0
      ? {}
      : {
          mates: document.mates.map((mate) => ({
            id: mate.id,
            name: mate.name,
            kind: mate.kind,
            first: mate.first,
            second: mate.second,
            ...(mate.value === undefined ? {} : { value: mate.value }),
          })),
        }),
    ...(document.joints.length === 0
      ? {}
      : {
          joints: document.joints.map((joint) => ({
            id: joint.id,
            name: joint.name,
            kind: joint.kind,
            baseOccurrenceId: joint.baseOccurrenceId,
            occurrenceId: joint.occurrenceId,
            ...(joint.frame === undefined
              ? {}
              : {
                  frame: {
                    origin: [...joint.frame.origin],
                    ...(joint.frame.axis === undefined
                      ? {}
                      : { axis: [...joint.frame.axis] }),
                  },
                }),
            // Phase 67's friction fields ride only when authored — the
            // thermal-fields precedent — so a frictionless joint
            // serializes byte-identically to its pre-67 form.
            ...(joint.viscousDampingNPerMSPerRad === undefined
              ? {}
              : {
                  viscousDampingNPerMSPerRad: joint.viscousDampingNPerMSPerRad,
                }),
            ...(joint.frictionLossNPerM === undefined
              ? {}
              : { frictionLossNPerM: joint.frictionLossNPerM }),
          })),
        }),
    // Additive (Phase 57): emitted only when configuration rows exist, so
    // documents from before configurations serialize byte-identically to
    // their pre-configuration form.
    ...(document.configurations.length === 0
      ? {}
      : {
          configurations: document.configurations.map(
            serializeDocumentConfiguration,
          ),
        }),
    // Additive (Phase 61): emitted only when simulation scenarios exist,
    // so documents from before simulations serialize byte-identically to
    // their pre-simulation form.
    ...(document.simulations.length === 0
      ? {}
      : {
          simulations: document.simulations.map(serializeSimScenario),
        }),
    // Additive (Phase 61): emitted only when motor records exist, so
    // documents from before motors serialize byte-identically to their
    // pre-motor form.
    ...(document.motors.length === 0
      ? {}
      : {
          motors: document.motors.map(serializeDocumentMotor),
        }),
    // Additive (Phase 70b): emitted only when study records exist, so
    // documents from before studies serialize byte-identically to their
    // pre-study form.
    ...(document.studies.length === 0
      ? {}
      : {
          studies: document.studies.map(serializeSimStudy),
        }),
  };
}

/**
 * Validates untrusted generator state before it reaches the generator,
 * answering the RangeError the generator would otherwise throw at this trust
 * boundary with a structured `document/generator-state-invalid` failure.
 * Missing counters default to zero; unknown keys are ignored.
 */
function parseIdGeneratorState(
  input: unknown,
): ParseResult<IdGeneratorState, DocumentError> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.generatorStateInvalid,
        "The serialized id generator state must be a plain object of non-negative integer counters keyed by id kind.",
        input,
      ),
    );
  }
  const state: Record<CadIdKind, number> = { ...createIdGenerator().state() };
  for (const kind of CAD_ID_KINDS) {
    const value = input[kind];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.generatorStateInvalid,
          `The id generator counter for "${kind}" must be a non-negative integer.`,
          input,
        ),
      );
    }
    state[kind] = value;
  }
  return ok(Object.freeze(state));
}

function parseSerializedBody(input: unknown): ParseResult<Body, DocumentError> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized body must be a plain object with id and name fields.",
        input,
      ),
    );
  }
  const parsedId = parseBodyId(input.id);
  if (!parsedId.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.idInvalid,
        `A body id must be a valid body id: ${parsedId.error.message}`,
        input.id,
      ),
    );
  }
  const name = validateBodyName(input.name);
  if (!name.ok) return name;
  // The Phase 48 body kind: the only declared sheet literal — anything
  // else on the field is a malformed body, never a silent solid.
  if (
    input.kind !== undefined &&
    input.kind !== null &&
    input.kind !== "sheet"
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        'A serialized body\'s kind must be "sheet" when present; any other value is unknown (this reader knows solid bodies and sheet bodies).',
        input.kind,
      ),
    );
  }
  // The Phase 44 display flags: strictly boolean when present (never a
  // smuggled truthy), absent meaning the default (visible, not isolated).
  if (input.visible !== undefined && typeof input.visible !== "boolean") {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized body's visible flag must be a boolean when present.",
        input.visible,
      ),
    );
  }
  if (input.isolated !== undefined && typeof input.isolated !== "boolean") {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized body's isolated flag must be a boolean when present.",
        input.isolated,
      ),
    );
  }
  // The appearance records (Phase 59): display state, validated through
  // the same gate the document boundary uses, so a tampered record fails
  // the parse with the document's structured code instead of reaching a
  // renderer.
  let appearance: Appearance | undefined;
  if (input.appearance !== undefined) {
    const parsedAppearance = parseAppearance(input.appearance);
    if (!parsedAppearance.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.bodyAppearanceInvalid,
          `A serialized body's appearance record is invalid: ${parsedAppearance.error.message}`,
          input.appearance,
        ),
      );
    }
    appearance = parsedAppearance.value;
  }
  let faceAppearances: readonly FaceAppearanceOverride[] | undefined;
  if (input.faceAppearances !== undefined) {
    if (!Array.isArray(input.faceAppearances)) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.bodyAppearanceInvalid,
          "A serialized body's faceAppearances must be an array when present.",
          input.faceAppearances,
        ),
      );
    }
    const parsedOverrides: FaceAppearanceOverride[] = [];
    for (const entry of input.faceAppearances) {
      if (typeof entry !== "object" || entry === null) {
        return fail(
          docError(
            DOCUMENT_ERROR_CODES.bodyAppearanceInvalid,
            "A face appearance override must be a record with face and appearance.",
            entry,
          ),
        );
      }
      const overrideRecord = entry as Record<string, unknown>;
      if (
        typeof overrideRecord.face !== "number" ||
        !Number.isInteger(overrideRecord.face) ||
        overrideRecord.face < 0
      ) {
        return fail(
          docError(
            DOCUMENT_ERROR_CODES.bodyAppearanceInvalid,
            "A face appearance override's face must be a non-negative integer.",
            entry,
          ),
        );
      }
      const parsedOverride = parseAppearance(overrideRecord.appearance);
      if (!parsedOverride.ok) {
        return fail(
          docError(
            DOCUMENT_ERROR_CODES.bodyAppearanceInvalid,
            `A face appearance override's appearance is invalid: ${parsedOverride.error.message}`,
            entry,
          ),
        );
      }
      parsedOverrides.push(
        Object.freeze({
          face: overrideRecord.face,
          appearance: parsedOverride.value,
        }),
      );
    }
    const limitCheck = validateBodyAppearance(undefined, parsedOverrides);
    if (!limitCheck.ok) return limitCheck;
    faceAppearances = Object.freeze(parsedOverrides);
  }
  return ok(
    Object.freeze({
      id: parsedId.value,
      name: name.value,
      ...(input.kind === "sheet" ? { kind: "sheet" as const } : {}),
      ...(input.visible === undefined ? {} : { visible: input.visible }),
      ...(input.isolated === undefined ? {} : { isolated: input.isolated }),
      ...(appearance === undefined ? {} : { appearance }),
      ...(faceAppearances === undefined ? {} : { faceAppearances }),
    }),
  );
}

function parseSerializedSketch(input: unknown): ParseResult<
  {
    id: SketchDocumentId;
    name: string;
    sketch: Readonly<Record<string, unknown>>;
  },
  DocumentError
> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized sketch record must be a plain object with id, name, and sketch fields.",
        input,
      ),
    );
  }
  const parsedId = parseSketchDocumentId(input.id);
  if (!parsedId.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.idInvalid,
        `A sketch id must be a valid sketch id: ${parsedId.error.message}`,
        input.id,
      ),
    );
  }
  const name = validateSketchName(input.name);
  if (!name.ok) return name;
  const payload = validateSketchPayload(input.sketch);
  if (!payload.ok) return payload;
  return ok({
    id: parsedId.value,
    name: name.value,
    sketch: payload.value,
  });
}

function parseSerializedReference(input: unknown): ParseResult<
  {
    id: ReferenceId;
    name: string;
    reference: Readonly<Record<string, unknown>>;
  },
  DocumentError
> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized reference record must be a plain object with id, name, and reference fields.",
        input,
      ),
    );
  }
  const parsedId = parseReferenceId(input.id);
  if (!parsedId.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.idInvalid,
        `A reference id must be a valid reference id: ${parsedId.error.message}`,
        input.id,
      ),
    );
  }
  const name = validateReferenceName(input.name);
  if (!name.ok) return name;
  const payload = validateReferencePayload(input.reference);
  if (!payload.ok) return payload;
  return ok({
    id: parsedId.value,
    name: name.value,
    reference: payload.value,
  });
}

function parseSerializedSection(
  input: unknown,
): ParseResult<DocumentSection, DocumentError> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized section record must be a plain object with id, name, origin, normal, keepSide, and enabled fields.",
        input,
      ),
    );
  }
  const parsedId = parseSectionId(input.id);
  if (!parsedId.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.idInvalid,
        `A section id must be a valid section id: ${parsedId.error.message}`,
        input.id,
      ),
    );
  }
  const origin = parseSectionTriple(input.origin);
  if (!origin.ok) return origin;
  const normal = parseSectionTriple(input.normal);
  if (!normal.ok) return normal;
  if (
    !(
      normal.value[0] * normal.value[0] +
        normal.value[1] * normal.value[1] +
        normal.value[2] * normal.value[2] >
      0
    )
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized section normal must be a non-zero finite vector.",
        input.normal,
      ),
    );
  }
  if (input.keepSide !== 1 && input.keepSide !== -1) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized section keepSide must be 1 or -1.",
        input.keepSide,
      ),
    );
  }
  if (typeof input.enabled !== "boolean") {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized section enabled field must be a boolean.",
        input.enabled,
      ),
    );
  }
  const name = validateSectionName(input.name);
  if (!name.ok) return name;
  return ok(
    Object.freeze({
      id: parsedId.value,
      name: name.value,
      origin: origin.value,
      normal: normal.value,
      keepSide: input.keepSide,
      enabled: input.enabled,
    }),
  );
}

/** Parses a serialized occurrence source or fails structured (Phase 50). */
function parseSerializedOccurrenceSource(
  input: unknown,
): ParseResult<OccurrenceSource, DocumentError> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.occurrenceSourceInvalid,
        "A serialized occurrence source must be a plain object with a kind field.",
        input,
      ),
    );
  }
  if (input.kind === "body") {
    const parsedId = parseBodyId(input.bodyId);
    if (!parsedId.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.occurrenceSourceInvalid,
          `A body source must carry a valid body id: ${parsedId.error.message}`,
          input,
        ),
      );
    }
    return ok({ kind: "body", bodyId: parsedId.value });
  }
  if (input.kind === "document" || input.kind === "component") {
    const raw =
      input.kind === "document" ? input.documentId : input.componentId;
    if (
      typeof raw !== "string" ||
      raw.length === 0 ||
      raw.length > OCCURRENCE_SOURCE_ID_MAX_LENGTH
    ) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.occurrenceSourceInvalid,
          `A ${input.kind} source id must be a string of 1-${OCCURRENCE_SOURCE_ID_MAX_LENGTH} characters.`,
          input,
        ),
      );
    }
    return ok(
      input.kind === "document"
        ? { kind: "document", documentId: raw }
        : { kind: "component", componentId: raw },
    );
  }
  return fail(
    docError(
      DOCUMENT_ERROR_CODES.occurrenceSourceInvalid,
      "An occurrence source kind must be one of: body, document, component.",
      input,
    ),
  );
}

/** Parses a serialized occurrence placement or fails structured (Phase 50). */
function parseSerializedOccurrencePlacement(
  input: unknown,
): ParseResult<OccurrencePlacement, DocumentError> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.occurrencePlacementInvalid,
        "A serialized occurrence placement must be a plain object with a kind field.",
        input,
      ),
    );
  }
  if (input.kind === "identity") return ok({ kind: "identity" });
  const translation = parseSectionTriple(input.translation);
  if (input.kind === "offset") {
    if (!translation.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.occurrencePlacementInvalid,
          "An offset placement must carry a finite xyz translation triple.",
          input,
        ),
      );
    }
    return ok({ kind: "offset", translation: translation.value });
  }
  if (input.kind === "datum") {
    const parsedDatumId = parseDatumId(input.datumId);
    if (!parsedDatumId.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.occurrencePlacementInvalid,
          `A datum placement must carry a valid datum id: ${parsedDatumId.error.message}`,
          input,
        ),
      );
    }
    if (input.translation === undefined) {
      return ok({ kind: "datum", datumId: parsedDatumId.value });
    }
    if (!translation.ok) {
      return fail(
        docError(
          DOCUMENT_ERROR_CODES.occurrencePlacementInvalid,
          "A datum placement's translation must be a finite xyz triple.",
          input,
        ),
      );
    }
    return ok({
      kind: "datum",
      datumId: parsedDatumId.value,
      translation: translation.value,
    });
  }
  return fail(
    docError(
      DOCUMENT_ERROR_CODES.occurrencePlacementInvalid,
      "An occurrence placement kind must be one of: identity, offset, datum.",
      input,
    ),
  );
}

/** Parses a serialized occurrence record or fails structured (Phase 50). */
function parseSerializedOccurrence(
  input: unknown,
): ParseResult<DocumentOccurrence, DocumentError> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized occurrence must be a plain object with id, name, source, and placement fields.",
        input,
      ),
    );
  }
  const parsedId = parseOccurrenceId(input.id);
  if (!parsedId.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.idInvalid,
        `An occurrence id must be a valid occurrence id: ${parsedId.error.message}`,
        input.id,
      ),
    );
  }
  const name = validateDatumName(input.name);
  if (!name.ok) return name;
  const source = parseSerializedOccurrenceSource(input.source);
  if (!source.ok) return source;
  const placement = parseSerializedOccurrencePlacement(input.placement);
  if (!placement.ok) return placement;
  if (
    input.bomFlag !== undefined &&
    input.bomFlag !== "phantom" &&
    input.bomFlag !== "purchased"
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.occurrenceBomFlagInvalid,
        'A serialized occurrence BOM flag must be "phantom" or "purchased" when present.',
        input.bomFlag,
      ),
    );
  }
  const bomFlag: { bomFlag?: Exclude<OccurrenceBomFlag, "default"> } =
    input.bomFlag === undefined ? {} : { bomFlag: input.bomFlag };
  return ok(
    Object.freeze({
      id: parsedId.value,
      name: name.value,
      source: source.value,
      placement: placement.value,
      ...bomFlag,
    }),
  );
}

/**
 * Parses a serialized mate through the vocabulary module's parse boundary
 * (`parseAssemblyMate` — the same validation the record's add door
 * applies), re-wrapping its structured failure as a document error.
 */
function parseSerializedMate(
  input: unknown,
): ParseResult<DocumentMate, DocumentError> {
  const parsed = parseAssemblyMate(input);
  if (!parsed.ok) {
    return fail(
      docError(DOCUMENT_ERROR_CODES.mateInvalid, parsed.error.message, input),
    );
  }
  return ok(parsed.value);
}

/**
 * Parses a serialized joint through the vocabulary module's parse
 * boundary (`parseAssemblyJoint`), re-wrapping its structured failure as
 * a document error.
 */
function parseSerializedJoint(
  input: unknown,
): ParseResult<DocumentJoint, DocumentError> {
  const parsed = parseAssemblyJoint(input);
  if (!parsed.ok) {
    return fail(
      docError(DOCUMENT_ERROR_CODES.jointInvalid, parsed.error.message, input),
    );
  }
  return ok(parsed.value);
}

/**
 * Parses a serialized configuration row through the configuration module's
 * parse boundary (`parseDocumentConfiguration` — the same validation the
 * record's add door applies), re-wrapping its structured failure as a
 * document error.
 */
function parseSerializedConfiguration(
  input: unknown,
): ParseResult<DocumentConfiguration, DocumentError> {
  const parsed = parseDocumentConfiguration(input);
  if (!parsed.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.configurationInvalid,
        parsed.error.message,
        input,
      ),
    );
  }
  return ok(parsed.value);
}

/**
 * Parses a serialized simulation scenario through the simulation module's
 * parse boundary (`parseSimScenario` — the same validation the record's
 * add door applies), re-wrapping its structured failure as a document
 * error.
 */
function parseSerializedSimulation(
  input: unknown,
): ParseResult<SimScenario, DocumentError> {
  const parsed = parseSimScenario(input);
  if (!parsed.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.simulationInvalid,
        parsed.error.message,
        input,
      ),
    );
  }
  return ok(parsed.value);
}

/**
 * Parses a serialized motor record through the motors module's parse
 * boundary (`parseDocumentMotor`), re-wrapping its structured failure as
 * a document error.
 */
function parseSerializedMotor(
  input: unknown,
): ParseResult<DocumentMotorRecord, DocumentError> {
  const parsed = parseDocumentMotor(input);
  if (!parsed.ok) {
    return fail(
      docError(DOCUMENT_ERROR_CODES.motorInvalid, parsed.error.message, input),
    );
  }
  return ok(parsed.value);
}

/**
 * Parses a serialized study record through the study module's parse
 * boundary (`parseSimStudy`), re-wrapping its structured failure as a
 * document error (Phase 70b).
 */
function parseSerializedStudy(
  input: unknown,
): ParseResult<SimStudy, DocumentError> {
  const parsed = parseSimStudy(input);
  if (!parsed.ok) {
    return fail(
      docError(DOCUMENT_ERROR_CODES.studyInvalid, parsed.error.message, input),
    );
  }
  return ok(parsed.value);
}

/** Parses a finite [x, y, z] triple or fails structured. */
function parseSectionTriple(
  input: unknown,
): ParseResult<[number, number, number], DocumentError> {
  // The element-wise copy keeps the element type `unknown` (never the
  // `any` Array.isArray narrows to), so every component narrows through
  // its own typeof/finite check below.
  const source: readonly unknown[] | null = Array.isArray(input)
    ? (input as readonly unknown[])
    : null;
  const entries: readonly unknown[] =
    source === null ? [] : [source[0], source[1], source[2]];
  if (entries === null || entries.length !== 3) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized section triple must be an array of exactly three finite numbers.",
        input,
      ),
    );
  }
  const first = entries[0];
  const second = entries[1];
  const third = entries[2];
  if (
    typeof first !== "number" ||
    !Number.isFinite(first) ||
    typeof second !== "number" ||
    !Number.isFinite(second) ||
    typeof third !== "number" ||
    !Number.isFinite(third)
  ) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized section triple must be an array of exactly three finite numbers.",
        input,
      ),
    );
  }
  return ok([first, second, third]);
}

function validateSectionName(
  input: unknown,
): ParseResult<string, DocumentError> {
  if (typeof input !== "string" || input.length < 1 || input.length > 64) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.sectionNameInvalid,
        "A section name must be a string of 1-64 characters.",
        input,
      ),
    );
  }
  return ok(input);
}

function parseSerializedCurveRecord(input: unknown): ParseResult<
  {
    id: CurveId;
    name: string;
    curve: SerializedCurve;
  },
  DocumentError
> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized curve record must be a plain object with id, name, and curve fields.",
        input,
      ),
    );
  }
  const parsedId = parseCurveId(input.id);
  if (typeof input.id !== "string" || !parsedId.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.idInvalid,
        "A curve id must be a valid curve id.",
        input.id,
      ),
    );
  }
  if (typeof input.name !== "string") {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized curve record's name must be a string.",
        input.name,
      ),
    );
  }
  const parsedCurve = parseSerializedCurve(input.curve);
  if (!parsedCurve.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.curvePayloadInvalid,
        `A curve record's payload was rejected: ${parsedCurve.error.message}`,
        input.curve,
      ),
    );
  }
  return ok({ id: parsedId.value, name: input.name, curve: parsedCurve.value });
}

function parseSerializedDatum(input: unknown): ParseResult<
  {
    id: DatumId;
    name: string;
    datum: Readonly<Record<string, unknown>>;
  },
  DocumentError
> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized datum record must be a plain object with id, name, and datum fields.",
        input,
      ),
    );
  }
  const parsedId = parseDatumId(input.id);
  if (!parsedId.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.idInvalid,
        `A datum id must be a valid datum id: ${parsedId.error.message}`,
        input.id,
      ),
    );
  }
  const name = validateDatumName(input.name);
  if (!name.ok) return name;
  const payload = validateDatumPayload(input.datum);
  if (!payload.ok) return payload;
  return ok({
    id: parsedId.value,
    name: name.value,
    datum: payload.value,
  });
}

function parseSerializedFeature(
  input: unknown,
): ParseResult<FeatureRecord, DocumentError> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized feature must be a plain object with id, kind, inputs, and outputs fields.",
        input,
      ),
    );
  }
  const parsedId = parseFeatureId(input.id);
  if (!parsedId.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.idInvalid,
        `A feature id must be a valid feature id: ${parsedId.error.message}`,
        input.id,
      ),
    );
  }
  const kind = parseFeatureKind(input.kind);
  if (!kind.ok) return kind;
  const inputs = parseFeatureInputRefs(input.inputs);
  if (!inputs.ok) return inputs;
  const outputs = parseBodyIdList(input.outputs);
  if (!outputs.ok) return outputs;
  return ok(
    Object.freeze({
      id: parsedId.value,
      kind: kind.value,
      inputs: inputs.value,
      outputs: outputs.value,
    }),
  );
}

function parseSerializedList<T>(
  input: unknown,
  what: string,
  parseItem: (item: unknown) => ParseResult<T, DocumentError>,
): ParseResult<readonly T[], DocumentError> {
  if (!Array.isArray(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        `The serialized ${what} must be an array.`,
        input,
      ),
    );
  }
  const items: T[] = [];
  for (const entry of input) {
    const parsed = parseItem(entry);
    if (!parsed.ok) return parsed;
    items.push(parsed.value);
  }
  return ok(Object.freeze(items));
}

/**
 * Parses untrusted input (e.g. a document revived from persisted JSON) as a
 * {@link CadDocument}. Every field is validated strictly — including the id
 * generator state, before it is used — and unknown fields are ignored so
 * future format versions deserialize without data corruption. The document
 * is rebuilt by replaying the same add paths used at authoring time, which
 * re-establishes the document-wide id registry and the "all references
 * resolve" invariant; finally the persisted generator state is revived and
 * raised past every numeric id present, so a tampered, lowered state cannot
 * make the revived document re-emit an existing id.
 */
export function parseCadDocument(
  input: unknown,
): ParseResult<CadDocument, DocumentError | ParameterError> {
  if (!isPlainRecord(input)) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.malformed,
        "A serialized CAD document must be a plain object.",
        input,
      ),
    );
  }
  if (input.formatVersion !== CAD_DOCUMENT_FORMAT_VERSION) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.versionUnsupported,
        `A serialized document must carry formatVersion ${CAD_DOCUMENT_FORMAT_VERSION}.`,
        input.formatVersion,
      ),
    );
  }
  const parsedId = parseDocumentId(input.id);
  if (!parsedId.ok) {
    return fail(
      docError(
        DOCUMENT_ERROR_CODES.idInvalid,
        `A document id must be a valid document id: ${parsedId.error.message}`,
        input.id,
      ),
    );
  }
  const unclaimableDocId = unclaimablePayloadError("document", parsedId.value);
  if (unclaimableDocId !== undefined) return fail(unclaimableDocId);
  const parsedGeneratorState = parseIdGeneratorState(input.idGenerator);
  if (!parsedGeneratorState.ok) return parsedGeneratorState;
  const parsedParameters = parseParameterCollection(input.parameters);
  if (!parsedParameters.ok) return parsedParameters;
  const parsedBodies = parseSerializedList(
    input.bodies,
    "bodies",
    parseSerializedBody,
  );
  if (!parsedBodies.ok) return parsedBodies;
  const parsedSketches = parseSerializedList(
    input.sketches ?? [],
    "sketches",
    parseSerializedSketch,
  );
  if (!parsedSketches.ok) return parsedSketches;
  const parsedReferences = parseSerializedList(
    input.references ?? [],
    "references",
    parseSerializedReference,
  );
  if (!parsedReferences.ok) return parsedReferences;
  const parsedDatums = parseSerializedList(
    input.datums ?? [],
    "datums",
    parseSerializedDatum,
  );
  if (!parsedDatums.ok) return parsedDatums;
  const parsedSections = parseSerializedList(
    input.sections ?? [],
    "sections",
    parseSerializedSection,
  );
  if (!parsedSections.ok) return parsedSections;
  const parsedOccurrences = parseSerializedList(
    input.occurrences ?? [],
    "occurrences",
    parseSerializedOccurrence,
  );
  if (!parsedOccurrences.ok) return parsedOccurrences;
  const parsedCurves = parseSerializedList(
    input.curves ?? [],
    "curves",
    parseSerializedCurveRecord,
  );
  if (!parsedCurves.ok) return parsedCurves;
  const parsedMates = parseSerializedList(
    input.mates ?? [],
    "mates",
    parseSerializedMate,
  );
  if (!parsedMates.ok) return parsedMates;
  const parsedJoints = parseSerializedList(
    input.joints ?? [],
    "joints",
    parseSerializedJoint,
  );
  if (!parsedJoints.ok) return parsedJoints;
  const parsedConfigurations = parseSerializedList(
    input.configurations ?? [],
    "configurations",
    parseSerializedConfiguration,
  );
  if (!parsedConfigurations.ok) return parsedConfigurations;
  const parsedMotors = parseSerializedList(
    input.motors ?? [],
    "motors",
    parseSerializedMotor,
  );
  if (!parsedMotors.ok) return parsedMotors;
  const parsedSimulations = parseSerializedList(
    input.simulations ?? [],
    "simulations",
    parseSerializedSimulation,
  );
  if (!parsedSimulations.ok) return parsedSimulations;
  const parsedStudies = parseSerializedList(
    input.studies ?? [],
    "studies",
    parseSerializedStudy,
  );
  if (!parsedStudies.ok) return parsedStudies;
  const parsedFeatures = parseSerializedList(
    input.features,
    "features",
    parseSerializedFeature,
  );
  if (!parsedFeatures.ok) return parsedFeatures;

  let document = createDocument(parsedId.value);
  for (const parameter of parsedParameters.value.parameters) {
    const added = addDocumentParameter(document, parameter);
    if (!added.ok) return added;
    document = added.value.document;
  }
  for (const sketch of parsedSketches.value) {
    const added = addDocumentSketch(document, sketch);
    if (!added.ok) return added;
    document = added.value.document;
  }
  for (const reference of parsedReferences.value) {
    const added = addDocumentReference(document, reference);
    if (!added.ok) return added;
    document = added.value.document;
  }
  for (const datum of parsedDatums.value) {
    const added = addDocumentDatum(document, datum);
    if (!added.ok) return added;
    document = added.value.document;
  }
  for (const section of parsedSections.value) {
    const added = addDocumentSection(document, section);
    if (!added.ok) return added;
    document = added.value.document;
  }
  for (const curve of parsedCurves.value) {
    const added = addDocumentCurve(document, curve);
    if (!added.ok) return added;
    document = added.value.document;
  }
  for (const body of parsedBodies.value) {
    const added = addBody(document, {
      id: body.id,
      name: body.name,
      ...(body.kind === "sheet" ? { kind: "sheet" as const } : {}),
      ...(body.visible === undefined ? {} : { visible: body.visible }),
      ...(body.isolated === undefined ? {} : { isolated: body.isolated }),
      ...(body.appearance === undefined ? {} : { appearance: body.appearance }),
      ...(body.faceAppearances === undefined
        ? {}
        : { faceAppearances: body.faceAppearances }),
    });
    if (!added.ok) return added;
    document = added.value.document;
  }
  // Occurrences parse after bodies: a `body` source validates against the
  // document's bodies at the add boundary, so the referenced bodies must
  // exist before their occurrences land.
  for (const occurrence of parsedOccurrences.value) {
    const added = addOccurrence(document, {
      id: occurrence.id,
      name: occurrence.name,
      source: occurrence.source,
      placement: occurrence.placement,
      ...(occurrence.bomFlag === undefined
        ? {}
        : { bomFlag: occurrence.bomFlag }),
    });
    if (!added.ok) return added;
    document = added.value.document;
  }
  // Mates and joints parse after occurrences AND references: their
  // endpoints validate against both collections at the add boundary.
  for (const mate of parsedMates.value) {
    const added = addMate(document, {
      id: mate.id,
      name: mate.name,
      kind: mate.kind,
      first: mate.first,
      second: mate.second,
      ...(mate.value === undefined ? {} : { value: mate.value }),
    });
    if (!added.ok) return added;
    document = added.value.document;
  }
  for (const joint of parsedJoints.value) {
    const added = addJoint(document, {
      id: joint.id,
      name: joint.name,
      kind: joint.kind,
      baseOccurrenceId: joint.baseOccurrenceId,
      occurrenceId: joint.occurrenceId,
      ...(joint.frame === undefined ? {} : { frame: joint.frame }),
      ...(joint.viscousDampingNPerMSPerRad === undefined
        ? {}
        : { viscousDampingNPerMSPerRad: joint.viscousDampingNPerMSPerRad }),
      ...(joint.frictionLossNPerM === undefined
        ? {}
        : { frictionLossNPerM: joint.frictionLossNPerM }),
    });
    if (!added.ok) return added;
    document = added.value.document;
  }
  // Motors parse after joints: they reference nothing, so any position
  // after the sections they float free of works; this keeps the replay
  // order stable and mirrors the section's declaration order.
  for (const motor of parsedMotors.value) {
    const added = addDocumentMotor(document, {
      id: motor.id,
      name: motor.name,
      kind: motor.kind,
      ...(motor.kind === "tabulated"
        ? { points: motor.points }
        : {
            stallTorqueMNm: motor.stallTorqueMNm,
            noLoadSpeedRpm: motor.noLoadSpeedRpm,
            nominalVoltageV: motor.nominalVoltageV,
          }),
      ...(motor.rotorInertiaKgM2 === undefined
        ? {}
        : { rotorInertiaKgM2: motor.rotorInertiaKgM2 }),
    });
    if (!added.ok) return added;
    document = added.value.document;
  }
  for (const feature of parsedFeatures.value) {
    const added = addFeature(document, {
      id: feature.id,
      kind: feature.kind,
      inputs: feature.inputs,
      outputs: feature.outputs,
    });
    if (!added.ok) return added;
    document = added.value.document;
  }
  // Configurations parse LAST: their rows validate against parameters,
  // features, and bodies at the add boundary, so every referenced record
  // must exist before a row lensing it lands.
  for (const configuration of parsedConfigurations.value) {
    const added = addDocumentConfiguration(document, {
      id: configuration.id,
      name: configuration.name,
      parameterOverrides: configuration.parameterOverrides,
      suppressedFeatures: configuration.suppressedFeatures,
      hiddenBodies: configuration.hiddenBodies,
    });
    if (!added.ok) return added;
    document = added.value.document;
  }
  // Simulations parse after everything they reference: bodies (domain and
  // material assignments) and motors (the selection clause) all validate
  // at the add boundary, so every referenced record must exist first.
  for (const scenario of parsedSimulations.value) {
    const added = addDocumentSimulation(document, {
      id: scenario.id,
      name: scenario.name,
      kind: scenario.kind,
      domain: scenario.domain,
      conditions: scenario.conditions,
      fluid: scenario.fluid,
      materials: scenario.materials,
      gravityMPerS2: scenario.gravityMPerS2,
      ...(scenario.stepBudget === undefined
        ? {}
        : { stepBudget: scenario.stepBudget }),
      ...(scenario.gridConvergence === undefined
        ? {}
        : { gridConvergence: scenario.gridConvergence }),
      ...(scenario.thermal === undefined ? {} : { thermal: scenario.thermal }),
      ...(scenario.flow3d === undefined ? {} : { flow3d: scenario.flow3d }),
      ...(scenario.dynamics === undefined
        ? {}
        : { dynamics: scenario.dynamics }),
      ...(scenario.combustion === undefined
        ? {}
        : { combustion: scenario.combustion }),
      ...(scenario.structural === undefined
        ? {}
        : { structural: scenario.structural }),
      ...(scenario.motorId === undefined ? {} : { motorId: scenario.motorId }),
      ...(scenario.backend === undefined ? {} : { backend: scenario.backend }),
    });
    if (!added.ok) return added;
    document = added.value.document;
  }
  // Studies parse after everything they reference: the scenario a study
  // runs, the parameters its genome addresses, and the motors its
  // discrete genes offer all cross-check at the add boundary, so every
  // referenced record must exist first (the simulations precedent).
  for (const study of parsedStudies.value) {
    const added = addDocumentStudy(document, {
      id: study.id,
      name: study.name,
      scenarioId: study.scenarioId,
      genes: study.genes,
      objectives: study.objectives,
      constraints: study.constraints,
      population: study.population,
      generations: study.generations,
      mutationRate: study.mutationRate,
      crossoverRate: study.crossoverRate,
      seed: study.seed,
      maxEvaluations: study.maxEvaluations,
    });
    if (!added.ok) return added;
    document = added.value.document;
  }
  return ok(
    Object.freeze({
      ...document,
      idGeneratorState: raiseGeneratorState(
        parsedGeneratorState.value,
        document.idGeneratorState,
      ),
    }),
  );
}
