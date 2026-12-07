/**
 * The complete workbench's export side and IO assembly (Carve Batch 6),
 * as ONE hook: the held-exports state (one slot per exportable format),
 * the export error surface, the object-URL ledger and its teardown
 * effect, and `buildIo` — the host-wired {@link CadWorkbenchIo} the
 * composition receives — carved verbatim from the workbench page.
 *
 * ## Why `buildIo` lives here (the boundary)
 *
 * The assembly is export-LED: every `onExport` branch (the TSX document
 * generation and the settled-scene mesh/scene exporters), the held map it
 * writes, and every export entry read from that map are export machinery,
 * so the callback sits with the state it owns. The import side arrives as
 * {@link CompleteImportsApi} because the assembly also surfaces the
 * import state verbatim and re-enters the import adapters: the held
 * STL/3MF/TSX exports are offered for round-trip import through the same
 * adapters a picked file takes. Keeping the adapters in the imports hook
 * and the assembly here leaves both cohesive — neither hook re-creates
 * the other's machinery, and the page composes them in one line each.
 *
 * ## The deep-import rule (the /io fixture's documented rule)
 *
 * The export-side `@slopcad/cad-io/*` specifiers below stay DEEP,
 * deliberately: the cad-io index also re-exports the Node-targeted 3MF
 * importer (`node:zlib`), and an index import would pull that module
 * into the browser bundle. The import-side deep specifiers live in the
 * sibling `./use-complete-imports` under the same rule; nothing imports
 * the index.
 */

import { useCallback, useEffect, useRef, useState } from "react";
// Deep imports, deliberately: see the header's deep-import rule.
import { exportGlb } from "@slopcad/cad-io/glb-export";
import { exportThreeMf } from "@slopcad/cad-io/three-mf-export";
import { exportStlBinary } from "@slopcad/cad-io/stl-export";
// The TSX model surface: the pure, browser-safe document → TSX generator
// (cad-core records and string building only — verified no node APIs).
import { generateTsx } from "@slopcad/cad-jsx";
import type { CadExportEntry } from "@slopcad/ui/components/cad/cad-io-dialog";
import type { FixtureRenderState } from "../../render-fixture/fixture-session";
import type { CadWorkbenchIo } from "../complete-workbench-types";
import type { WorkbenchEngine } from "../workbench-engine";
import type { CompleteImportsApi } from "./use-complete-imports";

import {
  EXPORT_FORMATS,
  EXPORT_TITLE,
  IMPORT_FORMATS,
} from "../complete-io-formats";
import { documentSceneTessellation } from "../document-scene";

/** One held export: the exact bytes plus the triangle count they encode. */
interface HeldExport {
  readonly bytes: Uint8Array;
  readonly triangles: number;
  readonly downloadUrl: string;
  /** The honest detail line, when the format's readout is not triangles. */
  readonly detail?: string;
}

/** What {@link useCompleteExports} returns. */
export interface CompleteExportsApi {
  /**
   * The IO adapter builder: the composition calls it with its engine, so
   * the export path reads the SETTLED document scene through the public
   * engine surface and nothing reaches into internals.
   */
  readonly buildIo: (engine: WorkbenchEngine) => CadWorkbenchIo;
}

/**
 * The export side of the complete workbench's IO surface, plus the
 * assembly that wires it against the import side.
 */
export function useCompleteExports(
  imports: CompleteImportsApi,
): CompleteExportsApi {
  const {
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
  } = imports;
  // Held exports (one slot per exportable format) and the export error
  // surface. The workbench's export formats (STL/3MF/GLB) all produce
  // their bytes synchronously, so no export-pending state exists — the
  // dialog's pending slot stays null.
  const [held, setHeld] = useState<ReadonlyMap<string, HeldExport>>(
    () => new Map(),
  );
  const [exportError, setExportError] = useState("");
  const objectUrlsRef = useRef<readonly string[]>([]);

  // Every created object URL dies with the page: held exports are page
  // state, their blob URLs are not.
  useEffect(() => {
    const urls = objectUrlsRef;
    return () => {
      for (const url of urls.current) URL.revokeObjectURL(url);
    };
  }, []);

  /**
   * The IO adapter builder: the composition calls it with its engine, so
   * the export path reads the SETTLED document scene through the public
   * engine surface and nothing reaches into internals.
   */
  const buildIo = useCallback(
    (engine: WorkbenchEngine): CadWorkbenchIo => {
      const exportEntries: CadExportEntry[] = [];
      for (const format of EXPORT_FORMATS) {
        const heldExport = held.get(format.id);
        if (heldExport === undefined) continue;
        exportEntries.push({
          byteCount: heldExport.bytes.length,
          detail:
            heldExport.detail ?? `${String(heldExport.triangles)} triangles`,
          downloadName: `model.${format.id}`,
          downloadUrl: heldExport.downloadUrl,
          formatId: format.id,
        });
      }
      const heldImports = [...held.entries()]
        .filter(
          ([formatId]) =>
            formatId === "stl" || formatId === "3mf" || formatId === "tsx",
        )
        .map(([formatId, heldExport]) => ({
          byteCount: heldExport.bytes.length,
          formatId,
          onImport: () => {
            if (formatId === "stl") {
              importStlBytes(heldExport.bytes);
              return;
            }
            if (formatId === "tsx") {
              // The held TSX round-trips through the same server compile
              // as a picked file — the export's own proof it recompiles.
              void importTsxSource(
                engine,
                new TextDecoder().decode(heldExport.bytes),
              );
              return;
            }
            import3MfBytes(heldExport.bytes).catch((error: unknown) => {
              setImportError(
                error instanceof Error ? error.message : String(error),
              );
            });
          },
        }));
      return {
        exportEntries,
        exportError,
        exportFormats: EXPORT_FORMATS,
        exportPendingFormatId: null,
        importError,
        importFormats: IMPORT_FORMATS,
        importHeld: heldImports,
        importOutcome,
        importPending,
        onClearPreview: () => {
          setPreview(null);
          setImportOutcome(null);
        },
        onExport: (formatId: string) => {
          if (formatId === "tsx") {
            // TSX exports the DOCUMENT as a @slopcad/cad-jsx model — a
            // pure client-side generation (the generator is browser-safe:
            // cad-core records and string building, no server round-trip).
            const document = engine.documentApi.document;
            const generated = generateTsx(document, {
              documentId: document.id,
            });
            if (!generated.ok) {
              setExportError(
                `${generated.error.code}: ${generated.error.message}`,
              );
              return;
            }
            const bytes = new TextEncoder().encode(generated.value.source);
            const url = URL.createObjectURL(new Blob([bytes]));
            objectUrlsRef.current = [...objectUrlsRef.current, url];
            setHeld((current) => {
              const next = new Map(current);
              const previous = next.get("tsx");
              if (previous !== undefined)
                URL.revokeObjectURL(previous.downloadUrl);
              next.set("tsx", {
                bytes,
                detail:
                  generated.value.declines.length > 0
                    ? `${String(generated.value.declines.length)} declined records`
                    : "full document round-trip",
                downloadUrl: url,
                triangles: 0,
              });
              return next;
            });
            setExportError("");
            return;
          }
          const applied: FixtureRenderState | null =
            engine.applied?.state ?? null;
          if (applied === null) return;
          if (formatId !== "stl" && formatId !== "3mf" && formatId !== "glb") {
            return;
          }
          // The document scene carries per-body soups: the mesh exporters
          // consume ONE indexed soup, so the rendered bodies merge in
          // document order (the projection itself feeds GLB either way).
          const soup =
            "tessellation" in applied.measurement
              ? applied.measurement.tessellation
              : documentSceneTessellation(applied.measurement.bodies);
          const result =
            formatId === "stl"
              ? exportStlBinary(soup)
              : formatId === "3mf"
                ? exportThreeMf(soup, {
                    title: EXPORT_TITLE,
                  })
                : // GLB exports the RENDER PROJECTION — the renderer-neutral
                  // render data (kernel normals included), the exporter's
                  // documented input surface.
                  exportGlb(applied.projection);
          if (!result.ok) {
            setExportError(`${result.error.code}: ${result.error.message}`);
            return;
          }
          const url = URL.createObjectURL(
            new Blob([new Uint8Array(result.value)]),
          );
          objectUrlsRef.current = [...objectUrlsRef.current, url];
          setHeld((current) => {
            const next = new Map(current);
            const previous = next.get(formatId);
            if (previous !== undefined)
              URL.revokeObjectURL(previous.downloadUrl);
            next.set(formatId, {
              bytes: result.value,
              downloadUrl: url,
              triangles: applied.measurement.triangles,
            });
            return next;
          });
          setExportError("");
        },
        onImportFiles: (files: readonly File[]) => {
          importFiles(files, engine);
        },
        preview,
      };
    },
    [
      exportError,
      held,
      import3MfBytes,
      importFiles,
      importError,
      importOutcome,
      importPending,
      importStlBytes,
      importTsxSource,
      preview,
    ],
  );

  return { buildIo };
}
