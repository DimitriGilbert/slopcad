/**
 * The workbench engine's action context (Carve Batch 4): the shared bag of
 * engine state every action-handler family under `./actions/` reads.
 * Everything the handlers closed over in the pre-carve
 * `../workbench-engine.tsx` becomes an explicit member here — a family
 * never reaches back into the barrel.
 *
 * Shaped from what the families ACTUALLY consume (read from the handler
 * bodies, not the decomposition map's guess): every family commits through
 * the document surface and follows the live document snapshot; the
 * counter-driven families read the per-verb counts and advance through
 * `bump` (pre-commit read, post-commit-only bump); the create families
 * switch the scene; the sketch and hole families additionally read the
 * applied render state (the settled projection the sketch-on-face pick
 * and the hole's default position address); the sketch and datums
 * families additionally read the computed-face source (the
 * computed-body datum resolution).
 */

import type { CadDocument, useCadDocument } from "@slopcad/cad-react";
import type { AuthoringCounterName } from "../authoring-counters";
import type { SessionComputedFaces } from "../extrude";
import type { WorkbenchAuthoringCounts } from "./authoring-counters-state";
import type { AppliedRenderState, WorkbenchSceneKind } from "./engine-types";

/**
 * The engine state the action-handler families read. Built by
 * `../workbench-engine.tsx` once every member exists (the scene switch and
 * the computed-face source arrive with the session boot), then handed to
 * every `./actions/` hook.
 */
export interface WorkbenchActionContext {
  /** The document surface (every family's atomic transactions). */
  readonly documentApi: ReturnType<typeof useCadDocument>;
  /** The live document snapshot (the resolvers and target lookups). */
  readonly workbenchDocument: CadDocument;
  /** The applied render state, or `null` before the first settle. */
  readonly applied: AppliedRenderState | null;
  /** The computed-face source, or `null` before the first settle. */
  readonly computedFaces: SessionComputedFaces | null;
  /** The per-verb authoring counts (the id-minting reads). */
  readonly counters: WorkbenchAuthoringCounts;
  /**
   * Advances one verb's counter to `next` — the caller computes
   * `counters.<verb> + 1` BEFORE its transaction and bumps only after the
   * commit succeeds (a refusal keeps the counter, and every later id,
   * unchanged).
   */
  readonly bump: (kind: AuthoringCounterName, next: number) => void;
  /** Switches the active scene kind (the create actions' scene switch). */
  readonly setActiveScene: (scene: WorkbenchSceneKind) => void;
}
