/**
 * The complete workbench's import machinery (Carve Batch 6), as ONE hook:
 * the import-side body state (pending, error, structured outcome, the
 * adopted preview), the OCCT worker session and its teardown effect,
 * `bootOcctWorker`, the preview adoption, every per-format adapter, and
 * the `importFiles` router — carved verbatim from the workbench page,
 * which calls this exactly where the state and callback blocks used to
 * sit (the block's internal hook order is preserved).
 *
 * ## The deep-import rule (the /io fixture's documented rule)
 *
 * The `@slopcad/cad-io/*` specifiers below stay DEEP, deliberately: the
 * cad-io index also re-exports the Node-targeted 3MF importer
 * (`node:zlib`), and an index import would pull that module into the
 * browser bundle. The export-side deep specifiers live in the sibling
 * `./use-complete-exports` under the same rule; nothing imports the
 * index.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { importObj } from "@slopcad/cad-io/obj-import";
import type { ImportedObjMesh } from "@slopcad/cad-io/obj-import";
import { importStl } from "@slopcad/cad-io/stl-import";
import type { ImportedStlMesh } from "@slopcad/cad-io/stl-import";
import type { ImportedThreeMfMesh } from "@slopcad/cad-io/three-mf-import";
import { formatBoundsExtents } from "@slopcad/cad-core";
import { bootWorkerChannel, WorkerRequestFailure } from "@slopcad/cad-kernel";
import type { WorkerClient } from "@slopcad/cad-kernel";
import type { CadImportOutcome } from "@slopcad/ui/components/cad/cad-io-dialog";
import type { ThreeMfImportResponse } from "../../io-fixture/io-protocol";
import type { ImportTsxResponse } from "../../io-fixture/import-tsx-endpoint";
import type { CadImportPreview } from "../complete-workbench-types";
import type { WorkbenchEngine } from "../workbench-engine";

import { parseNativeTextToSession } from "../../cad-projects/native-document-bridge";
import {
  buildImportedMeshState,
  type ImportedMeshState,
} from "../../io-fixture/io-mesh";
import {
  buildImportedStepState,
  importStepBytesOverWorker,
  type ImportedStepState,
} from "../../io-fixture/io-step";
import {
  buildImportedBrepState,
  importBrepBytesOverWorker,
  type ImportedBrepState,
} from "../../io-fixture/io-brep";
import {
  importIgesBytes,
  type ImportedIgesState,
} from "../../io-fixture/io-iges";

/** The union of every adapter's successful-import state. */
type ImportedState =
  ImportedMeshState | ImportedStepState | ImportedBrepState | ImportedIgesState;

/** The lazily-booted OCCT worker session behind STEP and BREP imports. */
interface OcctWorkerSession {
  readonly dispose: () => void;
  readonly client: WorkerClient;
}

/** What {@link useCompleteImports} returns: the import side of the IO surface. */
export interface CompleteImportsApi {
  /** Whether an import is running (a server or worker exchange). */
  readonly importPending: boolean;
  /** The import error text ("" when none). */
  readonly importError: string;
  /** The latest import's structured outcome, or `null`. */
  readonly importOutcome: CadImportOutcome | null;
  /** The adopted import preview, or `null`. */
  readonly preview: CadImportPreview | null;
  /**
   * The import error writer — exposed because the sibling
   * `useCompleteExports` assembly re-enters it: a held 3MF export's
   * round-trip import can reject after the promise returns.
   */
  readonly setImportError: Dispatch<SetStateAction<string>>;
  /**
   * The preview writer — exposed for the assembly's `onClearPreview`
   * (the viewport's one-click way back from the imported projection).
   */
  readonly setPreview: Dispatch<SetStateAction<CadImportPreview | null>>;
  /**
   * The outcome writer — cleared alongside the preview by the assembly's
   * `onClearPreview`.
   */
  readonly setImportOutcome: Dispatch<SetStateAction<CadImportOutcome | null>>;
  /** Imports STL bytes fully in the browser. */
  readonly importStlBytes: (bytes: Uint8Array) => void;
  /** Imports 3MF bytes through the app's server route. */
  readonly import3MfBytes: (bytes: Uint8Array) => Promise<void>;
  /**
   * Imports one TSX model source through the app server's canonical
   * loader and applies the parsed session to the engine.
   */
  readonly importTsxSource: (
    engine: WorkbenchEngine,
    source: string,
  ) => Promise<void>;
  /** Routes one imported file by its extension (the /io fixture's rule). */
  readonly importFiles: (
    files: readonly File[],
    engine: WorkbenchEngine,
  ) => void;
}

/** The import machinery behind the complete workbench's IO surface. */
export function useCompleteImports(): CompleteImportsApi {
  // The import side's body state: the pending flag (a server or worker
  // exchange is running), the shared error surface, the latest structured
  // outcome, and the adopted preview.
  const [importPending, setImportPending] = useState(false);
  const [importError, setImportError] = useState("");
  const [importOutcome, setImportOutcome] = useState<CadImportOutcome | null>(
    null,
  );
  const [preview, setPreview] = useState<CadImportPreview | null>(null);
  const occtWorkerRef = useRef<OcctWorkerSession | null>(null);

  useEffect(() => {
    return () => {
      // The lazily-booted OCCT worker dies with the page.
      occtWorkerRef.current?.dispose();
      occtWorkerRef.current = null;
    };
  }, []);

  /**
   * Boots the OCCT worker on the FIRST STEP or BREP exchange — the ~22 MB
   * kernel is not paid by pages that never use it — and reuses it after.
   * The pin is DELIBERATE and capability-driven, not a default claim: the
   * workbench's session kernel is the SpringRep default, but the exchange
   * surface serves STEP AND BREP, and OpenCascade `.brep` exists only on
   * OCCT (SpringRep is STEP-only). The worker entry buffers requests that
   * race its WASM boot, so no readiness handshake is needed. The
   * crash-settling boot (Phase 35 hardening) settles in-flight requests
   * if the thread ever dies; a crashed channel is forgotten so the next
   * exchange boots a fresh worker, and the failure surfaces through the
   * import error state.
   */
  const bootOcctWorker = useCallback((): WorkerClient => {
    const existing = occtWorkerRef.current;
    if (existing !== null) return existing.client;
    const boot = bootWorkerChannel(
      new Worker(
        new URL("../../worker-fixture/occt-worker-entry.ts", import.meta.url),
        {
          type: "module",
        },
      ),
      (failure) => {
        if (occtWorkerRef.current === session) occtWorkerRef.current = null;
        setImportError(
          `worker channel failed (${failure.kind}): ${failure.message}`,
        );
      },
    );
    const session: OcctWorkerSession = {
      dispose: () => boot.dispose(),
      client: boot.client,
    };
    occtWorkerRef.current = session;
    return session.client;
  }, []);

  const adoptPreview = useCallback(
    (source: string, detailJson: string, state: ImportedState): void => {
      setImportError("");
      setImportOutcome({
        detail: detailJson,
        extents: formatBoundsExtents(state.bounds),
        formatId: source,
        triangles: state.triangles,
        volume: `${state.volume.toFixed(3)} mm³`,
      });
      setPreview({
        detailJson,
        projection: state.projection,
        source,
        triangles: state.triangles,
        volumeText: state.volume.toFixed(3),
      });
    },
    [],
  );

  const importStlBytes = useCallback(
    (bytes: Uint8Array): void => {
      const result = importStl(bytes);
      if (!result.ok) {
        setImportError(`${result.error.code}: ${result.error.message}`);
        return;
      }
      const mesh: ImportedStlMesh = result.value;
      adoptPreview(
        "stl",
        JSON.stringify({ flavor: mesh.flavor }),
        buildImportedMeshState(mesh.tessellation),
      );
    },
    [adoptPreview],
  );

  const import3MfBytes = useCallback(
    async (bytes: Uint8Array): Promise<void> => {
      setImportPending(true);
      try {
        const response = await fetch("/api/io/import-3mf", {
          body: new Uint8Array(bytes),
          method: "POST",
        });
        const payload = (await response.json()) as ThreeMfImportResponse;
        if (!payload.ok) {
          setImportError(`${payload.code}: ${payload.message}`);
          return;
        }
        const mesh: ImportedThreeMfMesh = {
          metadata: payload.metadata,
          tessellation: {
            indices: payload.indices,
            positions: payload.positions,
          },
          units: payload.units,
        };
        adoptPreview(
          "3mf",
          JSON.stringify({ units: mesh.units, title: mesh.metadata.title }),
          buildImportedMeshState(mesh.tessellation),
        );
      } catch (error) {
        setImportError(error instanceof Error ? error.message : String(error));
      } finally {
        setImportPending(false);
      }
    },
    [adoptPreview],
  );

  /** OBJ imports in the browser (the Phase 56 browser-safe adapter). */
  const importObjBytes = useCallback(
    (bytes: Uint8Array): void => {
      const result = importObj(bytes);
      if (!result.ok) {
        setImportError(`${result.error.code}: ${result.error.message}`);
        return;
      }
      const mesh: ImportedObjMesh = result.value;
      adoptPreview(
        "obj",
        JSON.stringify({
          declined: mesh.declined.length,
          name: mesh.name,
          units: mesh.units,
        }),
        buildImportedMeshState(mesh.tessellation),
      );
    },
    [adoptPreview],
  );

  /** The worker channel's error text: protocol code + kernel cause. */
  const workerErrorText = (error: unknown): string => {
    if (error instanceof WorkerRequestFailure) {
      const kernelCode = error.error.data?.kernelCode;
      return kernelCode === undefined
        ? `${error.error.code}: ${error.error.message}`
        : `${error.error.code} [${String(kernelCode)}]: ${error.error.message}`;
    }
    return error instanceof Error ? error.message : String(error);
  };

  const importStepBytes = useCallback(
    async (bytes: Uint8Array): Promise<void> => {
      setImportPending(true);
      try {
        const flow = await importStepBytesOverWorker(bootOcctWorker(), bytes);
        adoptPreview(
          "step",
          JSON.stringify({
            origin: "imported-step",
            solids: flow.refs.length,
            unit: "mm",
          }),
          buildImportedStepState(flow.soups),
        );
      } catch (error) {
        setImportError(workerErrorText(error));
      } finally {
        setImportPending(false);
      }
    },
    [adoptPreview, bootOcctWorker],
  );

  const importBrepBytes = useCallback(
    async (bytes: Uint8Array): Promise<void> => {
      setImportPending(true);
      try {
        const flow = await importBrepBytesOverWorker(bootOcctWorker(), bytes);
        adoptPreview(
          "brep",
          JSON.stringify({
            origin: "imported-brep",
            solids: flow.refs.length,
            unit: "mm",
          }),
          buildImportedBrepState(flow.soups),
        );
      } catch (error) {
        setImportError(workerErrorText(error));
      } finally {
        setImportPending(false);
      }
    },
    [adoptPreview, bootOcctWorker],
  );

  const importIgesFileBytes = useCallback(
    async (bytes: Uint8Array): Promise<void> => {
      setImportPending(true);
      try {
        const flow = await importIgesBytes(bytes);
        adoptPreview("iges", JSON.stringify(flow.detail), flow.state);
      } catch (error) {
        setImportError(error instanceof Error ? error.message : String(error));
      } finally {
        setImportPending(false);
      }
    },
    [adoptPreview],
  );

  /**
   * Imports one TSX model source: the app server's canonical loader
   * compiles it to the native document text, which then enters the
   * session through the SAME apply path an opened document takes (the
   * persistence bridge's parse → `replaceSession`) — no parallel write
   * path, and no mesh preview (the document itself IS the result).
   */
  const importTsxSource = useCallback(
    async (engine: WorkbenchEngine, source: string): Promise<void> => {
      setImportPending(true);
      try {
        const response = await fetch("/api/io/import-tsx", {
          body: source,
          method: "POST",
        });
        const payload = (await response.json()) as ImportTsxResponse;
        if (!payload.ok) {
          setImportError(`${payload.code}: ${payload.message}`);
          return;
        }
        const parsed = parseNativeTextToSession(payload.native);
        if (!parsed.ok) {
          setImportError(`tsx-import/native-parse: ${parsed.error}`);
          return;
        }
        engine.store.replaceSession(parsed.session);
        // The review fix (the counter reseed): the adopted session can
        // carry engine-convention ids — the TSX exporter emits the
        // document's literal ids as explicit props, so every export
        // round-trip adopts ids like `skd_extrude`/`feat_extrude` — and
        // without a reseed the next extrude re-mints one, the atomic
        // transaction refuses, and the verb dies at the door. Advance every
        // authoring counter past the maximum the adopted document uses.
        engine.reseedAuthoringCounters();
        engine.setActiveScene(parsed.scene);
        engine.setRollback(parsed.rollback ?? null);
        // The suppression restore mirrors the opened-document door: the
        // imported document can carry suppressed timeline ids, and a
        // field-free compile yields an empty set — either way the stale
        // in-memory suppression of the prior session never survives the
        // adoption (the parse result always populates the field).
        engine.setSuppressed(parsed.suppressedFeatures);
        setImportError("");
        setImportOutcome({
          detail: `document applied: ${String(parsed.document.features.length)} features, ${String(parsed.document.bodies.length)} bodies`,
          extents: "see model tree",
          formatId: "tsx",
          triangles: 0,
          volume: "n/a (document import)",
        });
      } catch (error) {
        setImportError(error instanceof Error ? error.message : String(error));
      } finally {
        setImportPending(false);
      }
    },
    [],
  );

  const importTsxFile = useCallback(
    async (engine: WorkbenchEngine, file: File): Promise<void> => {
      try {
        const text = await file.text();
        await importTsxSource(engine, text);
      } catch (error) {
        setImportError(error instanceof Error ? error.message : String(error));
      }
    },
    [importTsxSource],
  );

  /** Routes one imported file by its extension (the /io fixture's rule). */
  const importFiles = useCallback(
    (files: readonly File[], engine: WorkbenchEngine): void => {
      const file = files[0];
      if (file === undefined) return;
      const name = file.name.toLowerCase();
      const isStep = name.endsWith(".step") || name.endsWith(".stp");
      const isBrep = name.endsWith(".brep");
      const isIges = name.endsWith(".igs") || name.endsWith(".iges");
      const isTsx = name.endsWith(".tsx");
      // DXF/SVG are SKETCH exchange: they import into the ACTIVE sketch's
      // session (the sketch workspace's own import control), never into the
      // mesh pipeline. From this model-mode dialog there is no active
      // sketch — the structured decline says so instead of guessing.
      const isSketchExchange = name.endsWith(".dxf") || name.endsWith(".svg");
      if (
        !name.endsWith(".stl") &&
        !name.endsWith(".3mf") &&
        !name.endsWith(".obj") &&
        !isStep &&
        !isBrep &&
        !isIges &&
        !isTsx &&
        !isSketchExchange
      ) {
        setImportError(`unsupported file type: ${file.name}`);
        return;
      }
      if (isSketchExchange) {
        setImportError(
          "sketch-import/no-active-sketch: DXF and SVG import into the active sketch — enter sketch mode and use the sketch workspace's import control.",
        );
        return;
      }
      if (isTsx) {
        void importTsxFile(engine, file);
        return;
      }
      file
        .arrayBuffer()
        .then((buffer) => {
          const bytes = new Uint8Array(buffer);
          if (name.endsWith(".stl")) {
            importStlBytes(bytes);
            return undefined;
          }
          if (name.endsWith(".obj")) {
            importObjBytes(bytes);
            return undefined;
          }
          if (isStep) return importStepBytes(bytes);
          if (isBrep) return importBrepBytes(bytes);
          if (isIges) return importIgesFileBytes(bytes);
          return import3MfBytes(bytes);
        })
        .catch((error: unknown) => {
          setImportError(
            error instanceof Error ? error.message : String(error),
          );
        });
    },
    [
      import3MfBytes,
      importBrepBytes,
      importIgesFileBytes,
      importObjBytes,
      importStlBytes,
      importStepBytes,
      importTsxFile,
    ],
  );

  return {
    import3MfBytes,
    importError,
    importFiles,
    importOutcome,
    importPending,
    importStlBytes,
    importTsxSource,
    preview,
    setImportError,
    setImportOutcome,
    setPreview,
  };
}
