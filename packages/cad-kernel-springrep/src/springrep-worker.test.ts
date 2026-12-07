/**
 * Real-worker integration tests (Phase 3 of the integration plan): the
 * hosting proof that only a real `node:worker_threads` thread can give —
 * the SpringRep kernel executes INSIDE the worker thread (its thread id
 * echoed over the channel, cross-checked against the factory's thread id
 * and this test's own), reached only through the worker protocol over the
 * node transport adapter, with every hosting extension the core wires
 * (`step.import` / `step.export` / `solid.topology`) exercised over the
 * wire.
 *
 * The kernel-behaviour twins live in the adapter suites (the contract
 * suite, the blends/STEP/topology tests judge the geometry); here the
 * judgements are the wire's: a body round-trips (box → tessellate → valid
 * Tessellation), a blend addresses its edge through a topology snapshot
 * pulled over the same channel (the workbench's own edge-picking flow),
 * STEP bytes export and re-import through one channel, and the missing
 * BREP pair answers the structured unsupported refusal — the honesty the
 * hosting surface must show, not the kernel's own codes.
 */

import { threadId as testThreadId } from "node:worker_threads";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBodyId, length } from "@slopcad/cad-core";
import { EXACT_VOLUME_TOLERANCE } from "@slopcad/cad-kernel/contract-suite";
import { WORKER_PROTOCOL_ERROR_CODES } from "@slopcad/cad-kernel";
import type { Tessellation, WorkerClient } from "@slopcad/cad-kernel";

import {
  createNodeSpringrepWorkerChannel,
  nodeSpringrepWorkerThreadEcho,
  type NodeSpringrepWorkerChannel,
} from "./node-springrep-worker";

const mm = (value: number) => length(value, "mm");

let channel: NodeSpringrepWorkerChannel;
let client: WorkerClient;

// Channel creation is synchronous: requests posted before the worker's
// WASM runtime finishes booting buffer on the port and are answered once
// the server subscribes, so no readiness handshake is needed.
beforeAll(() => {
  channel = createNodeSpringrepWorkerChannel({ echoThreadId: true });
  client = channel.client;
});

afterAll(async () => {
  await channel.close();
});

/** Asserts the wire tessellation is a structurally valid indexed mesh. */
function assertValidTessellation(tessellation: Tessellation): void {
  expect(tessellation.indices.length).toBeGreaterThan(0);
  expect(tessellation.indices.length % 3).toBe(0);
  expect(tessellation.positions.length % 3).toBe(0);
  const vertexCount = tessellation.positions.length / 3;
  for (const index of tessellation.indices) {
    expect(index).toBeGreaterThanOrEqual(0);
    expect(index).toBeLessThan(vertexCount);
  }
}

describe("the springrep worker over a real node worker channel", () => {
  it("hosts the kernel on a real worker thread, not the caller's, and round-trips a body", async () => {
    // The echo is posted by the worker entry before hosting starts and
    // crosses the real channel as plain non-protocol data.
    const echoed = new Promise<number>((resolve, reject) => {
      channel.transport.onMessage((data) => {
        const threadId = nodeSpringrepWorkerThreadEcho(data);
        if (threadId !== null) resolve(threadId);
      });
      setTimeout(
        () => reject(new Error("The worker never echoed its thread id.")),
        10_000,
      );
    });
    const reported = await echoed;
    // Identity, cross-checked three ways: the echo matches the thread the
    // factory created, that thread is a real worker thread, and it is not
    // the thread running this test (where an in-process kernel would
    // execute).
    expect(reported).toBe(channel.threadId);
    expect(channel.threadId).toBeGreaterThan(0);
    expect(reported).not.toBe(testThreadId);

    // And that thread's kernel genuinely answers over the channel: the
    // round-trip ends in a valid Tessellation (the mesh the render fixture
    // draws).
    const box = await client.request("solid.createBox", {
      width: mm(30),
      depth: mm(20),
      height: mm(10),
    });
    expect(box.solid).toMatch(/^wsol_/);
    const volume = await client.request("solid.volume", { solid: box.solid });
    expect(volume.volume).toBeCloseTo(6000, 9);
    const tessellated = await client.request("solid.tessellate", {
      solid: box.solid,
    });
    assertValidTessellation(tessellated.tessellation);
  }, 30_000);

  it("addresses a blend through a topology snapshot pulled over the same channel", async () => {
    const box = await client.request("solid.createBox", {
      width: mm(30),
      depth: mm(20),
      height: mm(10),
    });
    // The workbench's own flow: report the snapshot, pick an edge ordinal
    // from its measured geometry (a vertical edge — length equals the box
    // height), fillet by that ordinal. The wrapper's snapshot walk is
    // deterministic per primitive op, so the reported ordinal addresses the
    // fillet's own target on this thread.
    const { snapshot } = await client.request("solid.topology", {
      solid: box.solid,
      bodyId: createBodyId("body_worker_probe"),
      regeneration: 1,
    });
    expect(snapshot.kernelId).toBe("springrep");
    const verticalEdge = snapshot.entities.find(
      (entity) =>
        entity.kind === "edge" &&
        Math.abs((entity.geometry.lengthMm ?? 0) - 10) < 1e-9,
    );
    if (verticalEdge === undefined) {
      throw new Error("the snapshot reported no vertical edge.");
    }
    const rounded = await client.request("solid.fillet", {
      target: box.solid,
      edges: [verticalEdge.ordinal],
      radius: mm(3),
    });
    const volume = await client.request("solid.volume", {
      solid: rounded.solid,
    });
    // The removed prism r²(1−π/4)·L = 9(1−π/4)·10 off the 6000 box —
    // exact under the BREP integration, so the exact band holds over the
    // wire too.
    expect(
      Math.abs(volume.volume - (6000 - 9 * (1 - Math.PI / 4) * 10)),
    ).toBeLessThan(EXACT_VOLUME_TOLERANCE);
  }, 30_000);

  it("executes the STEP exchange extensions over the wire, and refuses BREP structurally", async () => {
    const box = await client.request("solid.createBox", {
      width: mm(2),
      depth: mm(3),
      height: mm(4),
    });
    const exported = await client.request("step.export", {
      solids: [box.solid],
    });
    expect(exported.data.byteLength).toBeGreaterThan(0);
    // The same channel re-imports the bytes into a provenance-marked solid
    // measuring the same exact volume.
    const imported = await client.request("step.import", {
      data: exported.data,
    });
    expect(imported.solids).toHaveLength(1);
    const ref = imported.solids[0];
    if (ref === undefined) throw new Error("the import minted no solid.");
    expect(ref.origin).toBe("imported-step");
    const volume = await client.request("solid.volume", { solid: ref.solid });
    expect(volume.volume).toBeCloseTo(24, 9);

    // SpringRep's exchange is STEP-only (the plan's disclosed regression):
    // the host wires no BREP pair, so the server answers the structured
    // unsupported refusal — a hosting fact, not a kernel code.
    await expect(
      client.request("brep.export", { solids: [box.solid] }),
    ).rejects.toMatchObject({
      error: {
        code: WORKER_PROTOCOL_ERROR_CODES.operationFailed,
        data: { kernelCode: "brep-export/unsupported" },
      },
    });
  }, 30_000);
});
