import { createFileRoute } from "@tanstack/react-router";

import { CompleteWorkbenchPage } from "@/cad-workbench/CompleteWorkbenchPage";

/**
 * The complete workbench on its default backend — SpringRep (see
 * `CompleteWorkbenchPage`'s `backend` default), the exact B-rep kernel
 * that executes the core CAD feature families (sweep, loft, fillet,
 * chamfer, shell, local face ops) with persistent construction names.
 */
export const Route = createFileRoute("/workbench-complete")({
  head: () => ({
    meta: [
      {
        title: "Workbench · slopcad",
      },
    ],
  }),
  component: CompleteWorkbenchPage,
});
