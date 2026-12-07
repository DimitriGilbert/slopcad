/**
 * The workbench engine's Phase 57 configuration switch: the ACTIVE
 * configuration session state, the apply/create/delete actions with their
 * anchor-refs (the configAnchorRef triad moves ATOMICALLY with the
 * actions — the honest-marker effect and every baseline read/write stay in
 * this one module), the parameter-table CSV import/export, the machine
 * surface JSON, and the action notice. Extracted verbatim from
 * `../workbench-engine.tsx` (Carve Batch 3).
 *
 * Composition law: the hook composes at the configuration cluster's exact
 * original position — after the session boot and the inspection readouts,
 * before the mode wrapper — so its honest-marker effect stays the engine's
 * LAST effect, behind the session boot's boot → sync → dispatch →
 * projection → ResizeObserver run (see the hook-order pinning note in
 * `../workbench-engine.tsx`). The apply/create/delete actions read the
 * store's LIVE `getDocument()` getter where they always did (the React
 * document snapshot is one commit stale inside the very event that applied
 * a transaction).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyDocumentConfiguration,
  equalQuantity,
  overridesFromCsvRows,
  parseParameterTableCsv,
  serializeParameterTableCsv,
  type AnyDimensionalValue,
  type CadCommand,
  type ConfigurationId,
} from "@slopcad/cad-core";
import type {
  BodyId,
  CadDocument,
  FeatureId,
  useCadDocument,
  useCadStore,
} from "@slopcad/cad-react";

/** The parameters the configuration switch reads. */
export interface WorkbenchConfigurationsParams {
  /** The document surface (the transactions and the document snapshot). */
  readonly documentApi: ReturnType<typeof useCadDocument>;
  /** The store (the LIVE getter the anchors re-attach through). */
  readonly store: ReturnType<typeof useCadStore>;
  /** The live document snapshot (the honest-marker effect's trigger). */
  readonly workbenchDocument: CadDocument;
  /** The regeneration loop's raw suppression dispatch (the apply path). */
  readonly setSuppressed: (next: ReadonlySet<FeatureId>) => void;
}

/** The configuration switch's surface (the engine members this slice owns). */
export interface WorkbenchConfigurations {
  /** The active configuration row's id, or `null` for the base document. */
  readonly activeConfigurationId: ConfigurationId | null;
  /** The last configuration action's structured refusal, surfaced verbatim. */
  readonly configurationNotice: string | null;
  /** Applies a configuration row (`null` returns to the base document). */
  readonly applyConfiguration: (id: ConfigurationId | null) => void;
  /** Creates a row capturing the current parameter values as overrides. */
  readonly createConfiguration: (name: string) => void;
  /** Deletes a configuration row by id. */
  readonly deleteConfiguration: (id: ConfigurationId) => void;
  /** The deterministic parameter-table CSV of the current document. */
  readonly exportParameterTableCsv: () => string;
  /** Imports CSV text as parameter-table edits (one transaction). */
  readonly importParameterTableCsv: (text: string) => void;
  /** The configurations machine surface, canonical JSON. */
  readonly configurationsJson: string;
}

/**
 * Runs the Phase 57 configuration switch. Invoked at the configuration
 * cluster's exact original position — see the module doc and the
 * hook-order pinning note in `../workbench-engine.tsx`.
 */
export function useWorkbenchConfigurations({
  documentApi,
  store,
  workbenchDocument,
  setSuppressed,
}: WorkbenchConfigurationsParams): WorkbenchConfigurations {
  // The ACTIVE configuration is session state (ADR: derived data, never
  // persisted): applying a row commits the effective values as ordinary
  // transactions, so the diff/stale machinery re-derives the affected set
  // with no new invalidation path. The BASE values a row's overrides
  // displaced (and the bodies a row hid) are tracked so switching back — or
  // to another row — restores them; the rows themselves stay the only
  // persisted deltas.
  //
  // The review fix (the stale side-state): the tracked baseline describes
  // ONE document — the exact state the apply produced. Any later commit (a
  // manual edit, an undo, a redo) produces a different document and
  // falsifies it, so the baseline is trusted only while the anchor document
  // below is still the live one; a diverged apply re-derives everything
  // from the LIVE document (current parameter values, current body
  // visibility) and never force-restores the past over the user's edits —
  // the apply switches forward from what the user sees now.
  const [activeConfigurationId, setActiveConfigurationId] =
    useState<ConfigurationId | null>(null);
  const [configurationNotice, setConfigurationNotice] = useState<string | null>(
    null,
  );
  // The anchor: the exact document identity the last trusted apply
  // produced, or `null` when no trusted baseline exists.
  const configAnchorRef = useRef<CadDocument | null>(null);
  const baseValuesRef = useRef<ReadonlyMap<string, AnyDimensionalValue>>(
    new Map(),
  );
  const configHiddenBodiesRef = useRef<ReadonlySet<BodyId>>(new Set());

  // The honest active marker: the moment the live document is no longer the
  // state the apply produced, the marker would lie — an undo reverted the
  // row's values, a manual edit moved past them — so it resets, and the
  // baseline with it. The threaded derivation loop above re-runs on exactly
  // this document-identity change; this companion effect rides the same
  // trigger (every move away from the applied state, whatever produced it).
  useEffect(() => {
    if (activeConfigurationId === null) return;
    if (configAnchorRef.current === workbenchDocument) return;
    configAnchorRef.current = null;
    baseValuesRef.current = new Map();
    configHiddenBodiesRef.current = new Set();
    setActiveConfigurationId(null);
  }, [workbenchDocument, activeConfigurationId]);

  const applyConfiguration = useCallback(
    (id: ConfigurationId | null): void => {
      const document = documentApi.document;
      const evaluated =
        id === null
          ? null
          : applyDocumentConfiguration(document, document.configurations, id);
      if (id !== null && !evaluated?.ok) {
        setConfigurationNotice(
          evaluated && !evaluated.ok
            ? `${evaluated.error.code}: ${evaluated.error.message}`
            : `No configuration ${String(id)} exists.`,
        );
        return;
      }
      const effective = evaluated?.ok === true ? evaluated.value : null;
      const overrides = new Map(
        (effective === null
          ? []
          : (document.configurations.find(
              (configuration) => configuration.id === id,
            )?.parameterOverrides ?? [])
        ).map((override) => [override.parameterId, override.value]),
      );
      // A baseline is only true for the document it was captured on (the
      // anchor). After any divergence the live values ARE the baseline.
      const baselineStale = configAnchorRef.current !== document;
      const previousBase = baselineStale
        ? new Map<string, AnyDimensionalValue>()
        : baseValuesRef.current;
      const nextBase = new Map(previousBase);
      const commands: CadCommand[] = [];
      for (const parameter of document.parameters.parameters) {
        const overrideValue = overrides.get(parameter.id);
        const baseValue = previousBase.get(parameter.id) ?? parameter.value;
        const desiredValue = overrideValue ?? baseValue;
        if (!equalQuantity(desiredValue, parameter.value)) {
          commands.push({
            type: "parameter.set",
            id: parameter.id,
            value: desiredValue,
          });
        }
        if (overrideValue !== undefined && !previousBase.has(parameter.id)) {
          nextBase.set(parameter.id, parameter.value);
        }
      }
      const previousHidden = baselineStale
        ? new Set<BodyId>()
        : configHiddenBodiesRef.current;
      const nextHidden: ReadonlySet<BodyId> = new Set(
        effective?.hiddenBodies ?? [],
      );
      for (const bodyId of previousHidden) {
        if (!nextHidden.has(bodyId)) {
          commands.push({ type: "body.update", id: bodyId, visible: true });
        }
      }
      for (const bodyId of nextHidden) {
        if (!previousHidden.has(bodyId)) {
          commands.push({ type: "body.update", id: bodyId, visible: false });
        }
      }
      if (commands.length > 0) {
        const commit = documentApi.applyTransaction({ commands });
        if (!commit.ok) {
          setConfigurationNotice(
            `${commit.error.code}: ${commit.error.message}`,
          );
          return;
        }
      }
      // The store's LIVE getter: the hook snapshot is one commit stale
      // inside this very event, and the anchor must name the document the
      // apply just produced (or, for a no-command apply, the unchanged one).
      configAnchorRef.current = store.getDocument();
      baseValuesRef.current = nextBase;
      configHiddenBodiesRef.current = nextHidden;
      setSuppressed(new Set(effective?.suppressedFeatures ?? []));
      setActiveConfigurationId(id);
      setConfigurationNotice(null);
    },
    [documentApi, store, setSuppressed],
  );

  // Creating a row captures the CURRENT parameter values as its overrides —
  // the authored-now state becomes the named row; suppression and hidden
  // bodies start empty and stay empty until a later edit carries them.
  const createConfiguration = useCallback(
    (name: string): void => {
      const document = documentApi.document;
      const committed = documentApi.applyTransaction({
        commands: [
          {
            type: "configuration.create",
            name,
            parameterOverrides: document.parameters.parameters.map(
              (parameter) => ({
                parameterId: parameter.id,
                value: parameter.value,
              }),
            ),
          },
        ],
      });
      if (!committed.ok) {
        setConfigurationNotice(
          `${committed.error.code}: ${committed.error.message}`,
        );
        return;
      }
      // A row-manifest edit is not a move away from the applied state (the
      // capture reads the current values; nothing applied changes), so
      // re-anchor instead of letting the honest-marker effect misread this
      // commit as divergence.
      configAnchorRef.current = store.getDocument();
      setConfigurationNotice(null);
    },
    [documentApi, store],
  );

  const deleteConfiguration = useCallback(
    (id: ConfigurationId): void => {
      const committed = documentApi.applyTransaction({
        commands: [{ type: "configuration.delete", id }],
      });
      if (!committed.ok) {
        setConfigurationNotice(
          `${committed.error.code}: ${committed.error.message}`,
        );
        return;
      }
      if (activeConfigurationId === id) {
        // The active row's applied state is deliberately dropped here (the
        // base document takes over visually through the user's own action);
        // its baseline goes with it — no stale side-state survives.
        configAnchorRef.current = null;
        baseValuesRef.current = new Map();
        configHiddenBodiesRef.current = new Set();
        setSuppressed(new Set());
        setActiveConfigurationId(null);
      } else {
        // An INACTIVE row's manifest edit is not a move away from the
        // applied state: re-anchor (same reasoning as the create path).
        configAnchorRef.current = store.getDocument();
      }
      setConfigurationNotice(null);
    },
    [documentApi, store, activeConfigurationId, setSuppressed],
  );

  // The CSV parameter table: export is the domain's deterministic bytes;
  // import parses rows, matches them by name, and commits each matched
  // parameter as an ordinary parameter.set (one transaction).
  const exportParameterTableCsv = useCallback((): string => {
    const csv = serializeParameterTableCsv(documentApi.document);
    return csv;
  }, [documentApi]);

  const importParameterTableCsv = useCallback(
    (text: string): void => {
      const document = documentApi.document;
      const rows = parseParameterTableCsv(text);
      if (!rows.ok) {
        setConfigurationNotice(`${rows.error.code}: ${rows.error.message}`);
        return;
      }
      const overrides = overridesFromCsvRows(document.parameters, rows.value);
      if (!overrides.ok) {
        setConfigurationNotice(
          `${overrides.error.code}: ${overrides.error.message}`,
        );
        return;
      }
      const commit = documentApi.applyTransaction({
        commands: overrides.value.map((override): CadCommand => ({
          type: "parameter.set",
          id: override.parameterId,
          value: override.value,
        })),
      });
      if (!commit.ok) {
        setConfigurationNotice(`${commit.error.code}: ${commit.error.message}`);
        return;
      }
      setConfigurationNotice(null);
    },
    [documentApi],
  );

  // The configurations machine surface: every row with its delta counts and
  // the active id, canonical JSON — additive; the e2e battery asserts
  // presence and identity without reading pixels (the datums discipline).
  const configurationsJson = useMemo(
    () =>
      JSON.stringify({
        active: activeConfigurationId,
        rows: documentApi.document.configurations.map((configuration) => ({
          id: configuration.id,
          name: configuration.name,
          overrides: configuration.parameterOverrides.length,
          suppressed: configuration.suppressedFeatures.length,
          hidden: configuration.hiddenBodies.length,
        })),
      }),
    [documentApi.document, activeConfigurationId],
  );

  return {
    activeConfigurationId,
    configurationNotice,
    applyConfiguration,
    createConfiguration,
    deleteConfiguration,
    exportParameterTableCsv,
    importParameterTableCsv,
    configurationsJson,
  };
}
