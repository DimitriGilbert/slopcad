/**
 * The session backend default's kernel-level proof (Phase 3 of the
 * SpringRep integration plan): the fixture sessions' DEFAULT backend is
 * now SpringRep, and this file shows what that default genuinely rides —
 * the SpringRep kernel answering over the worker protocol exactly as the
 * booted worker entry (`../worker-fixture/springrep-worker-entry`) wires
 * it, hosted in-process over the in-memory transport (the chain sibling's
 * precedent in `../cad-workbench/chain.test.ts`):
 *
 * - the backend registry pins: `sessionBackendOf()` with no argument
 *   answers the SpringRep declaration, and the explicit pins still answer
 *   Manifold and OCCT;
 * - a body round-trip: a box builds, measures exact, bounds tight, and
 *   tessellates into a structurally valid indexed mesh — the render
 *   fixture's draw input;
 * - a capability-gated refusal surfaces through the protocol: the
 *   surface-op family SpringRep declares `surfaceOps: false` for answers
 *   `worker/operation-failed` carrying `kernel/unsupported-operation` (the
 *   worker vocabulary's honest decline — the same seam a refused
 *   `intersectionCurve` rides at the workbench level, since the surface
 *   family's capability gate is the protocol-visible one), and the
 *   channel stays healthy after it;
 * - the topology extension the session's `documentTopology()` consumes
 *   rides the same hosted channel: a `solid.topology` answer carries the
 *   springrep kernel id and persistent topology.
 */

import { describe, expect, it } from "vitest";
import { createBodyId, length } from "@slopcad/cad-core";
import {
  WORKER_PROTOCOL_ERROR_CODES,
  createInMemoryTransportPair,
  createWorkerClient,
} from "@slopcad/cad-kernel";
import type { Tessellation, WorkerServer } from "@slopcad/cad-kernel";
import { hostSpringrepWorker } from "@slopcad/cad-kernel-springrep/springrep-worker";
import { SPRINGREP_KERNEL_CAPABILITIES } from "@slopcad/cad-kernel-springrep";

import { SPRINGREP_SESSION_BACKEND, sessionBackendOf } from "./session-backend";

describe("the fixture sessions' default backend (springrep)", () => {
  it("pins the springrep declaration as the session backend registry's default", () => {
    // No argument: the session boot's default — the SpringRep declaration,
    // pinned from the adapter's own capability constant.
    expect(sessionBackendOf()).toEqual(SPRINGREP_SESSION_BACKEND);
    expect(SPRINGREP_SESSION_BACKEND).toEqual({
      id: "springrep",
      tightBooleanBounds: SPRINGREP_KERNEL_CAPABILITIES.tightBooleanBounds,
    });
    expect(SPRINGREP_SESSION_BACKEND.tightBooleanBounds).toBe(true);
    // The explicit pins keep answering their own declarations (the
    // established baselines and the sweep-capable composition).
    expect(sessionBackendOf("manifold").id).toBe("manifold");
    expect(sessionBackendOf("occt").id).toBe("opencascade");
    expect(sessionBackendOf("springrep").id).toBe("springrep");
  });

  it("round-trips a body and tessellates it over the hosted default kernel", async () => {
    const transport = createInMemoryTransportPair();
    const server: WorkerServer = await hostSpringrepWorker({
      transport: transport.server,
    });
    const client = createWorkerClient({ transport: transport.client });
    try {
      const box = await client.request("solid.createBox", {
        width: length(30),
        depth: length(20),
        height: length(10),
      });
      expect(box.solid).toMatch(/^wsol_/);
      const volume = await client.request("solid.volume", {
        solid: box.solid,
      });
      expect(volume.volume).toBeCloseTo(6000, 9);
      // Tight bounds (the default backend's declaration the bounds
      // readout displays).
      const bounds = await client.request("solid.bounds", {
        solid: box.solid,
      });
      expect(bounds.bounds).toEqual({
        min: [0, 0, 0],
        max: [30, 20, 10],
      });
      const tessellated = await client.request("solid.tessellate", {
        solid: box.solid,
      });
      const tessellation: Tessellation = tessellated.tessellation;
      expect(tessellation.indices.length).toBeGreaterThan(0);
      expect(tessellation.indices.length % 3).toBe(0);
      expect(tessellation.positions.length % 3).toBe(0);
      const vertexCount = tessellation.positions.length / 3;
      for (const index of tessellation.indices) {
        expect(index).toBeGreaterThanOrEqual(0);
        expect(index).toBeLessThan(vertexCount);
      }
    } finally {
      client.close();
      server.close();
    }
  });

  it("surfaces a capability-gated refusal through the protocol and stays healthy", async () => {
    const transport = createInMemoryTransportPair();
    const server: WorkerServer = await hostSpringrepWorker({
      transport: transport.server,
    });
    const client = createWorkerClient({ transport: transport.client });
    try {
      const box = await client.request("solid.createBox", {
        width: length(2),
        depth: length(3),
        height: length(4),
      });
      // The surface-op family (`surfaceOps: false` — SpringRep's honest
      // capability declaration, the plan's disclosed regression against
      // OCCT-as-default) refuses through the worker protocol with the
      // kernel's structured unsupported code in the failure data.
      await expect(
        client.request("sheet.offset", {
          sheet: box.solid,
          distance: length(1),
        }),
      ).rejects.toMatchObject({
        name: "WorkerRequestFailure",
        error: {
          code: WORKER_PROTOCOL_ERROR_CODES.operationFailed,
          data: { kernelCode: "kernel/unsupported-operation" },
        },
      });
      // The channel stays healthy after the refusal: the default kernel
      // still answers, and its topology extension — the session's
      // documentTopology source — reports persistent springrep topology.
      const { snapshot } = await client.request("solid.topology", {
        solid: box.solid,
        bodyId: createBodyId("body_default_probe"),
        regeneration: 1,
      });
      expect(snapshot.kernelId).toBe("springrep");
      expect(snapshot.persistentTopology).toBe(true);
      expect(snapshot.entities.length).toBeGreaterThan(0);
    } finally {
      client.close();
      server.close();
    }
  });
});
