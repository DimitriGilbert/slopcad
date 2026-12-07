import { createFileRoute } from "@tanstack/react-router";
import type { FixtureSessionBackendId } from "@/render-fixture/session-backend";

import { CompleteWorkbenchPage } from "@/cad-workbench/CompleteWorkbenchPage";
import { isKernelSelectorId } from "@/cad-workbench/kernel-selector";

/**
 * The complete workbench — ONE route, three kernels. The booted geometry
 * kernel rides the `?kernel=` search param (validated below to the three
 * bootable ids; `springrep`, the exact B-rep default, when absent), and
 * the page's status-row selector and Kernel command rows switch it in
 * place (see `CompleteWorkbenchPage` — the remount law). The former
 * `/workbench-complete-occt` route is retired: its pinning is now this
 * param (`?kernel=occt`), and the OCCT-booted root keeps the
 * `workbench-complete-occt-root` id so every locator keyed to it keeps
 * answering.
 */
export const Route = createFileRoute("/workbench-complete")({
  validateSearch: (search: {
    kernel?: string;
  }): {
    kernel: FixtureSessionBackendId;
  } => ({
    // The router's default search parser may realize the value as a
    // number-adjacent form; only the exact bootable ids pass, everything
    // else falls back to the default kernel (the viewer route's `embed`
    // flag guard documents the same discipline).
    kernel: isKernelSelectorId(search["kernel"])
      ? search["kernel"]
      : "springrep",
  }),
  head: () => ({
    meta: [
      {
        title: "Workbench · slopcad",
      },
    ],
  }),
  component: CompleteWorkbenchPage,
});
