/**
 * The complete workbench's default status strip — the settled scene's live
 * readouts on the machine's fixed surface ids. `complete-workbench.tsx`
 * re-exports it as its `statusBar` slot default.
 */

import type { ReactElement } from "react";
import { CadStatusBar } from "@slopcad/ui/components/cad/cad-status-bar";

/**
 * The composition's default status strip: the settled scene's live
 * readouts (status, volume, tool, selection, commands, error) on the
 * machine's fixed surface ids. Exported so a host page supplying a
 * `statusBar` slot can KEEP this strip verbatim — one source of truth
 * for the ids the session writer targets — while laying its own content
 * beside it (the share bar rides the status row; the bare route grows no
 * layout row of its own and its pinned canvas geometry stays put).
 */
export function CompleteWorkbenchStatusBar({
  className,
}: {
  /** Merged onto the strip (a host row lays it out beside its own content). */
  readonly className?: string;
}): ReactElement {
  return (
    <CadStatusBar
      className={className}
      // The DRO band owns the live facts (the armed tool, the selection
      // count); the strip keeps the command count and the session spans —
      // each fact prints exactly once on the frame's bottom edge.
      fields={["commands"]}
      surfaceIds={{
        statusId: "workbench-complete-status",
        volumeId: "workbench-complete-volume",
        errorId: "workbench-complete-error",
      }}
    />
  );
}
