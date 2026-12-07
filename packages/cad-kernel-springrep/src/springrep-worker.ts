/**
 * The SpringRep worker hosting core (Phase 3 of the integration plan): the
 * twin of the Manifold and OpenCascade hosting cores, and like them the one
 * composition that turns a {@link WorkerTransport} end into a hosted
 * real-SpringRep responder.
 *
 * This module is the shared body of the environment-specific worker entries
 * (see `./springrep-worker.node` and `./springrep-worker.web`) and contains
 * zero protocol logic of its own: it awaits the SpringRep WASM runtime,
 * builds the kernel adapter over it, and hands both to the generic Phase
 * 10.2 server — the kernel-agnostic substrate reused as-is. The entries
 * differ only in how they acquire their channel end (`node:worker_threads`
 * `parentPort` vs the browser worker `self` scope) and how the runtime pins
 * the WASM asset (no pin under Node; `?url` + `springrepRuntimeFromWebUrl`
 * in the browser).
 *
 * The hosting extensions ride exactly as far as the adapter's surface goes
 * (`./springrep-kernel` — the twin of the OCCT host's direct delegations):
 * `step.import` / `step.export` execute here through this kernel's
 * `importStep` / `exportStep`, and `solid.topology` through its
 * `topologySnapshot` — each a direct delegation, the wire input passing
 * through verbatim. There is no BREP pair: SpringRep's exchange is
 * STEP-only (the plan's disclosed regression), so a `brep.import` /
 * `brep.export` request meets the server's structured unsupported answer,
 * the same honesty a non-importing kernel gives. Everything else — every
 * kernel-contract operation, the exact HLR `drawingView` included — is the
 * server's plain kernel dispatch.
 *
 * Initialization is asynchronous, and that is safe on a real channel for
 * the same reason it is on the twins: message ports buffer messages posted
 * before a listener subscribes, so requests sent while the WASM heap boots
 * are answered once the server subscribes here.
 */

import type {
  GeometryKernel,
  WorkerServer,
  WorkerTransport,
} from "@slopcad/cad-kernel";
import { createWorkerServer } from "@slopcad/cad-kernel";
import { fail, ok } from "@slopcad/cad-core";

import {
  type SpringrepTopologySnapshotOptions,
  springrepKernelFromRuntime,
} from "./springrep-kernel";
import {
  type SpringrepRuntime,
  createSpringrepNodeRuntime,
} from "./springrep-runtime";
import {
  STEP_EXPORT_ERROR_CODES,
  STEP_EXPORT_SCHEMAS,
  STEP_EXPORT_UNITS,
  type StepExportSchema,
  type StepExportUnit,
  parseStepExportOptions,
} from "./springrep-step";

/** Options of {@link hostSpringrepWorker}. */
export interface SpringrepWorkerHostOptions {
  /** The channel end the hosted server listens on and answers from. */
  readonly transport: WorkerTransport;
  /**
   * Creates the initialized WASM runtime. Defaults to
   * {@link createSpringrepNodeRuntime} (the Node artifacts' synchronous
   * CommonJS glue); the browser entry passes a
   * `springrepRuntimeFromWebUrl`-pinned variant. Injected so no entry needs
   * to touch the runtime brand.
   */
  readonly createRuntime?: () => Promise<SpringrepRuntime>;
}

/**
 * The wire-unit token a carrier layer (the worker protocol) hands an
 * exporter, narrowed to the writer's typed unit vocabulary — the fixed
 * writer carries exactly one name, and the settings parser below refuses
 * the rest with the structured `step-export/invalid-unit`.
 */
function isStepExportUnit(input: unknown): input is StepExportUnit {
  return (
    typeof input === "string" &&
    (STEP_EXPORT_UNITS as readonly string[]).includes(input)
  );
}

/**
 * The wire-schema token, narrowed to the writer's typed schema vocabulary
 * — the fixed writer carries exactly one name, and the settings parser
 * below refuses the rest with the structured `step-export/invalid-schema`.
 */
function isStepExportSchema(input: unknown): input is StepExportSchema {
  return (
    typeof input === "string" &&
    (STEP_EXPORT_SCHEMAS as readonly string[]).includes(input)
  );
}

/**
 * Hosts a real SpringRep kernel as a worker-protocol responder on the
 * given channel end. Resolves once the WASM runtime is initialized and the
 * server subscribed; requests that queued on the channel during
 * initialization are answered after it resolves.
 */
export async function hostSpringrepWorker(
  options: SpringrepWorkerHostOptions,
): Promise<WorkerServer> {
  const runtime = await (options.createRuntime ?? createSpringrepNodeRuntime)();
  const kernel = springrepKernelFromRuntime(runtime);
  const hostedKernel: GeometryKernel = kernel;
  return createWorkerServer({
    kernel: hostedKernel,
    transport: options.transport,
    // The Phase 2e extension executed here: this host's kernel imports
    // STEP, so the server's `step.import` operation executes here. The
    // model result narrows to its plain solids; the provenance literal
    // rides the wire result the server assembles.
    stepImport: (bytes) => {
      const imported = kernel.importStep(bytes);
      return imported.ok
        ? ok(imported.value.solids.map((ref) => ref.solid))
        : fail(imported.error);
    },
    // The export twin: this host's kernel exports STEP, so the server's
    // `step.export` operation executes here — owned solids (the session map
    // already resolved the ids) plus the wire's stringly unit/schema
    // settings narrowed to the typed options the fixed writer's own parser
    // validates, deterministic STEP bytes out.
    stepExport: (solids, settings) => {
      if (settings.unit !== undefined && !isStepExportUnit(settings.unit)) {
        return fail({
          code: STEP_EXPORT_ERROR_CODES.invalidUnit,
          message: `The export rejected unit "${settings.unit}"; the SpringRep writer is fixed to millimetres ("MM") and carries no unit selection.`,
          input: null,
        });
      }
      if (
        settings.schema !== undefined &&
        !isStepExportSchema(settings.schema)
      ) {
        return fail({
          code: STEP_EXPORT_ERROR_CODES.invalidSchema,
          message: `The export rejected schema "${settings.schema}"; the SpringRep writer is fixed to AP214 ("AP214IS") and carries no schema selection.`,
          input: null,
        });
      }
      // The guards above narrowed the wire tokens to the typed vocabulary,
      // so the settings spread into the parser's option form carries the
      // narrowed tokens (undefined stays out — the explicit-default form).
      const parsed = parseStepExportOptions({
        ...(settings.unit === undefined ? {} : { unit: settings.unit }),
        ...(settings.schema === undefined ? {} : { schema: settings.schema }),
      });
      return parsed.ok
        ? kernel.exportStep(solids, parsed.value)
        : fail(parsed.error);
    },
    // The Phase 2d topology extension: this kernel reports persistent
    // BREP topology, so `solid.topology` executes here — the browser's
    // edge-picking layer reads the snapshot's entities and addresses
    // `solid.fillet` / `solid.chamfer` / `solid.shell` by the same
    // ordinals. A direct delegation: the wire input's parsed body id and
    // regeneration pass through verbatim.
    topology: (solid, topologyOptions) =>
      kernel.topologySnapshot(solid, {
        bodyId: topologyOptions.bodyId,
        regeneration: topologyOptions.regeneration,
      } satisfies SpringrepTopologySnapshotOptions),
  });
}
