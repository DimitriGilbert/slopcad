/**
 * The workbench engine's frame ledger: the applied render state, the
 * settled-frame counter with its synchronous settle stamp, and the Phase
 * 61d sim committed-application bridge (law S6). `../workbench-engine.tsx`
 * composes this hook at the exact barrel position the original blocks
 * occupied (see the hook-order pinning note there) — the ledger's
 * `onNotification` subscription must stay the engine's FIRST effect.
 */

import { useCallback, useEffect, useState } from "react";
import type { SimWorkerClient, SimWorkerNotification } from "@slopcad/sim-core";
import type { AppliedRenderState } from "./engine-types";

import {
  applySimNotification,
  createSimApplicationLedger,
  type SimAppliedCounters,
  SIM_APPLIED_FIELD_CHUNKS_ATTRIBUTE,
  SIM_APPLIED_NOTIFICATIONS_ATTRIBUTE,
  SIM_APPLIED_OPTIMIZATION_GENERATION_ATTRIBUTE,
  SIM_APPLIED_PROGRESS_STEP_ATTRIBUTE,
  simAppliedCountersOf,
} from "../sim-application-ledger";

export interface WorkbenchFrameLedger {
  /** The last settled render state, or `null` before the first settle. */
  readonly applied: AppliedRenderState | null;
  /** The raw settle-state dispatch (the boot effect's writer). */
  readonly setApplied: (next: AppliedRenderState | null) => void;
  /** How many projection frames have settled this mount. */
  readonly renderedFrames: number;
  /**
   * Counts one settled projection frame and — synchronously, in the
   * settle callback itself (the Phase 15 page's exact original semantics,
   * which the render suite's byte-stable baselines pin) — writes the
   * scene's settle stamp into the root's `data-cad-rendered-volume`. The
   * caller passes the volume text to stamp, or `null` to count only (a
   * frame whose pixels belong to a DIFFERENT projection, e.g. an imported
   * mesh preview, must not stamp the document's settle surface).
   */
  readonly noteRenderedFrame: (stampVolume: string | null) => void;
  /** The sim committed-application counters (law S6's surfaced ledger). */
  readonly simApplied: SimAppliedCounters;
  /** Applies one sim worker notification through the ledger. */
  readonly noteSimApplication: (notification: SimWorkerNotification) => void;
}

/**
 * The applied render state, the settled-frame counter with its synchronous
 * `data-cad-rendered-volume` stamp, and the sim committed-application
 * ledger. `rootId` is the settle root the stamps write into; `simClient`
 * is the surfaced sim channel client (absent: nothing subscribes).
 */
export function useWorkbenchFrameLedger(
  rootId: string,
  simClient: SimWorkerClient | undefined,
): WorkbenchFrameLedger {
  const [applied, setApplied] = useState<AppliedRenderState | null>(null);

  const [renderedFrames, setRenderedFrames] = useState(0);

  /**
   * Counts one settled projection frame and — synchronously, in the
   * settle callback itself (the Phase 15 page's exact original semantics,
   * which the render suite's byte-stable baselines pin) — writes the
   * scene's settle stamp into the root's `data-cad-rendered-volume`. The
   * caller passes the volume text to stamp, or `null` to count only (a
   * frame whose pixels belong to a DIFFERENT projection, e.g. an imported
   * mesh preview, must not stamp the document's settle surface).
   */
  const noteRenderedFrame = (stampVolume: string | null): void => {
    if (stampVolume !== null) {
      document
        .getElementById(rootId)
        ?.setAttribute("data-cad-rendered-volume", stampVolume);
    }
    setRenderedFrames((frames) => frames + 1);
  };

  // The Phase 61d sim committed-application bridge (law S6): the ledger
  // the sim notifications apply through — the `renderedFrames` discipline
  // (a counter that moves only on an ACTUAL application, with the
  // synchronous root stamp beside it) over a `SettleLedger`-shaped stable
  // object (created once, marked only by this path). A notification that
  // arrives but does not apply commits nothing, so an e2e await on the
  // `data-sim-*` family is an await on committed applications — never on
  // arrivals, never on timeouts. No rAF, no frame loop: the demand-render
  // law is untouched; rendering the applied fields is Phases 62+63's.
  const [simLedger] = useState(createSimApplicationLedger);
  const [simApplied, setSimApplied] = useState<SimAppliedCounters>(() =>
    simAppliedCountersOf(simLedger),
  );
  const noteSimApplication = useCallback(
    (notification: SimWorkerNotification): void => {
      const committed = applySimNotification(simLedger, notification);
      if (committed === null) return;
      const root = document.getElementById(rootId);
      if (root !== null) {
        root.setAttribute(
          SIM_APPLIED_NOTIFICATIONS_ATTRIBUTE,
          String(committed.notifications),
        );
        root.setAttribute(
          SIM_APPLIED_FIELD_CHUNKS_ATTRIBUTE,
          String(committed.fieldChunks),
        );
        if (committed.progressStep !== null) {
          root.setAttribute(
            SIM_APPLIED_PROGRESS_STEP_ATTRIBUTE,
            String(committed.progressStep),
          );
        }
        if (committed.optimizationGeneration !== null) {
          root.setAttribute(
            SIM_APPLIED_OPTIMIZATION_GENERATION_ATTRIBUTE,
            String(committed.optimizationGeneration),
          );
        }
      }
      setSimApplied(committed);
    },
    [rootId, simLedger],
  );

  // The 61b sim worker host's notifications wired to the bridge: the
  // surfaced channel client's notification stream (progress and
  // field-chunk deliveries for the requests IT holds pending) applies
  // through the ledger above. Absent client: nothing subscribes and the
  // counters stay at their boot zeros.
  useEffect(() => {
    if (simClient === undefined) return;
    return simClient.onNotification((delivery) => {
      noteSimApplication(delivery.notification);
    });
  }, [simClient, noteSimApplication]);

  return {
    applied,
    setApplied,
    renderedFrames,
    noteRenderedFrame,
    simApplied,
    noteSimApplication,
  };
}
