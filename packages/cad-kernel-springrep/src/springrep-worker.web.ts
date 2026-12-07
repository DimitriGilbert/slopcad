/**
 * The browser entry of the SpringRep worker (Phase 3 of the integration
 * plan): runs as a module Web Worker and hosts the real SpringRep kernel as
 * a worker-protocol responder over the web transport adapter — the twin of
 * the Manifold and OpenCascade web entries, with the same browser-specific
 * disciplines: the WASM asset pin, the synchronous buffering port
 * subscription, and the hosting-failure bridge that reports a dead boot
 * instead of leaving the channel silent.
 *
 * Composition only — `./springrep-worker` holds the shared hosting core.
 * The browser runtime pins the WASM asset exactly as the Manifold adapter's
 * Phase 1.6 spike proved necessary under Vite dependency optimization (and
 * the OCCT entry re-proved for its own asset): the entry imports the
 * committed artifact with Vite's `?url` — `import wasmUrl from
 * "../native/artifacts/web/springrep_wasm_bg.wasm?url"` — and hands the
 * bundler-emitted URL to `springrepRuntimeFromWebUrl`, because the
 * wasm-bindgen web glue's own `new URL("springrep_wasm_bg.wasm",
 * import.meta.url)` resolution breaks under bundling (the same engine
 * class of failure as manifold.js's; see `./springrep-runtime`).
 *
 * Apps host this entry with the bundler's module-worker syntax —
 * `new Worker(new URL("<path to this file>", import.meta.url),
 * { type: "module" })` — and wrap either end with
 * `createWebWorkerTransport` (see `@slopcad/cad-kernel`'s
 * `worker-web-transport`); the `/render` and workbench fixture sessions
 * reach it through the app's re-host entry
 * (`apps/web/src/worker-fixture/springrep-worker-entry.ts`), whose
 * relative-URL form is what the bundler statically rewrites into its own
 * worker chunk.
 *
 * ## A synchronous port subscription that buffers until the server is live
 *
 * The hosted server subscribes to the channel only after the WASM runtime
 * boots (its subscription awaits `springrepRuntimeFromWebUrl`), but
 * Chromium dispatches port messages to a module worker as soon as the
 * module graph starts evaluating — a request posted immediately after
 * `new Worker(...)` arrives long before the server's listener exists and
 * would be dispatched into the void, hanging the caller's first computation
 * forever (the failure the Phase 10 phase-level browser gate surfaced for
 * Manifold). The entry therefore subscribes synchronously during module
 * evaluation and buffers every message until the server goes live,
 * replaying the backlog in arrival order — a client may fire its first
 * request immediately after `new Worker(...)` with no readiness handshake,
 * mirroring the node channel's buffering semantics.
 *
 * Module evaluation completes synchronously: the hosting is *started*, not
 * awaited, and the WASM boot proceeds over the worker's normal event loop
 * while early requests buffer. A hosting failure cannot hang the channel:
 * the floated promise is caught, and while the thread can still speak the
 * failure is posted to the main thread as the boot-failure report (see
 * `@slopcad/cad-kernel`'s `worker-boot-failure-report`) — the marker
 * `bootWorkerChannel` settles every in-flight request terminally on, so the
 * hosting surface learns the failure and re-boots on the next exchange —
 * after which the entry closes itself. (Without the bridge the rejection
 * would stay inside this scope — an unhandled rejection with a channel that
 * never answers.)
 *
 * Unlike the Manifold and OpenCascade entries this one posts no boot
 * report: those reports exist because a `/perf` baseline and the
 * `/worker-occt` fixture pin their kernels' boot costs as documented,
 * load-bearing numbers, and no such baseline pins SpringRep yet — the
 * report module and its consuming surface land together when one does
 * (the twin discipline), not before.
 */

import type {
  WebWorkerMessagePort,
  WorkerTransport,
} from "@slopcad/cad-kernel";
import {
  isWebWorkerMessagePort,
  WORKER_BOOT_FAILURE_KEY,
} from "@slopcad/cad-kernel";

import wasmUrl from "../native/artifacts/web/springrep_wasm_bg.wasm?url";
import { hostSpringrepWorker } from "./springrep-worker";
import { springrepRuntimeFromWebUrl } from "./springrep-runtime";

/**
 * The dedicated-worker scope this entry needs: the message-port surface
 * plus `close()`, the self-termination the boot-failure bridge uses to
 * retire the thread once its report has crossed the channel.
 */
interface SelfCloseableWorkerScope extends WebWorkerMessagePort {
  close(): void;
}

function isSelfCloseableWorkerScope(
  input: unknown,
): input is SelfCloseableWorkerScope {
  if (!isWebWorkerMessagePort(input)) return false;
  return typeof (input as { readonly close?: unknown }).close === "function";
}

const scope: unknown = globalThis;
if (!isSelfCloseableWorkerScope(scope)) {
  throw new Error(
    "springrep-worker.web needs the dedicated worker message scope (postMessage/addEventListener/close on self).",
  );
}

/** Port messages that arrived before the hosted server subscribed. */
const backlog: unknown[] = [];
/** The live server's delivery sink, absent until it subscribes. */
let deliver: ((data: unknown) => void) | undefined;

const transport: WorkerTransport = {
  send(data: unknown): void {
    scope.postMessage(data);
  },
  onMessage(listener: (data: unknown) => void): () => void {
    deliver = listener;
    const queued = backlog.splice(0, backlog.length);
    for (const message of queued) {
      listener(message);
    }
    return () => {
      if (deliver === listener) {
        deliver = undefined;
      }
    };
  },
};

// Subscribed during module evaluation — nothing dispatched to this port is
// ever lost, including requests that raced the worker's own script fetch.
scope.addEventListener("message", (event: { readonly data: unknown }) => {
  const message = event.data;
  if (deliver === undefined) {
    backlog.push(message);
  } else {
    deliver(message);
  }
});

// Started, deliberately not awaited: module evaluation returns synchronously
// so the worker's event loop stays free for the WASM boot, while early
// requests buffer above. The `.catch` is the hosting-failure bridge: the
// rejection never fires the main thread's Worker `error` event, so it is
// reported as the boot-failure report — `bootWorkerChannel`'s marker for
// settling every in-flight request terminally — and the thread retires
// itself instead of lingering as a channel that never answers.
hostSpringrepWorker({
  transport,
  createRuntime: () => springrepRuntimeFromWebUrl(wasmUrl),
}).catch((error: unknown) => {
  const detail = error instanceof Error ? error.message : String(error);
  transport.send({
    [WORKER_BOOT_FAILURE_KEY]: `hosting the SpringRep kernel failed: ${detail}`,
  });
  scope.close();
});
