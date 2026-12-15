/**
 * The workbench's cross-feature chain scene (Phase 26 phase-level): the
 * REAL kernel executing the WHOLE feature chain — extrude → hole(s) →
 * fillet(s) → topology — inside ONE browser worker session, as ONE
 * composition per document change.
 *
 * ## Kernel reality (the integration decision, disclosed)
 *
 * The chain needs a fillet; the mesh kernel has no
 * fillet (`fillet: false` on Manifold — every `fillet` call answers the
 * structured `kernel/unsupported-operation`). Mixed-kernel-per-feature is NOT a
 * capability anywhere in the architecture: a fixture session boots exactly
 * ONE worker (`bootRenderFixtureSession`), the worker server hosts exactly
 * ONE kernel (`createWorkerServer({ kernel })`), and the kernel feature
 * bridge runs against exactly ONE kernel instance per run
 * (`createKernelFeatureExecutor` — "use one kernel per bridge (and per
 * run)"). So the honest answer is a SINGLE-KERNEL CHAIN on the OpenCascade
 * worker (the /worker-fillet precedent's entry) — pinned deliberately for
 * its history-based persistent identities (the `occt-name/1` references
 * the pick mints — "The fillet edges" below), NOT because it is uniquely
 * capable: the default SpringRep kernel also implements every stage the
 * chain needs (extrude, revolve, helixSweep, subtract, topology, fillet,
 * the measurements). Every stage here is a kernel-neutral
 * `ComputationContext` request (`solid.extrude`, `solid.subtract`,
 * `solid.topology`, `solid.fillet`, the measurement trio) the OCCT worker
 * serves through the same operation matrix the Manifold worker does — the
 * per-feature scene modules (`extrude-scene`, `hole-scene`, `fillet-scene`)
 * prove each stage's semantics on their own kernels.
 *
 * ## The chain, per dispatch
 *
 * Every dispatch rebuilds the chain from the document's request: the base
 * `solid.extrude` (the 26.1 request), then one planned tool per hole
 * (`planHoleCut`, the bridge's ONE tool-geometry source of truth) and one
 * `solid.subtract`, then `solid.topology` of the fillet TARGET (the holed
 * solid — or the bare extrusion when no hole exists: the snapshot whose
 * edge ordinals both the picking layer and `solid.fillet` address), then
 * one `solid.fillet` per fillet feature in document order (each applied to
 * the previous result — see "The fillet edges" below), measuring every stage (`solid.volume`,
 * `solid.bounds`, `solid.tessellate`). A parameter edit upstream therefore
 * re-executes the whole chain — the regeneration cascade IS the dispatch.
 *
 * ## Stage-attributed failures (the propagation carrier)
 *
 * A kernel rejection at any stage rejects the computation — the session's
 * stale-result coordinator never applies it, so the LAST-KNOWN-VALID scene
 * stays visible — but the page must know WHICH feature failed. Every stage
 * wraps its failures in a {@link ChainStageFailure} carrying the stage and
 * the attributed feature id plus the kernel's structured code (e.g.
 * `kernel/fillet-failed` for an oversized radius): upstream stages simply
 * never ran far enough to fail, and the page feeds the verdict into the
 * domain regeneration so the timeline shows exactly
 * extrude=valid, hole=valid, fillet=failed — recovery re-dispatches green.
 *
 * ## The fillet edges (Phase N3)
 *
 * The workbench's pick mints a PERSISTENT reference (the OCCT kernel's
 * history-based `occt-name/1` identity) from the applied scene's target
 * snapshot, so a fillet's selection is normally the reference form: each
 * dispatch resolves it against the solid the fillet actually rounds — the
 * target's snapshot for the first fillet, the previous fillet's output for
 * the next (the names carry through `solid.fillet`) — via the topology-cut
 * scene's shared resolution (`valid`, or a `missing` reference's bounded
 * repair, else the stage's structured refusal). The name reads no
 * dimension, so the pick survives every upstream parameter edit. The
 * legacy ordinal form (documents authored before names) passes its target
 * snapshot ordinals straight to the kernel, which judges them.
 */

import { angle, createBodyId, length } from "@slopcad/cad-core";
import type { FeatureId, TopologySnapshot } from "@slopcad/cad-core";
import {
  KERNEL_ERROR_CODES,
  planHoleCut,
  planStructuredHoleCut,
  structuredHoleDatumInPlaneAxes,
  structuredHoleWorldInPlaneAxes,
  WorkerRequestFailure,
} from "@slopcad/cad-kernel";
import type { ComputationContext, WorkerSolidId } from "@slopcad/cad-kernel";
import type { HoleSceneEntry } from "../cad-workbench/hole";
import type { TopologyCutSelection } from "../cad-workbench/topology-cut";
import type { PlateMeasurement } from "./plate-scene";
import type { ExtrudeSceneRequest } from "./extrude-scene";

import { referenceOrdinalsIn } from "./topology-cut-scene";

/**
 * One hole plus the feature id failures attribute to (Phase 52 chain
 * composition): the flat five-parameter form or the structured type-directed
 * entry — the same {@link HoleSceneEntry} vocabulary the hole scene carries,
 * so both forms compose into ONE chain dispatch.
 */
export type ChainHoleRequest = {
  readonly featureId: FeatureId;
} & HoleSceneEntry;

/** The no-op miss message's description of one hole entry. */
function chainHoleDescription(hole: ChainHoleRequest): string {
  return "kind" in hole
    ? `a type-${String(hole.spec.type)} hole at ${String(hole.positions.length)} position(s)`
    : `Ø${String(hole.diameterMm)} × ${String(hole.depthMm)} mm at in-plane (${String(hole.positionXMm)}, ${String(hole.positionYMm)})`;
}

/** One fillet's edge selection, radius, and feature id (failure attribution). */
export interface ChainFilletRequest {
  readonly featureId: FeatureId;
  /**
   * The edges: the persistent references the pick minted (resolved per
   * dispatch — see the module doc), or the legacy target-snapshot ordinals.
   */
  readonly selection: TopologyCutSelection;
  readonly radiusMm: number;
}

/** The chain request the document reader derives (see cad-workbench/chain). */
export interface ChainSceneRequest {
  /** The base extrusion (the 26.1 request form). */
  readonly base: ExtrudeSceneRequest;
  /** The extrude feature id — the extrude stage's failure attribution. */
  readonly baseFeatureId: FeatureId;
  /** The body id the fillet target's snapshot is labeled with. */
  readonly targetBodyId: string;
  /** The holes, in document order; all cut the base extrusion. */
  readonly holes: readonly ChainHoleRequest[];
  /** The fillets, in document order; all address the target's snapshot. */
  readonly fillets: readonly ChainFilletRequest[];
}

/** What one chain dispatch computes: every stage's measurement plus the
 *  target's topology snapshot (the picking layer's data source). */
export interface ChainScene {
  /** The bare extrusion's measurement (the chain's V1). */
  readonly extruded: PlateMeasurement;
  /** The holed solid's measurement, when the document carries holes (V2). */
  readonly holed: PlateMeasurement | null;
  /** The final filleted solid's measurement, when fillets ran (V3). */
  readonly filleted: PlateMeasurement | null;
  /** The fillet target's snapshot (holed solid, else the extrusion) — the
   *  edge-ordinal address space both the picking layer and `solid.fillet`
   *  consume, at THIS dispatch's regeneration. */
  readonly snapshot: TopologySnapshot;
  /** The ordinals the executed fillets consumed (each fillet's resolved
   *  edges, flattened), in document order. */
  readonly filletEdges: readonly number[];
  /** The radii the executed fillets used, in document order. */
  readonly filletRadii: readonly number[];
}

/** The stage a failed chain dispatch got to, and the feature it belongs to. */
export type ChainStage = "extrude" | "hole" | "fillet";

/**
 * A stage-attributed chain failure: the carrier the page's session uses to
 * feed the worker's verdict into the domain regeneration (the attributed
 * feature fails; its upstream keeps the valid states it already earned).
 * Thrown for kernel rejections AND for the chain's own post-conditions —
 * the code is the kernel's structured code when one exists, the
 * operation-failed fallback otherwise.
 */
export class ChainStageFailure extends Error {
  readonly stage: ChainStage;
  readonly featureId: FeatureId;
  readonly kernelCode: string;

  constructor(
    stage: ChainStage,
    featureId: FeatureId,
    kernelCode: string,
    message: string,
  ) {
    super(message);
    this.name = "ChainStageFailure";
    this.stage = stage;
    this.featureId = featureId;
    this.kernelCode = kernelCode;
  }

  /** The error-surface form: the structured code, then the message. */
  surfaceText(): string {
    return `${this.kernelCode}: ${this.message}`;
  }
}

/** Wraps one stage's failure into its attributed {@link ChainStageFailure}. */
function stageFailure(
  stage: ChainStage,
  featureId: FeatureId,
  failure: unknown,
): ChainStageFailure {
  if (failure instanceof ChainStageFailure) return failure;
  if (failure instanceof WorkerRequestFailure) {
    const code = failure.error.data?.kernelCode;
    return new ChainStageFailure(
      stage,
      featureId,
      typeof code === "string" ? code : KERNEL_ERROR_CODES.unsupportedOperation,
      failure.error.message,
    );
  }
  return new ChainStageFailure(
    stage,
    featureId,
    KERNEL_ERROR_CODES.unsupportedOperation,
    failure instanceof Error ? failure.message : String(failure),
  );
}

const mm = (value: number) => length(value, "mm");

/** The measurement set every stage reports (volume, area, bounds, tessellation). */
async function measure(
  context: ComputationContext,
  solid: WorkerSolidId,
): Promise<PlateMeasurement> {
  const volume = await context.request("solid.volume", { solid });
  const area = await context.request("solid.area", { solid });
  const bounds = await context.request("solid.bounds", { solid });
  const tessellation = await context.request("solid.tessellate", { solid });
  return {
    volume: volume.volume,
    area: area.area,
    bounds: bounds.bounds,
    triangles: tessellation.tessellation.indices.length / 3,
    tessellation: tessellation.tessellation,
  };
}

/**
 * The no-op post-condition's carrier (the hole scene's rule, verbatim): a
 * subtract whose tools miss the target returns the target UNCHANGED — the
 * chain refuses it as a stage failure instead of silently continuing.
 */
const NOOP_EPSILON_RELATIVE = 1e-9;

/**
 * One fillet's kernel edge ordinals on the solid it rounds: the legacy
 * ordinal form verbatim, the reference form resolved against `snapshot`
 * when the solid IS the target (the snapshot already in hand), else
 * against a fresh `solid.topology` of `solid` labeled with the target body
 * (the earlier fillets carried the names). Throws the resolution's
 * structured refusal.
 */
async function chainFilletEdges(
  context: ComputationContext,
  selection: TopologyCutSelection,
  snapshot: TopologySnapshot | null,
  solid: WorkerSolidId,
  targetBodyId: string,
): Promise<readonly number[]> {
  if (selection.kind === "ordinals") return selection.ordinals;
  const current =
    snapshot ??
    (
      await context.request("solid.topology", {
        solid,
        bodyId: createBodyId(targetBodyId),
        regeneration: context.revision,
      })
    ).snapshot;
  return referenceOrdinalsIn(current, selection.references, "edge", "fillet");
}

/**
 * Runs the whole chain through the worker operation matrix: extrude →
 * holes → topology → fillets, measuring every stage. Any stage failure
 * rejects with its attributed {@link ChainStageFailure}.
 */
export async function computeChainScene(
  context: ComputationContext,
  request: ChainSceneRequest,
): Promise<ChainScene> {
  // -- Stage 1: the base extrusion (V1) ---------------------------------
  let extrudedSolid: WorkerSolidId;
  let extruded: PlateMeasurement;
  try {
    const extrudedResult = await context.request("solid.extrude", {
      loop: request.base.loop,
      height: mm(Math.abs(request.base.distanceMm)),
      direction: request.base.distanceMm > 0 ? 1 : -1,
      placement: request.base.placement,
    });
    extrudedSolid = extrudedResult.solid;
    extruded = await measure(context, extrudedSolid);
  } catch (failure) {
    throw stageFailure("extrude", request.baseFeatureId, failure);
  }

  // -- Stage 2: the holes (V2) -------------------------------------------
  let holed: PlateMeasurement | null = null;
  let targetSolid = extrudedSolid;
  if (request.holes.length > 0) {
    // The LAST hole is the newest authoring action — the stage's failures
    // (a refused subtract, a no-op cut) attribute to it.
    const lastHole = request.holes[request.holes.length - 1];
    if (lastHole === undefined) {
      throw new Error(
        "Invariant violation: a non-empty hole list has a last entry.",
      );
    }
    try {
      const measured = await context.request("solid.bounds", {
        solid: extrudedSolid,
      });
      const baseVolume = await context.request("solid.volume", {
        solid: extrudedSolid,
      });
      const tools: { readonly solid: WorkerSolidId }[] = [];
      for (const hole of request.holes) {
        if ("kind" in hole) {
          // The structured form (Phase 52 chain composition): the shared
          // planner's revolved meridian per position (+ the threaded type's
          // ridge sweep), the hole scene's own axis/basis resolution — the
          // identical cut document regeneration composes.
          const axisDirection: readonly [number, number, number] =
            hole.datumAxis?.direction ??
            (hole.axis === 1
              ? ([1, 0, 0] as const)
              : hole.axis === 2
                ? ([0, 1, 0] as const)
                : ([0, 0, 1] as const));
          const basis = hole.datumAxis
            ? structuredHoleDatumInPlaneAxes(axisDirection)
            : structuredHoleWorldInPlaneAxes(
                hole.axis === 1 ? 1 : hole.axis === 2 ? 2 : 3,
              );
          const planned = planStructuredHoleCut({
            spec: hole.spec,
            positions: hole.positions.map((position) => ({
              u: position.x,
              v: position.y,
            })),
            axisDirection,
            inPlaneU: basis.u,
            inPlaneV: basis.v,
            bounds: measured.bounds,
          });
          if (!planned.ok) {
            throw new Error(
              `hole/specification-invalid: ${planned.problem.message}`,
            );
          }
          for (const position of planned.plan.positions) {
            const tool = await context.request("solid.revolve", {
              loop: position.revolveTool.loop,
              axis: position.revolveTool.axis,
              angle: position.revolveTool.angle,
              placement: position.revolveTool.placement,
            });
            tools.push(tool);
            if (position.threadTool !== undefined) {
              const thread = await context.request("solid.helixSweep", {
                loop: position.threadTool.loop,
                spine: position.threadTool.spine,
                placement: position.threadTool.placement,
              });
              tools.push(thread);
            }
          }
          continue;
        }
        const plan = planHoleCut({
          diameterMm: hole.diameterMm,
          depthMm: hole.depthMm,
          positionXMm: hole.positionXMm,
          positionYMm: hole.positionYMm,
          axis: hole.axis,
          bounds: measured.bounds,
        });
        const tool = await context.request("solid.extrude", {
          loop: [{ kind: "circle", center: [0, 0], radius: plan.toolRadiusMm }],
          height: mm(plan.toolHeightMm),
          direction: 1,
          placement: {
            rotation: {
              axis: plan.toolRotationAxis,
              angle: angle(plan.toolRotationAngleRad, "rad"),
            },
            translation: {
              x: mm(plan.toolTranslationMm[0]),
              y: mm(plan.toolTranslationMm[1]),
              z: mm(plan.toolTranslationMm[2]),
            },
          },
        });
        tools.push(tool);
      }
      const cut = await context.request("solid.subtract", {
        target: extrudedSolid,
        tools: tools.map((tool) => tool.solid),
      });
      const cutVolume = await context.request("solid.volume", {
        solid: cut.solid,
      });
      const epsilon = Math.max(
        1e-9,
        Math.abs(baseVolume.volume) * NOOP_EPSILON_RELATIVE,
      );
      if (cutVolume.volume >= baseVolume.volume - epsilon) {
        throw new Error(
          `The hole removed no material: ${chainHoleDescription(lastHole)} misses the solid (bounds [${measured.bounds.min.join(", ")}] → [${measured.bounds.max.join(", ")}]). Move holeX/holeY onto the solid or grow the diameter — the subtract would otherwise silently return it unchanged.`,
        );
      }
      holed = await measure(context, cut.solid);
      targetSolid = cut.solid;
    } catch (failure) {
      throw stageFailure("hole", lastHole.featureId, failure);
    }
  }

  // -- Stage 3: the target's topology snapshot ---------------------------
  // The snapshot stands at THIS dispatch's regeneration and is labeled with
  // the target body — the addresses `solid.fillet` consumes below are the
  // very ordinals the picking layer projects from this snapshot.
  let snapshot: TopologySnapshot;
  try {
    const topology = await context.request("solid.topology", {
      solid: targetSolid,
      bodyId: createBodyId(request.targetBodyId),
      regeneration: context.revision,
    });
    snapshot = topology.snapshot;
  } catch (failure) {
    throw stageFailure(
      "hole",
      request.holes[request.holes.length - 1]?.featureId ??
        request.baseFeatureId,
      failure,
    );
  }

  // -- Stage 4: the fillets (V3), each on the previous result ------------
  let filleted: PlateMeasurement | null = null;
  let latestSolid = targetSolid;
  const filletEdges: number[] = [];
  const filletRadii: number[] = [];
  for (const fillet of request.fillets) {
    try {
      const edges = await chainFilletEdges(
        context,
        fillet.selection,
        latestSolid === targetSolid ? snapshot : null,
        latestSolid,
        request.targetBodyId,
      );
      const rounded = await context.request("solid.fillet", {
        target: latestSolid,
        edges,
        radius: mm(fillet.radiusMm),
      });
      latestSolid = rounded.solid;
      filleted = await measure(context, latestSolid);
      filletEdges.push(...edges);
      filletRadii.push(fillet.radiusMm);
    } catch (failure) {
      throw stageFailure("fillet", fillet.featureId, failure);
    }
  }

  return {
    extruded,
    holed,
    filleted,
    snapshot,
    filletEdges,
    filletRadii,
  };
}
