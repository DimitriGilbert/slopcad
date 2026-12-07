/**
 * The Node entry of the SpringRep worker (Phase 3 of the integration plan):
 * runs inside a `node:worker_threads` thread and hosts the real SpringRep
 * kernel as a worker-protocol responder over the node transport adapter —
 * the twin of the Manifold and OpenCascade node entries.
 *
 * Composition only — `./springrep-worker` holds the shared hosting core;
 * the runtime needs no asset pin under Node (the CommonJS glue reads the
 * committed `.wasm` beside itself; see `./springrep-runtime`). Node 24
 * loads this file and the whole kernel graph as TypeScript source through
 * type stripping; `./node-springrep-worker` starts the thread with the one
 * resolve hook that makes the workspace's extensionless relative imports
 * loadable in a plain Node worker.
 *
 * Test-only thread echo: when `SLOPCAD_SPRINGREP_WORKER_ECHO_THREAD_ID` is
 * `1` (the channel factory's `echoThreadId` option), the entry posts one
 * plain non-protocol message — `{ slopcadSpringrepWorkerThreadId: <id> }`
 * — before hosting, so tests can prove over the real channel that
 * execution happens on the worker's thread and not their own. The message
 * carries no protocol shape and is dropped by every protocol endpoint's
 * parse boundary.
 */

import { parentPort, threadId } from "node:worker_threads";
import { createNodeWorkerTransport } from "@slopcad/cad-kernel";

import { hostSpringrepWorker } from "./springrep-worker";
import {
  NODE_SPRINGREP_WORKER_ECHO_ENV,
  NODE_SPRINGREP_WORKER_THREAD_ECHO_KEY,
} from "./node-springrep-worker";

const port = parentPort;
if (port === null) {
  throw new Error(
    "springrep-worker.node must run inside a worker thread: it answers on its parent port.",
  );
}
const transport = createNodeWorkerTransport(port);
if (process.env[NODE_SPRINGREP_WORKER_ECHO_ENV] === "1") {
  transport.send({ [NODE_SPRINGREP_WORKER_THREAD_ECHO_KEY]: threadId });
}
await hostSpringrepWorker({ transport });
