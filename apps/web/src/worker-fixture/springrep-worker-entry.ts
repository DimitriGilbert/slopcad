/**
 * The bundler-hosted entry of the real SpringRep worker for the fixture
 * sessions (Phase 3 of the integration plan): re-hosts
 * `@slopcad/cad-kernel-springrep`'s `springrep-worker.web` entry so the
 * module-worker URL stays a *relative* specifier — the one form the bundler
 * statically rewrites into its own worker chunk, complete with the pinned
 * committed SpringRep WASM asset (the Manifold entry's Phase 1.6 spike
 * pattern; see the entry's module doc for the hosting contract).
 */

import "@slopcad/cad-kernel-springrep/springrep-worker.web";
