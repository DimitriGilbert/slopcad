/**
 * The COMPLETE workbench page (Phase 28 phase-level deliverable): the
 * route example that mounts {@link CompleteCadWorkbench} — all eight plan
 * surfaces (toolbar, command menu, viewport, model tree, property panel,
 * parameter panel, history timeline, status bar) plus the import/export
 * dialogs — over the SAME workbench engine, session, and document the
 * Phase 15 composed page runs on.
 *
 * ## What this page adds: the IO adapter
 *
 * The composition is plumbing-free by design; this page wires the real
 * adapters behind it, exactly the /io fixture's honest paths:
 *
 * - **Export** of the settled document scene: STL and 3MF from the
 *   settled tessellation, GLB from the settled render projection (the
 *   exporters' documented input surfaces). Held bytes become download
 *   affordances and round-trip sources. STEP/BREP export is deliberately
 *   NOT offered here: it is OpenCascade-only and the plate rebuild path
 *   is the /io fixture's — the workbench exports the formats its scene
 *   can honestly produce (the dialog says what each format is).
 * - **Import** of all five supported formats: STL in the browser, 3MF via
 *   the app's own server route (the 18.4 importer is Node-targeted),
 *   STEP and BREP through the lazily-booted real OpenCascade worker, IGES
 *   on the main thread through the fallback engine. Every success adopts
 *   the imported projection as a PREVIEW — the viewport's truth-telling
 *   chip says "geometry only, not in the document" — and every failure
 *   surfaces the adapter's structured code verbatim.
 *
 * Every interaction routes through public surfaces: the document changes
 * through the engine's transaction actions, the mesh exchange through the
 * cad-io adapters and their documented channels. No second write path.
 *
 * The OCCT worker boots on the first STEP or BREP exchange and terminates
 * with the page.
 *
 * ## The kernel selector (one route, three kernels)
 *
 * The page owns the booted kernel as URL-driven state: `?kernel=` (valid
 * ids only, `springrep` the default) seeds it, the status-row selector
 * (`./kernel-selector`) and the command palette's Kernel rows switch it,
 * and `history.replaceState` keeps the URL in agreement without a
 * navigation. The REMOUNT LAW does the actual switch — backend is
 * boot-time configuration (`./engine/session-boot`: remount the host to
 * change it), so the body below is keyed on the backend id and the root
 * id follows it (`workbench-complete-occt-root` under OCCT, so every e2e
 * locator keyed to that root keeps answering). The document store lives
 * ABOVE the keyed body (`WorkbenchStoreProvider`), so a switch re-executes
 * the SAME document on the new kernel — the boot plate re-settles under
 * Manifold exactly as it does under SpringRep. A host may still PIN the
 * backend through the `backend` prop (routes and tests); the prop wins
 * over the URL and the in-page selector is then structurally absent —
 * the `hasIo` honesty law, never a control that cannot work.
 *
 * ## The carved IO leaves
 *
 * The page wires; its heavyweight machinery lives beside it as leaves
 * (Carve Batch 6): the format tables (`./complete-io-formats`), the
 * import machinery (`./hooks/use-complete-imports` — the import-side
 * state, the OCCT worker boot and teardown, every per-format adapter,
 * and the file router; the deep `@slopcad/cad-io/*` specifiers live
 * there), and the export side plus the IO assembly
 * (`./hooks/use-complete-exports` — the held-exports state and
 * `buildIo`, which re-enters the import adapters for the held-export
 * round-trip). The body calls the two hooks exactly where the state and
 * callback blocks used to sit, so each block keeps its old internal
 * order.
 */

import { useCallback, useEffect, useState } from "react";
import type { ReactElement } from "react";
import type { FixtureSessionBackendId } from "../render-fixture/session-backend";

import {
  CompleteCadWorkbench,
  CompleteWorkbenchStatusBar,
} from "./complete-workbench";
import { KernelSelector, kernelFromSearchParam } from "./kernel-selector";
import { useCompleteExports } from "./hooks/use-complete-exports";
import { useCompleteImports } from "./hooks/use-complete-imports";
import { WorkbenchShareBar } from "./share-viewer-bar";
import { WorkbenchStoreProvider } from "./workbench-engine";

/** The machine root the OCCT-booted workbench keys to (per-kernel). */
const OCCT_ROOT_ID = "workbench-complete-occt-root";
/** The machine root the default-booted workbench keys to (per-kernel). */
const DEFAULT_ROOT_ID = "workbench-complete-root";

export function CompleteWorkbenchPage({
  backend: pinnedBackend,
  rootId: rootIdProp,
}: {
  /**
   * The worker backend the workbench boots (see
   * {@link CompleteCadWorkbenchProps.backend}). The default `"springrep"`
   * is the workbench's backend: the exact B-rep kernel executes the core
   * CAD feature families — sweep, loft, fillet, chamfer, shell, local face
   * ops — at exact volumes, keeps persistent construction names across
   * rebuilds, and round-trips STEP with those names intact. `"occt"` stays
   * explicitly selectable for what SpringRep honestly declines (the
   * surface-op family, intersection curves, IGES/`.brep` exchange), and
   * `"manifold"` for the fixtures that pin it explicitly, so their
   * established baselines do not move. When given, the prop WINS over the
   * URL's `?kernel=` and the in-page selector is absent.
   */
  readonly backend?: FixtureSessionBackendId;
  /**
   * The root element id override. When absent, the id follows the booted
   * kernel (`workbench-complete-occt-root` under OCCT — every e2e locator
   * keyed to the retired OCCT route's root keeps answering — else
   * `workbench-complete-root`).
   */
  readonly rootId?: string;
}): ReactElement {
  // The URL seeds the backend; the selector and the Kernel command rows
  // switch it. The seed is read in an EFFECT, not at first render: the
  // server shell renders the default boot, and a client first render that
  // read `?kernel=occt` would hydrate a different root id than the server
  // sent. One default-boot frame on a kernel-pinned link, then the remount
  // below lands on the pinned kernel — the honest cost of a hydration-safe
  // URL seed.
  const [selectedBackend, setSelectedBackend] =
    useState<FixtureSessionBackendId>("springrep");
  useEffect(() => {
    const fromUrl = kernelFromSearchParam(
      new URLSearchParams(window.location.search).get("kernel"),
    );
    if (fromUrl !== null) {
      setSelectedBackend(fromUrl);
    }
  }, []);

  /** The booted kernel: a pinned prop wins over the URL-driven state. */
  const backend = pinnedBackend ?? selectedBackend;
  const rootId =
    rootIdProp ?? (backend === "occt" ? OCCT_ROOT_ID : DEFAULT_ROOT_ID);

  /**
   * The one kernel-switch writer: state first (the keyed body remounts
   * onto the new backend — the remount law), then the URL, so a reloaded
   * link reboots the same kernel. `replaceState`, never a navigation —
   * the switch is a view of the same route, not a new history entry.
   */
  const handleBackendChange = useCallback(
    (next: FixtureSessionBackendId): void => {
      setSelectedBackend(next);
      const url = new URL(window.location.href);
      url.searchParams.set("kernel", next);
      window.history.replaceState(window.history.state, "", url);
    },
    [],
  );

  return (
    <WorkbenchStoreProvider>
      {/* The REMOUNT LAW: the body is keyed on the booted kernel, so a
          switch unmounts the whole engine host (session disposed, scene
          torn down) and boots the new kernel over the SAME document store
          the provider holds above this key. */}
      <CompleteWorkbenchBody
        key={backend}
        backend={backend}
        onBackendChange={
          pinnedBackend === undefined ? handleBackendChange : undefined
        }
        rootId={rootId}
      />
    </WorkbenchStoreProvider>
  );
}

function CompleteWorkbenchBody({
  backend,
  onBackendChange,
  rootId,
}: {
  readonly backend: FixtureSessionBackendId;
  /** The kernel-switch writer; `undefined` when the host pinned the boot. */
  readonly onBackendChange:
    ((next: FixtureSessionBackendId) => void) | undefined;
  /** The root element id (the machine surface's anchor; per kernel). */
  readonly rootId: string;
}): ReactElement {
  // The IO adapter, carved (Batch 6): the import machinery first (its
  // held-export round-trip re-enters the import adapters), then the
  // export side and the `buildIo` assembly over it.
  const imports = useCompleteImports();
  const { buildIo } = useCompleteExports(imports);

  // GLB load (the reference viewer path) is deliberately NOT wired here:
  // the workbench's import preview covers the imported-geometry story, and
  // the /io fixture remains the GLTFLoader reference surface.

  return (
    <CompleteCadWorkbench
      backend={backend}
      io={buildIo}
      onBackendChange={onBackendChange}
      rootId={rootId}
      slots={{
        // The share control rides the status row's free right end (the
        // strip keeps its surface ids through the exported default): a
        // page-level bar row would consume layout height and shift the
        // sketch canvas the tutorial driver maps workplane clicks onto.
        // The status BAND owns the rule and the surface now, so the slot's
        // node renders transparent and borderless inside it. The kernel
        // selector rides the same row (same height contract) — absent
        // when the host pinned the backend, since a control that cannot
        // switch is a lie.
        statusBar: ({ engine }) => (
          <div className="flex min-w-0 flex-1 items-center">
            <CompleteWorkbenchStatusBar className="min-w-0 flex-1 border-t-0 bg-transparent px-0" />
            {onBackendChange === undefined ? null : (
              <KernelSelector onChange={onBackendChange} value={backend} />
            )}
            <WorkbenchShareBar engine={engine} />
          </div>
        ),
      }}
    />
  );
}
