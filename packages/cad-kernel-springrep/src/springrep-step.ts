/**
 * The SpringRep STEP exchange surface (integration sub-phase 2e): the
 * `step.import` / `step.export` vocabulary extension's execution backend —
 * this package's mirror of `cad-kernel-occt`'s `occt-step-import.ts` /
 * `occt-step-export.ts` pair, kept as a mirrored copy rather than a
 * cross-adapter dependency so each kernel package stands alone (the fixture
 * twins' discipline). The kernel layer (`./springrep-kernel`) resolves its
 * kernel-neutral solid handles and wraps the results; everything
 * SpringRep-specific about STEP *classification* lives here.
 *
 * ## The wire pair and the method shapes
 *
 * The wrapper carries the exchange as `step.write` / `step.read` over its
 * JSON seam (`native/README.md`, "STEP exchange") — the worker vocabulary's
 * `step.export` / `step.import` map onto them one-to-one. The kernel's
 * extension methods mirror the OCCT kernel's shapes exactly: `importStep`
 * takes raw file BYTES and answers provenance-marked solids
 * (`ParseResult<ImportedStepModel, StepImportError>`), `exportStep` takes
 * owned solids plus optional settings and answers the file's BYTES
 * (`ParseResult<Uint8Array, StepExportError | KernelError>`). The byte
 * frontiers are this module's: the exporter encodes the wrapper's Part 21
 * text, the importer decodes — and classifies — before any wire traffic.
 *
 * ## Determinism
 *
 * SpringRep's writer emits no clock and no process-global counter: the
 * same solids write to the same bytes, every call and every runtime. There
 * is nothing to neutralize — the OCCT exporter's `nondeterministic`
 * refusal class has no SpringRep analog.
 *
 * ## Units and schema
 *
 * The wrapper's writer is fixed: millimetres and AP214
 * (`AUTOMOTIVE_DESIGN`) — the same defaults OCCT's exporter selects, with
 * no selection surface at all. {@link StepExportOptions} therefore accepts
 * exactly the default tokens (`MM`, `AP214IS`) as explicit no-ops and
 * refuses anything else with the structured `step-export/invalid-*` codes —
 * the honest decline, never a silently wrong file-unit declaration. The
 * reader canonicalizes to millimetres by construction (the wrapper's units
 * are millimetres everywhere).
 *
 * ## Names, provenance, and the sheet scope
 *
 * Faces are written named as they carry, so an own-file round trip keeps
 * every `feature.face` name exactly (the native suite's pinned headline).
 * A FOREIGN file's faces are named after the read's feature
 * (`<featureId>.face_<i>`); the mirrored `importStep(bytes)` surface passes
 * no feature, so the wrapper's own `step.read` name is the feature — the
 * deterministic default. No parametric history is fabricated: an imported
 * solid is geometry-only BREP marked `origin: "imported-step"` at the data
 * level, answering every kernel operation like a feature-built one.
 *
 * SpringRep's reader scope is SOLIDS: a file whose model holds no solid
 * (shells only) answers the wrapper's no-valid-solid refusal, so — unlike
 * the OCCT twin, which classifies free-standing shells into the imported
 * sheet body kind — there is no sheet class to mark on an import here.
 */

import {
  type ParseFailure,
  type ParseResult,
  fail,
  ok,
} from "@slopcad/cad-core";
import type { KernelSolid } from "@slopcad/cad-kernel";
import type { SpringrepWireError } from "./springrep-commands";

/** Stable failure codes produced when STEP import rejects its input. */
export const STEP_IMPORT_ERROR_CODES = {
  /** Zero-byte input — there is no file to import. */
  empty: "step-import/empty",
  /**
   * Bytes that are not ISO-10303-21 STEP text at all: undecodable bytes, or
   * decodable text missing the `ISO-10303-21;` header.
   */
  malformed: "step-import/malformed",
  /**
   * ISO-10303-21 text the SpringRep reader rejected ("not an ISO-10303-21
   * file at byte N" — parse failure): a truncated data section or
   * syntactically invalid STEP content.
   */
  truncated: "step-import/truncated",
  /**
   * STEP that carried no valid solid — the wrapper's structured
   * `kernel/step-empty` verdict, every rejection reason riding the message
   * verbatim, or its "the file holds no solids" verdict for a file with an
   * empty data section. This importer's scope is solids, so there is
   * nothing to import.
   */
  noSolids: "step-import/no-solids",
  /** The wrapper or wasm answered outside its protocol inside the boundary. */
  kernelFailure: "step-import/kernel-failure",
} as const;

export type StepImportErrorCode =
  (typeof STEP_IMPORT_ERROR_CODES)[keyof typeof STEP_IMPORT_ERROR_CODES];

/** Structured failure describing why STEP import rejected some bytes. */
export interface StepImportError extends ParseFailure {
  readonly code: StepImportErrorCode;
}

/** Stable failure codes produced when STEP export rejects its input. */
export const STEP_EXPORT_ERROR_CODES = {
  /** Zero solids — there is no geometry to export. */
  empty: "step-export/empty",
  /**
   * A unit token the fixed writer does not carry: SpringRep writes
   * millimetres and has no file-unit selection, so only the default `MM`
   * is accepted.
   */
  invalidUnit: "step-export/invalid-unit",
  /**
   * A schema token the fixed writer does not carry: SpringRep writes AP214
   * and has no schema selection, so only the default `AP214IS` is accepted.
   */
  invalidSchema: "step-export/invalid-schema",
  /** The wrapper or wasm answered outside its protocol inside the boundary. */
  kernelFailure: "step-export/kernel-failure",
} as const;

export type StepExportErrorCode =
  (typeof STEP_EXPORT_ERROR_CODES)[keyof typeof STEP_EXPORT_ERROR_CODES];

/** Structured failure describing why STEP export rejected its input. */
export interface StepExportError extends ParseFailure {
  readonly code: StepExportErrorCode;
}

/**
 * The length-unit vocabulary the STEP exchange carries on its wire (the
 * OCCT twin's selectable set). SpringRep's fixed writer accepts exactly
 * ONE of these — the default `MM` — and the settings battery refuses the
 * rest with the structured `step-export/invalid-unit` code.
 */
export const STEP_EXPORT_UNITS = [
  "MM",
  "CM",
  "M",
  "KM",
  "INCH",
  "FT",
  "MI",
  "MIL",
  "UM",
  "UIN",
] as const;

/** A wire-unit token; SpringRep's writer accepts only `MM` (the default). */
export type StepExportUnit = (typeof STEP_EXPORT_UNITS)[number];

/**
 * The FILE_SCHEMA tokens the STEP exchange carries on its wire (the OCCT
 * twin's selectable set). SpringRep's fixed writer accepts exactly ONE —
 * the default `AP214IS` — and refuses the rest with the structured
 * `step-export/invalid-schema` code.
 */
export const STEP_EXPORT_SCHEMAS = ["AP214IS", "AP203", "AP242DIS"] as const;

/** A wire-schema token; SpringRep's writer accepts only `AP214IS`. */
export type StepExportSchema = (typeof STEP_EXPORT_SCHEMAS)[number];

/**
 * Options of the kernel's `exportStep` — the OCCT twin's option surface
 * over the exchange vocabularies. SpringRep's fixed writer honours only
 * the defaults (`MM`, `AP214IS`); the settings battery refuses every
 * other token (see the module doc's units-and-schema section).
 */
export interface StepExportOptions {
  /**
   * The file's declared length unit. SpringRep writes canonical
   * millimetres; `MM` is the only accepted token (the explicit default).
   */
  readonly unit?: StepExportUnit;
  /**
   * The FILE_SCHEMA application protocol. SpringRep writes AP214
   * (`AUTOMOTIVE_DESIGN`); `AP214IS` is the only accepted token (the
   * explicit default).
   */
  readonly schema?: StepExportSchema;
}

/**
 * The product name the exporter writes into the one part it assembles.
 * The wrapper's `step.write` requires a non-empty product name and the
 * mirrored `exportStep(solids, options?)` surface has no name argument
 * (the OCCT twin names products from its own translator), so this constant
 * is the adapter's deterministic choice.
 */
export const SPRINGREP_STEP_PART_NAME = "slopcad";

/**
 * One solid of a successful STEP import, with its data-level provenance —
 * the exact shape the OCCT twin answers: `origin` is the literal marking
 * the geometry as imported. An imported solid is geometry-only BREP — it
 * answers every kernel operation exactly like a feature-built one, and
 * NOTHING behind it carries a feature, a parameter, or construction
 * history. SpringRep's reader scope is solids, so there is no sheet class
 * to mark (see the module doc).
 */
export interface ImportedStepSolid {
  readonly solid: KernelSolid;
  readonly origin: "imported-step";
}

/**
 * The result of importing a STEP file: one provenance-marked solid per
 * valid solid in the file, in file placement order, in canonical
 * millimetres (the wrapper's units — see the module doc).
 */
export interface ImportedStepModel {
  readonly solids: readonly ImportedStepSolid[];
}

function stepImportError(
  code: StepImportErrorCode,
  message: string,
  bytes: Uint8Array,
): StepImportError {
  return { code, message, input: bytes };
}

function stepExportError(
  code: StepExportErrorCode,
  message: string,
): StepExportError {
  return { code, message, input: null };
}

/**
 * Whether `text` opens like a Part 21 file — every ISO-10303-21 file's
 * first bytes are the `ISO-10303-21;` keyword (an optional byte-order mark
 * and whitespace tolerated for the structural gate only; the reader does
 * its own grammar judgement). The OCCT twin's exact gate.
 */
export function opensLikeStep(text: string): boolean {
  return /^\uFEFF?\s*ISO-10303-21\s*;/.test(text);
}

/**
 * The import's structural pre-gates, run BEFORE any wire traffic — the
 * OCCT twin's classification driver over the byte input: empty →
 * `empty`; undecodable bytes or a missing ISO header → `malformed`.
 * Returns the decoded text on success, a leading byte-order mark
 * STRIPPED (the structural gate above tolerates one, but the wrapper's
 * lexer judges byte 0 itself — a BOM-prefixed file must import like its
 * BOM-less twin, not die as `step-import/truncated`). Lenient decoding
 * classifies only: any replacement character in the decoded text —
 * including ones after a valid header — is refused here, so the wrapper
 * never receives string payloads riding on undecodable bytes.
 */
export function classifyStepBytes(
  bytes: Uint8Array,
): ParseResult<string, StepImportError> {
  if (bytes.byteLength === 0) {
    return fail(
      stepImportError(
        STEP_IMPORT_ERROR_CODES.empty,
        "The input is empty (0 bytes); there is no STEP file to import.",
        bytes,
      ),
    );
  }
  const decoded = new TextDecoder("utf-8").decode(bytes);
  if (!opensLikeStep(decoded)) {
    return fail(
      stepImportError(
        STEP_IMPORT_ERROR_CODES.malformed,
        decoded.includes("\uFFFD")
          ? "The input is not decodable text, so it cannot be ISO-10303-21 STEP data."
          : "The input does not open with the ISO-10303-21 header, so it is not a STEP Part 21 file.",
        bytes,
      ),
    );
  }
  if (decoded.includes("\uFFFD")) {
    return fail(
      stepImportError(
        STEP_IMPORT_ERROR_CODES.malformed,
        "The input is not decodable text, so it cannot be ISO-10303-21 STEP data.",
        bytes,
      ),
    );
  }
  return ok(decoded.startsWith("\uFEFF") ? decoded.slice(1) : decoded);
}

/**
 * Maps the wrapper's `step.read` wire failure onto the structured
 * `step-import/*` taxonomy — the classification of SpringRep's own
 * verdicts, message verbatim wherever the verdict is the reader's (the
 * rejection-reason surfacing: a `kernel/step-empty` message carries every
 * `#id: reason` verbatim):
 *
 * - `kernel/step-empty` → `no-solids` (STEP that yielded no valid solid);
 * - `kernel/invalid-input` naming an empty model → `no-solids`; any other
 *   input refusal after the ISO gate passed → `truncated` (ISO text the
 *   reader rejected);
 * - everything else (transport anomalies, numeric failures) →
 *   `kernel-failure`.
 */
export function stepImportErrorFromWire(
  wire: SpringrepWireError,
  bytes: Uint8Array,
): StepImportError {
  if (wire.code === "kernel/step-empty") {
    return stepImportError(
      STEP_IMPORT_ERROR_CODES.noSolids,
      wire.message,
      bytes,
    );
  }
  if (wire.code === "kernel/invalid-input") {
    if (wire.message.includes("the file holds no solids")) {
      return stepImportError(
        STEP_IMPORT_ERROR_CODES.noSolids,
        wire.message,
        bytes,
      );
    }
    return stepImportError(
      STEP_IMPORT_ERROR_CODES.truncated,
      wire.message,
      bytes,
    );
  }
  return stepImportError(
    STEP_IMPORT_ERROR_CODES.kernelFailure,
    `STEP import failed inside the SpringRep boundary: ${wire.message}`,
    bytes,
  );
}

/**
 * Validates the exporter's settings against the fixed writer's accepted
 * set (the explicit defaults) — the structured `step-export/invalid-*`
 * refusals, never a silently wrong file-unit declaration.
 */
export function parseStepExportOptions(
  options: Readonly<StepExportOptions> = {},
): ParseResult<StepExportOptions, StepExportError> {
  const { unit, schema } = options;
  if (unit !== undefined && unit !== "MM") {
    return fail(
      stepExportError(
        STEP_EXPORT_ERROR_CODES.invalidUnit,
        `The export rejected unit "${unit}"; the SpringRep writer is fixed to millimetres ("MM") and carries no unit selection.`,
      ),
    );
  }
  if (schema !== undefined && schema !== "AP214IS") {
    return fail(
      stepExportError(
        STEP_EXPORT_ERROR_CODES.invalidSchema,
        `The export rejected schema "${schema}"; the SpringRep writer is fixed to AP214 ("AP214IS") and carries no schema selection.`,
      ),
    );
  }
  return ok(options);
}
