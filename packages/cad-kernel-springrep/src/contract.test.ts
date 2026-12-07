/**
 * The shared kernel contract suite run against the SpringRep adapter
 * (integration sub-phase 2e) — the fifth consumer of
 * {@link defineKernelContractSuite}, after the fake reference kernel, the
 * Manifold adapter, the OCCT adapter, and the JSCAD adapter. The suite's
 * factory is synchronous (it is invoked inside each test) while the WASM
 * initialization is async, so the memoized Node runtime is awaited once at
 * module scope and the suite closes over the synchronous kernel
 * constructor bound to it. Every test still gets a FRESH kernel instance,
 * preserving per-instance ownership semantics.
 *
 * The per-kernel ordinal hints (fillet/chamfer/shell/localFace — required
 * for every address flag the kernel declares) are resolved through the
 * kernel's OWN `topologySnapshot` extension over a probe
 * `box(30, 20, 10)` at module scope: ordinals are per-regeneration
 * addresses of the kernel's snapshot walk, deterministic per primitive op
 * and dimensions (the wrapper's arena-is-the-walk discipline — the 2c
 * blend suite's probe precedent), so the probe's ordinals address every
 * fresh kernel's fixture box. Every analytic volume assertion inside the
 * suite verifies the transfer: a wrong edge or face would measure a
 * different removed volume.
 */

import { describe } from "vitest";
import { createBodyId, length } from "@slopcad/cad-core";
import { defineKernelContractSuite } from "@slopcad/cad-kernel/contract-suite";
import { unwrapKernelResult } from "@slopcad/cad-kernel";

import {
  type SpringrepKernel,
  createSpringrepNodeRuntime,
  springrepKernelFromRuntime,
} from "./index";

const runtime = await createSpringrepNodeRuntime();

/**
 * The fixture box's snapshot ordinals, resolved through the kernel's own
 * `topologySnapshot`: the vertical edges (length = the 10 mm height —
 * exactly 4 on the box) and the top z face (absolute centroid z = 10).
 */
const probeKernel: SpringrepKernel = springrepKernelFromRuntime(runtime);
const probe = unwrapKernelResult(
  probeKernel.createBox({
    width: length(30),
    depth: length(20),
    height: length(10),
    featureId: "contract.probe",
  }),
  "contract hint probe box",
);
const probeSnapshot = unwrapKernelResult(
  probeKernel.topologySnapshot(probe, {
    bodyId: createBodyId("body_contract_probe"),
    regeneration: 0,
  }),
  "contract hint probe snapshot",
);
const verticalEdges = probeSnapshot.entities
  .filter(
    (entity) =>
      entity.kind === "edge" &&
      Math.abs((entity.geometry.lengthMm ?? 0) - 10) < 1e-9,
  )
  .map((entity) => entity.ordinal);
const topFace = probeSnapshot.entities.find(
  (entity) =>
    entity.kind === "face" &&
    Math.abs((entity.geometry.centroidAbsoluteMm?.[2] ?? -1) - 10) < 1e-9,
)?.ordinal;
if (verticalEdges.length !== 4 || topFace === undefined) {
  throw new Error(
    `the contract hint probe walk found ${String(verticalEdges.length)} vertical edges and top face ${String(topFace)}`,
  );
}
const cornerEdge = verticalEdges[0];
const oppositeSecond = verticalEdges[2];
if (cornerEdge === undefined || oppositeSecond === undefined) {
  throw new Error("the contract hint probe walk is missing edge ordinals");
}

describe("springrep kernel contract", () => {
  defineKernelContractSuite(
    () => springrepKernelFromRuntime(runtime),
    "springrep",
    {
      // The probe box's vertical edge ordinals: one corner (the
      // single-edge removed prism) and two disjoint verticals (corners
      // whose removed regions do not interact — the pair fixtures'
      // analytic sum).
      fillet: {
        cornerEdge: [cornerEdge],
        oppositeEdges: [cornerEdge, oppositeSecond],
      },
      chamfer: {
        cornerEdge: [cornerEdge],
        oppositeEdges: [cornerEdge, oppositeSecond],
      },
      // The probe box's top z face — the 10 mm-extent opening the shell
      // fixtures require — and the same ordinal addressing the Phase 44
      // local face fixtures' moves and parallel-plane replaces.
      shell: { openFace: topFace },
      localFace: { topFace },
      // The helix touching-profile subset (contract.ts's coverage matrix
      // documents the overlap rule as "a PER-KERNEL subset rule, not a
      // contract-wide rejection" — this is its touching twin): the
      // upstream engine's screw battery refuses any profile that REACHES
      // the axis ("a screw sweep's profile reaches its axis") — touching
      // included, the refusal load-bearing for its coil-overlap math —
      // where the contract's battery deems touching legal (the revolve
      // precedent, which SpringRep's revolve honours). The structured
      // refusal refines to `kernel/profile-axis-crossing` with SpringRep's
      // message verbatim; the suite asserts exactly that answer.
      helix: { axisTouchingBuilds: false },
    },
  );
});
