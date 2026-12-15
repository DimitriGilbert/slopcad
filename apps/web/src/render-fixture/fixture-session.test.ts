/**
 * The render fixture session's error-surface reset (review fix 08 F2): a
 * failed dispatch must not leave `data-error`/`#render-error` write-once —
 * the NEXT dispatch clears the error text synchronously (before any
 * settlement), and the status text derives "failed" only while the error
 * stands and nothing is in flight, mirroring the chain sibling's
 * discipline. Mutating the reset away (reverting `errorText = ""` at the
 * top of the dispatch form) turns the synchronous mid-dispatch assertions
 * red; mutating the status derivation turns the "failed"/"idle" pins red.
 *
 * The file also pins the boot-backend selection (Phase 3 of the SpringRep
 * integration): the DEFAULT boot constructs the springrep worker entry and
 * the explicit `"manifold"`/`"occt"` pins construct their own entries —
 * captured from the stubbed `Worker` constructor, the one observable the
 * mocked boot leaves real.
 *
 * The kernel boot and coordinator are mocked with controllable update
 * promises and a captured crash callback: the Worker construction and the
 * coordinator's request traffic are plumbing, while the surface
 * bookkeeping under test is the session's own synchronous state machine.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type * as KernelModule from "@slopcad/cad-kernel";
import { WorkerRequestFailure } from "@slopcad/cad-kernel";
import type { DocumentBodySceneRequest } from "../cad-workbench/document-scene";
import type { SceneDispatchOutcome } from "./fixture-session";
import type {
  BootedWorkerChannel,
  ComputationOutcome,
  StaleResultCoordinator,
  WorkerBootFailure,
  WorkerClient,
  WorkerCrashPort,
  WorkerOperationId,
  WorkerOperationInput,
  WorkerOperationResult,
  WorkerTransport,
} from "@slopcad/cad-kernel";

const controller = vi.hoisted(() => {
  const pending: {
    settleApplied(result?: unknown): void;
    failWith(failure: unknown): void;
  }[] = [];
  const crashCallbacks: Array<(failure: WorkerBootFailure) => void> = [];
  /** How the fake client answers one direct request. */
  type Respond = (operation: string, input: unknown) => Promise<unknown>;
  /** The default answer: a request that never settles. */
  const neverAnswers: Respond = () => new Promise(() => {});
  /** Every direct client request the session issued, in order. */
  const requests: { readonly operation: string; readonly input: unknown }[] =
    [];
  return {
    pending,
    crashCallbacks,
    requests,
    /** The coordinator's visible state (`null`: nothing settled yet). */
    visible: null as {
      readonly revision: number;
      readonly state: unknown;
    } | null,
    /** How the client answers one direct request. */
    respond: neverAnswers,
    reset(): void {
      pending.length = 0;
      crashCallbacks.length = 0;
      requests.length = 0;
      this.visible = null;
      this.respond = neverAnswers;
    },
    /** Fires the booted channel's crash callback (the boot's own report). */
    crash(message: string): void {
      const fire = crashCallbacks[0];
      if (fire === undefined) {
        throw new Error("no booted channel to crash");
      }
      fire({ kind: "error", message });
    },
  };
});

vi.mock("@slopcad/cad-kernel", async (importOriginal) => {
  const actual = await importOriginal<typeof KernelModule>();
  const revision = actual.createRevisionTag(1);
  const client: WorkerClient = {
    // The coordinator below is the fake the render dispatches talk to; only
    // the on-demand topology query talks to the client directly.
    request: <O extends WorkerOperationId>(
      operation: O,
      input: WorkerOperationInput<O>,
    ): Promise<WorkerOperationResult<O>> => {
      controller.requests.push({ operation, input });
      return controller.respond(operation, input) as Promise<
        WorkerOperationResult<O>
      >;
    },
    cancel: () => {},
    close: () => {},
  };
  const boot: BootedWorkerChannel = {
    worker: {
      postMessage: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      terminate: () => {},
    } satisfies WorkerCrashPort,
    transport: {
      send: () => {},
      onMessage: () => () => {},
    } satisfies WorkerTransport,
    client,
    dispose: () => {},
  };
  const coordinator: StaleResultCoordinator<unknown> = {
    currentRevision: () => revision,
    update: () =>
      new Promise<ComputationOutcome<unknown>>((resolve, reject) => {
        controller.pending.push({
          settleApplied: (result?: unknown) =>
            resolve({ outcome: "applied", revision, result }),
          failWith: reject,
        });
      }),
    // The visible state stays empty unless a test sets it: `settle()` then
    // exercises exactly the surface bookkeeping (counters, status, error
    // text) under test.
    visible: () =>
      controller.visible === null
        ? null
        : {
            revision: actual.createRevisionTag(controller.visible.revision),
            state: controller.visible.state,
          },
    drops: () => [],
    disposalFailures: () => [],
  };
  return {
    ...actual,
    bootWorkerChannel: (
      _port: WorkerCrashPort,
      onCrash: (failure: WorkerBootFailure) => void,
    ): BootedWorkerChannel => {
      controller.crashCallbacks.push(onCrash);
      return boot;
    },
    createStaleResultCoordinator: () => coordinator,
  };
});

import { bootRenderFixtureSession } from "./fixture-session";

const ROOT_ID = "fixture-session-test-root";
const STATUS_ID = "fixture-session-test-status";
const VOLUME_ID = "fixture-session-test-volume";
const ERROR_ID = "fixture-session-test-error";

function mountSurface(): HTMLElement {
  const root = document.createElement("div");
  root.id = ROOT_ID;
  root.innerHTML =
    `<span id="${STATUS_ID}"></span>` +
    `<span id="${VOLUME_ID}"></span>` +
    `<span id="${ERROR_ID}"></span>`;
  document.body.appendChild(root);
  return root;
}

function textOf(id: string): string {
  return document.getElementById(id)?.textContent ?? "";
}

/** Drains the microtask queue enough for `.then` settlement handlers. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
}

afterEach(() => {
  document.getElementById(ROOT_ID)?.remove();
  controller.reset();
  vi.unstubAllGlobals();
});

describe("bootRenderFixtureSession error-surface reset", () => {
  it("a failed dispatch surfaces the failure, and the next dispatch resets the error surface synchronously", async () => {
    // The session constructs a real `new Worker(...)` before the (mocked)
    // boot wraps it; jsdom has no Worker, so the constructor is stubbed —
    // the fake port above never receives traffic.
    vi.stubGlobal(
      "Worker",
      class {
        addEventListener(): void {}
        removeEventListener(): void {}
        postMessage(): void {}
        terminate(): void {}
      },
    );
    const root = mountSurface();
    const session = bootRenderFixtureSession(
      {
        rootId: ROOT_ID,
        statusId: STATUS_ID,
        volumeId: VOLUME_ID,
        errorId: ERROR_ID,
      },
      () => {},
    );

    // First dispatch FAILS: the failure's text lands on both error
    // surfaces and the status derives "failed" once nothing is in flight.
    session.dispatch(10);
    const failed = controller.pending[0];
    if (failed === undefined) {
      throw new Error("the dispatch never registered a controllable update");
    }
    failed.failWith(new Error("kernel rejected the plate"));
    await flushMicrotasks();
    expect(root.getAttribute("data-error")).toBe("kernel rejected the plate");
    expect(textOf(ERROR_ID)).toBe("kernel rejected the plate");
    expect(textOf(STATUS_ID)).toBe("failed");
    expect(root.getAttribute("data-in-flight")).toBe("0");

    // Second dispatch: the error surface resets SYNCHRONOUSLY at dispatch
    // time — before any settlement — and the status is "computing" while
    // the dispatch is in flight (not write-once, not stuck "failed").
    session.dispatch(11);
    expect(root.getAttribute("data-error")).toBe("");
    expect(textOf(ERROR_ID)).toBe("");
    expect(textOf(STATUS_ID)).toBe("computing");
    expect(root.getAttribute("data-in-flight")).toBe("1");

    // Its success settles the dispatch: status returns to "idle" and the
    // error surfaces stay clear.
    const recovered = controller.pending[1];
    if (recovered === undefined) {
      throw new Error(
        "the recovery dispatch never registered a controllable update",
      );
    }
    recovered.settleApplied();
    await flushMicrotasks();
    expect(textOf(STATUS_ID)).toBe("idle");
    expect(root.getAttribute("data-error")).toBe("");
    expect(root.getAttribute("data-in-flight")).toBe("0");
    expect(root.getAttribute("data-dispatched")).toBe("2");
    expect(root.getAttribute("data-settled")).toBe("2");

    session.dispose();
  });

  it("a crashed channel shows failed status until the next dispatch resets the surface", async () => {
    vi.stubGlobal(
      "Worker",
      class {
        addEventListener(): void {}
        removeEventListener(): void {}
        postMessage(): void {}
        terminate(): void {}
      },
    );
    const root = mountSurface();
    const session = bootRenderFixtureSession(
      {
        rootId: ROOT_ID,
        statusId: STATUS_ID,
        errorId: ERROR_ID,
      },
      () => {},
    );

    // The boot's crash report lands on the same surface, and the status
    // derivation reports "failed" while the error stands with nothing in
    // flight (the pre-fix surface said "idle" here).
    controller.crash("the worker entry failed to load");
    expect(root.getAttribute("data-error")).toBe(
      "worker channel failed (error): the worker entry failed to load",
    );
    expect(textOf(STATUS_ID)).toBe("failed");
    expect(root.getAttribute("data-in-flight")).toBe("0");

    // The recovery path is the same discipline: the next dispatch clears
    // the crash text synchronously (its failure — if any — replaces it).
    session.dispatch(10);
    expect(root.getAttribute("data-error")).toBe("");
    expect(textOf(STATUS_ID)).toBe("computing");
    const postCrash = controller.pending[0];
    if (postCrash === undefined) {
      throw new Error("the post-crash dispatch registered no update");
    }
    postCrash.failWith(new Error("late refusal"));
    await flushMicrotasks();
    expect(root.getAttribute("data-error")).toBe("late refusal");
    expect(textOf(STATUS_ID)).toBe("failed");

    session.dispose();
  });

  it("the default boot constructs the springrep worker entry, and the explicit pins still select their backends", () => {
    // The default-flip proof at the construction site (Phase 3): the
    // session's Phase 3 default backend boots the springrep worker entry —
    // the bundler-critical INLINE-literal branch of `./fixture-worker-boot`
    // — while the explicit pins (`"manifold"` — the pin a byte-determinism
    // baseline must pass, though none exists yet — and `"occt"` for the
    // sweep-capable composition) still construct their own entries. jsdom
    // has no Worker, so the constructor is a capturing stub; the (mocked)
    // boot never drives it.
    const constructed: { readonly url: URL; readonly type: string }[] = [];
    vi.stubGlobal(
      "Worker",
      class {
        constructor(url: URL, options?: { readonly type?: string }) {
          constructed.push({ url, type: options?.type ?? "classic" });
        }
        addEventListener(): void {}
        removeEventListener(): void {}
        postMessage(): void {}
        terminate(): void {}
      },
    );
    const targets = {
      rootId: ROOT_ID,
      statusId: STATUS_ID,
      volumeId: VOLUME_ID,
      errorId: ERROR_ID,
    };

    const defaultSession = bootRenderFixtureSession(targets, () => {});
    const defaultBoot = constructed[constructed.length - 1];
    if (defaultBoot === undefined) {
      throw new Error("the default boot constructed no worker");
    }
    expect(
      defaultBoot.url.pathname.endsWith(
        "worker-fixture/springrep-worker-entry.ts",
      ),
    ).toBe(true);
    expect(defaultBoot.type).toBe("module");
    defaultSession.dispose();

    const manifoldSession = bootRenderFixtureSession(targets, () => {}, {
      backend: "manifold",
    });
    const manifoldBoot = constructed[constructed.length - 1];
    if (manifoldBoot === undefined) {
      throw new Error("the manifold boot constructed no worker");
    }
    expect(
      manifoldBoot.url.pathname.endsWith(
        "worker-fixture/manifold-worker-entry.ts",
      ),
    ).toBe(true);
    manifoldSession.dispose();

    const occtSession = bootRenderFixtureSession(targets, () => {}, {
      backend: "occt",
    });
    const occtBoot = constructed[constructed.length - 1];
    if (occtBoot === undefined) {
      throw new Error("the occt boot constructed no worker");
    }
    expect(
      occtBoot.url.pathname.endsWith("worker-fixture/occt-worker-entry.ts"),
    ).toBe(true);
    occtSession.dispose();
  });

  it("the document dispatch reports per-body verdicts and clears on success", async () => {
    vi.stubGlobal(
      "Worker",
      class {
        addEventListener(): void {}
        removeEventListener(): void {}
        postMessage(): void {}
        terminate(): void {}
      },
    );
    const root = mountSurface();
    const outcomes: SceneDispatchOutcome[] = [];
    const session = bootRenderFixtureSession(
      {
        rootId: ROOT_ID,
        statusId: STATUS_ID,
        volumeId: VOLUME_ID,
        errorId: ERROR_ID,
      },
      () => {},
      { onSceneOutcome: (outcome) => outcomes.push(outcome) },
    );
    // A plain extrude body request (the verdict seam only reads ids and
    // kinds — the computation is the mocked coordinator's business).
    const bodies: readonly DocumentBodySceneRequest[] = [
      {
        bodyId: "body_one",
        scene: {
          kind: "extrude",
          request: {
            loop: [
              {
                kind: "line",
                start: [0, 0] as const,
                end: [10, 0] as const,
              },
              {
                kind: "line",
                start: [10, 0] as const,
                end: [10, 10] as const,
              },
              {
                kind: "line",
                start: [10, 10] as const,
                end: [0, 0] as const,
              },
            ],
            placement: {
              rotation: {
                axis: [0, 0, 1] as const,
                angle: {
                  dimension: "angle" as const,
                  unit: "rad" as const,
                  value: 0,
                },
              },
              translation: {
                x: { dimension: "length", unit: "mm", value: 0 },
                y: { dimension: "length", unit: "mm", value: 0 },
                z: { dimension: "length", unit: "mm", value: 0 },
              },
            },
            distanceMm: 10,
            bodyId: "body_one",
          },
        },
      },
    ];
    session.dispatchDocument(bodies, new Set(["body_one"]));

    // The pass settles with ONE refused body: its structured refusal rides
    // the verdict seam verbatim, and no success verdict clears it.
    const failed = controller.pending[0];
    if (failed === undefined) {
      throw new Error("the document dispatch registered no update");
    }
    failed.settleApplied({
      measurement: {
        failures: [
          { bodyId: "body_one", scene: "extrude", failure: new Error("boom") },
        ],
      },
    });
    await flushMicrotasks();
    expect(outcomes).toEqual([
      { ok: false, scene: "extrude", bodyId: "body_one", text: "boom" },
    ]);
    expect(root.getAttribute("data-dispatched")).toBe("1");

    // A fully built pass reports the success once — clearing the refusal.
    session.dispatchDocument(bodies, new Set(["body_one"]));
    const recovered = controller.pending[1];
    if (recovered === undefined) {
      throw new Error("the recovery dispatch registered no update");
    }
    recovered.settleApplied({ measurement: { failures: [] } });
    await flushMicrotasks();
    expect(outcomes[1]).toEqual({
      ok: true,
      scene: "extrude",
      bodyId: "body_one",
    });

    session.dispose();
  });

  it("queries the visible document scene's topology only on demand", async () => {
    vi.stubGlobal(
      "Worker",
      class {
        addEventListener(): void {}
        removeEventListener(): void {}
        postMessage(): void {}
        terminate(): void {}
      },
    );
    mountSurface();
    const session = bootRenderFixtureSession(
      {
        rootId: ROOT_ID,
        statusId: STATUS_ID,
        volumeId: VOLUME_ID,
        errorId: ERROR_ID,
      },
      () => {},
    );
    // Nothing settled: no inventory, and no request issued.
    expect(await session.documentTopology()).toBeNull();
    // A settled single-solid scene carries no document solids.
    controller.visible = {
      revision: 4,
      state: { measurement: { tessellation: { indices: [], positions: [] } } },
    };
    expect(await session.documentTopology()).toBeNull();
    expect(controller.requests).toEqual([]);

    // A settled document scene: one snapshot per computed solid, labeled
    // with its body id at the visible revision; a declined body is absent.
    controller.visible = {
      revision: 4,
      state: {
        measurement: {
          solids: [
            { bodyId: "body_box", solid: "wsol_1" },
            { bodyId: "body_round", solid: "wsol_2" },
          ],
        },
      },
    };
    controller.respond = (operation, input) => {
      expect(operation).toBe("solid.topology");
      const { bodyId } = input as { readonly bodyId: string };
      return bodyId === "body_round"
        ? Promise.reject(
            new WorkerRequestFailure({
              code: "worker/operation-failed",
              message: "declined",
            }),
          )
        : Promise.resolve({ snapshot: { bodyId, probe: true } });
    };
    const inventory = await session.documentTopology();
    expect(controller.requests).toEqual([
      {
        operation: "solid.topology",
        input: { solid: "wsol_1", bodyId: "body_box", regeneration: 4 },
      },
      {
        operation: "solid.topology",
        input: { solid: "wsol_2", bodyId: "body_round", regeneration: 4 },
      },
    ]);
    expect(inventory?.revision).toBe(4);
    expect([...(inventory?.snapshots.keys() ?? [])]).toEqual(["body_box"]);
    expect(inventory?.snapshots.get("body_box")).toEqual({
      bodyId: "body_box",
      probe: true,
    });
    session.dispose();
  });
});
