/**
 * The native format migration framework (Phase 17), built before any future
 * schema change exists so the first real migration lands on proven rails.
 *
 * A {@link NativeFormatMigration} owns ONE version step: it receives the
 * whole persisted document at its `from` version (as revived JSON — plain
 * data, no domain objects) and returns the same document transformed for its
 * `to` version. The framework owns everything else:
 *
 * - {@link planNativeFormatMigrations} validates a registry and composes a
 *   continuous chain from a source version to a target version; a missing
 *   step is a structured `native-migration/no-path` failure that names the
 *   version the chain got stuck on, never a guess or a silent skip.
 * - {@link runNativeFormatMigrations} threads a document through a planned
 *   chain, stamping the top-level `formatVersion` after every step so a
 *   migration transforms content only, never version bookkeeping.
 * - {@link migrateNativeCadDocument} is the front door used by
 *   `parseNativeCadDocument`: a document already at the current version is
 *   the identity (the empty chain — no migration ever runs), a version from
 *   the future is rejected predictably (`native-migration/version-unsupported`,
 *   naming both versions), and an older version must reach the current one
 *   through the registered chain.
 *
 * The registry's real steps are v1→v2 (Phase 36: the embedded sketch
 * payloads' additive vocabulary growth) and v2→v3 (Phase 39: the document
 * substrate's named datum records — see `version.ts`). The synthetic
 * migrations the mechanism tests inject (a v0→v1 test shape and a v1→v2
 * continuation) exist in tests ONLY and are never registered in production
 * code alongside the real steps.
 */

import { type ParseFailure, type ParseResult, fail, ok } from "./result";
import { CAD_NATIVE_FORMAT_VERSION } from "./version";

/** Stable failure codes produced by the migration framework. */
export const NATIVE_MIGRATION_ERROR_CODES = {
  /** The input's format version was missing or not a positive integer. */
  versionInvalid: "native-migration/version-invalid",
  /** The input's format version is newer than the current version. */
  versionUnsupported: "native-migration/version-unsupported",
  /** The registry itself is inconsistent (duplicate or non-advancing steps). */
  registryInvalid: "native-migration/registry-invalid",
  /** No continuous chain of registered migrations reaches the target. */
  noPath: "native-migration/no-path",
  /** A migration returned something that is not a plain JSON object. */
  migrationInvalid: "native-migration/migration-invalid",
  /** A registered migration applied itself and failed. */
  migrationFailed: "native-migration/migration-failed",
} as const;

export type NativeMigrationErrorCode =
  (typeof NATIVE_MIGRATION_ERROR_CODES)[keyof typeof NATIVE_MIGRATION_ERROR_CODES];

/** Structured failure describing why a migration was refused. */
export interface NativeMigrationError extends ParseFailure {
  readonly code: NativeMigrationErrorCode;
}

function migrationError(
  code: NativeMigrationErrorCode,
  message: string,
  input: unknown,
): NativeMigrationError {
  return { code, message, input };
}

/**
 * One registered version step: `migrate` receives the whole persisted
 * document (plain revived JSON at version `from`) and returns it transformed
 * for version `to`. Migrations transform content only — the framework
 * stamps `formatVersion` — and must be pure deterministic functions.
 */
export interface NativeFormatMigration {
  readonly from: number;
  readonly to: number;
  readonly migrate: (
    input: unknown,
  ) => ParseResult<unknown, NativeMigrationError>;
}

/**
 * The production migration registry, ordered or not — planning walks it by
 * version, not position. The v1→v2 step (Phase 36) carries the embedded
 * sketch payloads' vocabulary growth: the step bumps every embedded sketch
 * payload's `formatVersion` from 1 to 2 — in the head document's sketch
 * records, the history base's sketch records, and every `sketch.create`
 * command payload in the transaction log — leaving all other content
 * byte-identical. A payload already stamped 2 (impossible in the wild,
 * tolerated in hand-made files) passes through unchanged.
 *
 * The v2→v3 step (Phase 39) carries the datum records' additive growth.
 * The growth is CONTENT-PRESERVING — v2 content is valid v3 content — so
 * the step is the identity transform: it exists so the version walk has a
 * registered path (the framework stamps the envelope after it), and its
 * documentation is the proof that nothing inside the document needed
 * rewriting (datum payloads carry their own stamp, added with the
 * vocabulary itself; v2 documents never contain one).
 *
 * The v3→v4 step (Phase 50) carries the occurrences' additive growth —
 * the assembly-as-document decision (docs/architecture/
 * adr-assemblies-structure.md). Like the datum step it is
 * CONTENT-PRESERVING — v3 content is valid v4 content, the identity —
 * because the growth is a standalone `occurrences` section plus the
 * `occurrence` id counter, both of which an old reader's unknown-field
 * tolerance would silently drop: the envelope stamp is the gate.
 *
 * The v6→v7 step (Phase 22) carries the command vocabulary's expression
 * payloads. Like its identity predecessors it is CONTENT-PRESERVING — v6
 * content is valid v7 content — because the growth rides fields whose
 * sections are unchanged: parameter expressions already serialize inside
 * the document substrate, and an expression-bearing COMMAND simply cannot
 * occur in a v6 file (the writer that emits it stamps v7). The step exists
 * so the version walk has a registered path; the envelope stamp is the
 * gate that keeps old readers off v7 logs they would replay unfaithfully.
 *
 * The v7→v8 step (Phase 24) carries the command vocabulary's parameter
 * lifecycle growth (`parameter.rename` / `parameter.delete`). It is the
 * identity for the same family of reasons: the growth rides the
 * transaction log only, no envelope section changes shape, and a
 * rename-or-delete COMMAND cannot occur in a v7 file (the writer that
 * emits one stamps v8). The step exists so the version walk has a
 * registered path; the envelope stamp is the gate that keeps v7 readers
 * off v8 logs they would only refuse deep in replay.
 *
 * The v8→v9 step (Phase 60) carries the feature vocabulary's `duplicate`
 * kind (one source input, six parameters, one output body per copy). It is
 * the identity: features serialize as free-form kind strings, no envelope
 * section changes shape, and a `duplicate` COMMAND cannot occur in a v8
 * file (the writer that emits one stamps v9). The step exists so the
 * version walk has a registered path; the envelope stamp is the gate that
 * keeps v8 readers off v9 documents whose duplicate features their
 * executors cannot build.
 *
 * The v9→v10 step (Phase 61, ROADMAP-SIM) carries the simulation spine's
 * additive growth — the `simulations` and `motors` document sections, the
 * `simulation`/`motor` id-generator counters, and the `motor.*` /
 * `simulation.*` command types. It is the identity for the same family of
 * reasons as the configurations step (v5→v6): the growth is standalone
 * additive sections plus log-only command types, so v9 content is valid
 * v10 content, and a new-section record or new-type COMMAND cannot occur
 * in a v9 file (the writer that emits one stamps v10). The step exists so
 * the version walk has a registered path; the envelope stamp is the gate
 * that keeps v9 readers off v10 documents whose simulation intent and
 * motor specs their substrates would silently drop.
 *
 * The v10→v11 step (Phase 70b, ROADMAP-SIM — the finale) carries the
 * optimization studies' additive growth — the `studies` document section
 * (SimStudy rows), the `study` id-generator counter, and the `study.*`
 * command types. It is the identity for the same family of reasons as the
 * simulation step: the growth is a standalone additive section plus
 * log-only command types, so v10 content is valid v11 content, and a
 * studies record or new-type COMMAND cannot occur in a v10 file (the
 * writer that emits one stamps v11). The step exists so the version walk
 * has a registered path; the envelope stamp is the gate that keeps v10
 * readers off v11 documents whose optimization intent their substrates
 * would silently drop.
 *
 * The v11→v12 step carries the assembly-and-sketch lifecycle command
 * growth — `sketch.update`/`sketch.delete`, `occurrence.*`, `mate.*`, and
 * `joint.*` command types. It is the identity for the same family of
 * reasons as the parameter-lifecycle step (v7→v8): the growth rides the
 * transaction log only, no envelope section changes shape, and a
 * new-type COMMAND cannot occur in a v11 file (the writer that emits one
 * stamps v12). The step exists so the version walk has a registered
 * path; the envelope stamp is the gate that keeps v11 readers off v12
 * logs they would refuse deep in replay at `command/type-unknown`.
 */
export const NATIVE_FORMAT_MIGRATIONS: readonly NativeFormatMigration[] =
  Object.freeze([
    {
      from: 1,
      to: 2,
      migrate: migrateV1ToV2,
    },
    {
      from: 2,
      to: 3,
      migrate: migrateV2ToV3,
    },
    {
      from: 3,
      to: 4,
      migrate: migrateV3ToV4,
    },
    {
      from: 4,
      to: 5,
      migrate: migrateV4ToV5,
    },
    {
      from: 5,
      to: 6,
      migrate: migrateV5ToV6,
    },
    {
      from: 6,
      to: 7,
      migrate: migrateV6ToV7,
    },
    {
      from: 7,
      to: 8,
      migrate: migrateV7ToV8,
    },
    {
      from: 8,
      to: 9,
      migrate: migrateV8ToV9,
    },
    {
      from: 9,
      to: 10,
      migrate: migrateV9ToV10,
    },
    {
      from: 10,
      to: 11,
      migrate: migrateV10ToV11,
    },
    {
      from: 11,
      to: 12,
      migrate: migrateV11ToV12,
    },
  ]);

/**
 * The v9→v10 content transform (the framework stamps `formatVersion`):
 * the identity — the simulation-spine growth (the `simulations` and
 * `motors` sections, their id-generator counters, the `motor.*` and
 * `simulation.*` command types) is additive, so v9 content is already
 * valid v10 content and nothing inside the document is rewritten.
 */
function migrateV9ToV10(
  input: unknown,
): ParseResult<unknown, NativeMigrationError> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.migrationFailed,
        "The v9→v10 migration needs a plain native document object.",
        input,
      ),
    );
  }
  return ok(input);
}

/**
 * The v11→v12 content transform (the framework stamps `formatVersion`):
 * the identity — the assembly-and-sketch command growth rides the
 * transaction log only, so v11 content is already valid v12 content and
 * nothing inside the document is rewritten.
 */
function migrateV11ToV12(
  input: unknown,
): ParseResult<unknown, NativeMigrationError> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.migrationFailed,
        "The v11→v12 migration needs a plain native document object.",
        input,
      ),
    );
  }
  return ok(input);
}

/**
 * The v10→v11 content transform (the framework stamps `formatVersion`):
 * the identity — the studies growth (the `studies` section, the `study`
 * id-generator counter, the `study.*` command types) is additive, so v10
 * content is already valid v11 content and nothing inside the document is
 * rewritten.
 */
function migrateV10ToV11(
  input: unknown,
): ParseResult<unknown, NativeMigrationError> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.migrationFailed,
        "The v10→v11 migration needs a plain native document object.",
        input,
      ),
    );
  }
  return ok(input);
}

/**
 * The v6→v7 content transform (the framework stamps `formatVersion`):
 * the identity — the expression-payload growth rides vocabulary fields
 * whose sections are unchanged, so v6 content is already valid v7 content
 * and nothing inside the document is rewritten.
 */
function migrateV6ToV7(
  input: unknown,
): ParseResult<unknown, NativeMigrationError> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.migrationFailed,
        "The v6→v7 migration needs a plain native document object.",
        input,
      ),
    );
  }
  return ok(input);
}

/**
 * The v7→v8 content transform (the framework stamps `formatVersion`):
 * the identity — the parameter-lifecycle growth rides the transaction log
 * only, so v7 content is already valid v8 content and nothing inside the
 * document is rewritten.
 */
function migrateV7ToV8(
  input: unknown,
): ParseResult<unknown, NativeMigrationError> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.migrationFailed,
        "The v7→v8 migration needs a plain native document object.",
        input,
      ),
    );
  }
  return ok(input);
}

/**
 * The v8→v9 content transform (the framework stamps `formatVersion`):
 * the identity — the duplicate-kind growth rides free-form feature kind
 * strings only, so v8 content is already valid v9 content and nothing
 * inside the document is rewritten.
 */
function migrateV8ToV9(
  input: unknown,
): ParseResult<unknown, NativeMigrationError> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.migrationFailed,
        "The v8→v9 migration needs a plain native document object.",
        input,
      ),
    );
  }
  return ok(input);
}

/**
 * The v5→v6 content transform (the framework stamps `formatVersion`):
 * the identity — the configuration growth is additive, so v5 content is
 * already valid v6 content and nothing inside the document is rewritten.
 */
function migrateV5ToV6(
  input: unknown,
): ParseResult<unknown, NativeMigrationError> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.migrationFailed,
        "The v5→v6 migration needs a plain native document object.",
        input,
      ),
    );
  }
  return ok(input);
}

/**
 * The v4→v5 content transform (the framework stamps `formatVersion`):
 * the identity — the mate/joint growth is additive, so v4 content is
 * already valid v5 content and nothing inside the document is rewritten.
 */
function migrateV4ToV5(
  input: unknown,
): ParseResult<unknown, NativeMigrationError> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.migrationFailed,
        "The v4→v5 migration needs a plain native document object.",
        input,
      ),
    );
  }
  return ok(input);
}

/**
 * The v3→v4 content transform (the framework stamps `formatVersion`):
 * the identity — the occurrence growth is additive, so v3 content is
 * already valid v4 content and nothing inside the document is rewritten.
 */
function migrateV3ToV4(
  input: unknown,
): ParseResult<unknown, NativeMigrationError> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.migrationFailed,
        "The v3→v4 migration needs a plain native document object.",
        input,
      ),
    );
  }
  return ok(input);
}

/**
 * The v2→v3 content transform (the framework stamps `formatVersion`):
 * the identity — the datum growth is additive, so v2 content is already
 * valid v3 content and nothing inside the document is rewritten.
 */
function migrateV2ToV3(
  input: unknown,
): ParseResult<unknown, NativeMigrationError> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.migrationFailed,
        "The v2→v3 migration needs a plain native document object.",
        input,
      ),
    );
  }
  return ok(input);
}

/** Bumps one embedded sketch payload's stamp from 1 to 2 (v1→v2 step). */
function migrateSketchPayload(payload: unknown): unknown {
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return payload;
  }
  const record = payload as Record<string, unknown>;
  if (record.formatVersion !== 1) return payload;
  return { ...record, formatVersion: 2 };
}

/** Rewrites one document section's sketch records (head or history base). */
function migrateDocumentSketches(section: unknown): unknown {
  if (
    typeof section !== "object" ||
    section === null ||
    Array.isArray(section)
  ) {
    return section;
  }
  const record = section as Record<string, unknown>;
  if (!Array.isArray(record.sketches)) return section;
  return {
    ...record,
    sketches: record.sketches.map((entry: unknown) =>
      typeof entry === "object" && entry !== null && !Array.isArray(entry)
        ? {
            ...(entry as Record<string, unknown>),
            sketch: migrateSketchPayload(
              (entry as Record<string, unknown>).sketch,
            ),
          }
        : entry,
    ),
  };
}

/** Rewrites one serialized transaction's `sketch.create` payloads. */
function migrateTransaction(transaction: unknown): unknown {
  if (
    typeof transaction !== "object" ||
    transaction === null ||
    Array.isArray(transaction)
  ) {
    return transaction;
  }
  const record = transaction as Record<string, unknown>;
  if (!Array.isArray(record.commands)) return transaction;
  return {
    ...record,
    commands: record.commands.map((command: unknown) =>
      typeof command === "object" &&
      command !== null &&
      !Array.isArray(command) &&
      (command as Record<string, unknown>).type === "sketch.create"
        ? {
            ...(command as Record<string, unknown>),
            sketch: migrateSketchPayload(
              (command as Record<string, unknown>).sketch,
            ),
          }
        : command,
    ),
  };
}

/** The v1→v2 content transform (the framework stamps `formatVersion`). */
function migrateV1ToV2(
  input: unknown,
): ParseResult<unknown, NativeMigrationError> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.migrationFailed,
        "The v1→v2 migration needs a plain native document object.",
        input,
      ),
    );
  }
  const record = input as Record<string, unknown>;
  const migrated: Record<string, unknown> = {
    ...record,
    document: migrateDocumentSketches(record.document),
  };
  if (
    typeof record.history === "object" &&
    record.history !== null &&
    !Array.isArray(record.history)
  ) {
    const history = record.history as Record<string, unknown>;
    migrated.history = {
      ...history,
      base: migrateDocumentSketches(history.base),
      transactions: Array.isArray(history.transactions)
        ? history.transactions.map(migrateTransaction)
        : history.transactions,
    };
  }
  return ok(migrated);
}

function isPlainRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

function isNonNegativeInteger(input: unknown): input is number {
  return typeof input === "number" && Number.isInteger(input) && input >= 0;
}

function isPositiveInteger(input: unknown): input is number {
  return typeof input === "number" && Number.isInteger(input) && input >= 1;
}

/**
 * Reads a document's top-level `formatVersion`, or null when it is not a
 * plain object carrying an integer version. Version 0 is readable: it is
 * pre-history — no released version, but a legal migration source, which is
 * exactly the shape the framework's mechanism tests exercise (a synthetic
 * v0→v1 step that exists in tests only).
 */
export function readNativeFormatVersion(input: unknown): number | null {
  if (!isPlainRecord(input)) return null;
  return isNonNegativeInteger(input.formatVersion) ? input.formatVersion : null;
}

/**
 * Plans the continuous migration chain that carries a document from `from`
 * to `to` through the given registry, or fails structurally. An empty chain
 * (`from === to`) is success — the identity. A registry with duplicate
 * `from` versions or a step that does not advance (`to <= from`) is rejected
 * with `native-migration/registry-invalid`; a gap the chain cannot cross is
 * rejected with `native-migration/no-path`, naming the version the walk
 * stuck at and the registered steps.
 */
export function planNativeFormatMigrations(
  from: number,
  to: number,
  registry: readonly NativeFormatMigration[],
): ParseResult<readonly NativeFormatMigration[], NativeMigrationError> {
  if (!isNonNegativeInteger(from) || !isPositiveInteger(to)) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.versionInvalid,
        `Migration planning needs a non-negative integer source and a positive integer target, received from ${String(from)} to ${String(to)}.`,
        { from, to },
      ),
    );
  }
  const byFrom = new Map<number, NativeFormatMigration>();
  for (const migration of registry) {
    if (
      !isNonNegativeInteger(migration.from) ||
      !isPositiveInteger(migration.to) ||
      migration.to <= migration.from
    ) {
      return fail(
        migrationError(
          NATIVE_MIGRATION_ERROR_CODES.registryInvalid,
          `A migration must advance from a non-negative integer version to a strictly greater positive one; the entry ${String(migration.from)} → ${String(migration.to)} does not.`,
          migration,
        ),
      );
    }
    if (byFrom.has(migration.from)) {
      return fail(
        migrationError(
          NATIVE_MIGRATION_ERROR_CODES.registryInvalid,
          `The registry carries more than one migration from version ${String(migration.from)}; a version has exactly one outgoing step.`,
          registry,
        ),
      );
    }
    byFrom.set(migration.from, migration);
  }
  const chain: NativeFormatMigration[] = [];
  let current = from;
  while (current !== to) {
    const step = byFrom.get(current);
    if (step === undefined) {
      const registered = registry
        .map((entry) => `${String(entry.from)}→${String(entry.to)}`)
        .join(", ");
      return fail(
        migrationError(
          NATIVE_MIGRATION_ERROR_CODES.noPath,
          `No registered migration starts at version ${String(current)} (registered steps: ${registered.length > 0 ? registered : "none"}), so version ${String(from)} cannot reach ${String(to)}.`,
          { from, to, stuckAt: current },
        ),
      );
    }
    chain.push(step);
    current = step.to;
  }
  return ok(Object.freeze(chain));
}

/**
 * Threads a document through a planned chain: each migration transforms the
 * content, then the framework stamps the top-level `formatVersion` with the
 * step's `to` version. A migration that fails propagates its structured
 * error; one that returns a non-plain-object is rejected with
 * `native-migration/migration-invalid` (a versioned document is always a
 * plain JSON object). The empty chain is the identity — the input is
 * returned untouched.
 */
export function runNativeFormatMigrations(
  input: unknown,
  chain: readonly NativeFormatMigration[],
): ParseResult<unknown, NativeMigrationError> {
  let current = input;
  for (const migration of chain) {
    const migrated = migration.migrate(current);
    if (!migrated.ok) return migrated;
    if (!isPlainRecord(migrated.value)) {
      return fail(
        migrationError(
          NATIVE_MIGRATION_ERROR_CODES.migrationInvalid,
          `The migration ${String(migration.from)} → ${String(migration.to)} returned a non-object; a migrated document must stay a plain JSON object.`,
          migrated.value,
        ),
      );
    }
    current = { ...migrated.value, formatVersion: migration.to };
  }
  return ok(current);
}

/**
 * Migrates untrusted input to the current native format version. A document
 * already at the current version is returned untouched (the empty chain —
 * the no-op identity); an older version is planned and run through
 * {@link NATIVE_FORMAT_MIGRATIONS}; a newer version is rejected predictably
 * with `native-migration/version-unsupported`, naming both the document's
 * version and the current one; an unreadable version is
 * `native-migration/version-invalid`.
 */
export function migrateNativeCadDocument(
  input: unknown,
): ParseResult<unknown, NativeMigrationError> {
  const version = readNativeFormatVersion(input);
  if (version === null) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.versionInvalid,
        "A native document must be a plain object carrying an integer formatVersion.",
        input,
      ),
    );
  }
  if (version === CAD_NATIVE_FORMAT_VERSION) return ok(input);
  if (version > CAD_NATIVE_FORMAT_VERSION) {
    return fail(
      migrationError(
        NATIVE_MIGRATION_ERROR_CODES.versionUnsupported,
        `A native document carries formatVersion ${String(version)}, newer than the supported version ${String(CAD_NATIVE_FORMAT_VERSION)}; future versions are rejected predictably rather than misread.`,
        version,
      ),
    );
  }
  const chain = planNativeFormatMigrations(
    version,
    CAD_NATIVE_FORMAT_VERSION,
    NATIVE_FORMAT_MIGRATIONS,
  );
  if (!chain.ok) return chain;
  return runNativeFormatMigrations(input, chain.value);
}
