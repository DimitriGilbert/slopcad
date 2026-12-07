# SpringRep as the Default CAD Kernel — Integration Plan

**Goal**: Integrate [SpringRep](https://springcraft-ai.github.io/springrep/) (exact B-rep CAD kernel, pure Rust, MIT/Apache-2.0, v2.2.0) as a new kernel backend `@slopcad/cad-kernel-springrep`, make it the **default kernel at every selection point** (workbench, viewer, fixture sessions, previews, perf, standalone), and prove it with the repo's own gates (`pnpm run verify`, `pnpm test:session`).

**Execution model**: subagent-orchestration — per phase: implementer → validator → (fixer loop ≤3) → phase-wide validator for multi-sub-phase phases. No commits; the working tree is left for owner review.

---

## Background facts (verified)

- SpringRep ships as a Cargo crate only. **No npm package, no official WASM bindings** (npm 404; README silent on wasm). We author a `wasm-bindgen` wrapper ourselves.
- Local toolchain: cargo/rustc 1.97.1 ✓, `wasm32-unknown-unknown` target ✓, `wasm-bindgen-cli` ✗ (install in Phase 0).
- SpringRep module map covers the contract surface well: `primitive` (block/cylinder/sphere/torus/cone/ellipsoid), `sweep` (extrude/revolve/path/helix + rigid solid move), `loft`, `boolean` (union/difference/intersection), `blend` (fillet/chamfer, name-pair or direct-edge selection, shaped blends, shells, drafts), `edit` (face move/tilt/remove, hollow, grow, stretch), `sheet`/`sew`, `measure` (volume/area/mass/bbox), `mesh` (watertight CDT tessellation), `step` (AP214 read + write), `check`, `draw` (hidden-line), `pick`, `topo`, `math` (Frame/Vec2/Vec3/transforms).
- The repo has a documented new-kernel procedure: `docs/guides/custom-kernels.md`, reference adapters (`manifold-kernel.ts` 1695 L, `occt-kernel.ts` 6579 L, `jscad-kernel.ts` 1922 L), and a 3505-line shared contract suite (`packages/cad-kernel/src/contract-suite.ts`).
- Kernel selection is **per-call-site literals** (no registry): the flip points are enumerated in Phase 3/4 below.
- The workbench currently defaults to OCCT _because Manifold declines core features_ — SpringRep's B-rep surface is what makes it a credible workbench default.

## Binding architecture (design of record)

- New cargo crate `packages/cad-kernel-springrep/native/` (crate `springrep-wasm`) exposing **one JSON-command entry** `execute(cmd: &str) -> String` via wasm-bindgen, plus `version()`. The Rust side holds a solid arena (`HashMap<u32, Brep>` + monotonically increasing ids); commands deserialize (serde) into an enum covering the contract ops; results serialize to JSON (tessellation as flat number arrays; errors as structured `{ code, message }` matching `kernel/*` codes).
- Rationale: one FFI seam, versionable, matches the existing worker-protocol philosophy (JSON-safe data across boundaries), keeps typed surface on the TS side where the contract types live.
- Build: `cargo build --release --target wasm32-unknown-unknown` → `wasm-bindgen --target web` **and** `--target nodejs` into `src/wasm-web/` / `src/wasm-node/` (same `.wasm`, two glue files — mirrors the `.web.ts`/`.node.ts` convention of manifold/occt). Built artifacts **committed** (no CI); `native/build-wasm.sh` reproduces them; `Cargo.lock` committed; `wasm-bindgen-cli` version pinned to the crate's `wasm-bindgen` dep (script asserts the match).
- TS adapter seals the runtime exactly like `manifold-runtime.ts` does (`?url` + init/locateFile for web; direct import for node).

## Capability qualification matrix (research-verified, primary sources)

Contract-side requirements extracted from `capabilities.ts`/`contract.ts`/`contract-suite.ts` + OCCT's implementation; SpringRep side verified against docs.rs/springrep/2.2.0 function pages and the repo's `doc/design.md`. Key structural facts the adapter design leans on:

- **Selection model**: every topology-addressed op takes `(kind, ordinal)` into the target's topology snapshot; ordinals are per-regeneration addresses resolved from persistent references above the kernel. SpringRep maps cleanly: snapshot = walk of the `topo` arena (`solid_faces`, `edge_uses`, `partner`) with occurrence collapse; ordinals resolve to `FaceId`/`EdgeId` through the **same walk** (the discipline that makes OCCT's snapshot ordinals safe kernel-side addresses).
- **Persistent identity**: OCCT's `occt-name/1` schema is history-based construction names. SpringRep's native model is _stronger_: every face carries `BTreeSet<FaceName {feature, face}>`, with documented history rules (splits keep names, merges take unions, blends named by their op, lost faces vanish, reshaping keeps names; names never depend on geometry or arena order) and `pick::faces_named`/`edges_named` re-resolution. The adapter mints a `springrep-name/1` schema (`feature.face` strings; edge identity = sorted adjacent-face-name multiset, mirroring OCCT's `|`-joined convention) + `TopologyGeometryDescriptor` from `measure::face_area`/`face_centroid`/`edge_length`.

| Contract flag                                                    | OCCT (current default)          | SpringRep target                          | Route                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------- | ------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| booleans / transforms / mirror / measure / tessellate            | true                            | **TRUE**                                  | native; `transform_similar` accepts reflection; `mesh::tessellate` watertight by construction, `mesh::display` gives exact per-node normals                                                                                           |
| exactPrimitiveVolumes / exactBooleanVolumes / tightBooleanBounds | true                            | **TRUE**                                  | exact B-rep, Green's-theorem measure, tight `bbox`                                                                                                                                                                                    |
| sweep / loft / helix / sweepWire                                 | true (sweepWire collinear-only) | **TRUE**                                  | `sweep::along`/`along_curve`/`helix`, `loft(sections, ruled)`; curved-spine `sweepWire` likely _exceeds_ OCCT's probed scope                                                                                                          |
| fillet / chamfer                                                 | true                            | **TRUE**                                  | `blend::fillet`/`chamfer` + **`fillet_edges`/`chamfer_edges` direct-`EdgeId` form** — the ordinal→edge mapping risk is resolved by design                                                                                             |
| shell / thicken                                                  | true                            | **TRUE**                                  | `edit::shell(open: &[FaceId], thickness, Wall)`; empty open-list = closed hollow → `thicken` composes natively                                                                                                                        |
| extrudeTaper                                                     | true                            | **COMPOSE-OR-DECLINE**                    | no extrude parameter; `extrude` + `edit::draft` composition must hit the suite's 1e-9 prismatoid band or the flag declines — suite decides in 2e                                                                                      |
| section                                                          | true                            | **TRUE**                                  | covering-box boolean cut + `measure::section_area`/centroid                                                                                                                                                                           |
| localFaceOps (moveFace/replaceFace)                              | true                            | **TRUE**                                  | `edit::move_faces`(surface replacement), `move_faces_by`, `offset_faces`; oblique replaceFace via covering-box cut as OCCT does                                                                                                       |
| deleteFace                                                       | declined on every kernel        | **NATIVE CAPABILITY — declared declined** | `edit::delete_faces` heals exactly; but the contract suite mandates the universal decline — implementing it is a contract change requiring owner sign-off (recorded as follow-up, not scope)                                          |
| sheets                                                           | true                            | **TRUE**                                  | `sheet::from_faces`/`thicken`/`flipped`; sheet-variant sweeps = sweep → `from_faces`(side ids), names intact                                                                                                                          |
| surfaceOps (10-op family)                                        | true (per-op declines)          | **FALSE**                                 | trim/untrim/extend/offsetSheet/replaceFaceWithSheet absent from the public API; the suite's true-branch exact fixtures (trim 50 mm², extend 240, untrim 4πr², offset) are unpassable → the family declines per the honesty discipline |
| persistentTopology                                               | true                            | **TRUE**                                  | name model ≙ OCCT construction names; `springrep-name/1` + `TopologyView` + snapshot op over the worker protocol (`solid.topology`)                                                                                                   |
| intersectionCurve                                                | true                            | **FALSE**                                 | surface–surface intersection is a private module; `measure::section` covers solid⊕plane only; single boolean flag → whole op declines                                                                                                 |
| hiddenLineRemoval                                                | true                            | **TRUE**                                  | `draw::hidden_lines(bodies, direction, tolerance)` → visible/hidden polylines (orthographic, matching the contract's projector model)                                                                                                 |
| STEP                                                             | read + write                    | **TRUE**                                  | AP214 `step::read`/`write`, **face names survive the round-trip**                                                                                                                                                                     |
| IGES import / `.brep` exchange                                   | yes                             | **NO**                                    | STEP-only exchange (`codec` is a private bit-exact binary)                                                                                                                                                                            |

**Disclosed regressions vs OCCT-as-default** (the honest cost of the flip):

1. `surfaceOps: false` → the workbench sheet/surface feature family refuses structurally (`core-bridge.ts:1676` gates on `sheets ∧ surfaceOps`) — the sheet scene renders nothing, exactly as non-OCCT kernels behave today.
2. `intersectionCurve: false` → consumers lose exact intersection-curve output.
3. IGES and OpenCascade `.brep` import are gone; STEP remains (with names).

**Disclosed gains**: STEP round-trip carrying face names, mass properties (`measure::mass_properties`), cancellable operations (`ctx`), watertight-by-construction tessellation, a native delete-face-with-heal capability (locked behind the contract's universal decline — follow-up decision), and conformance-suite-validated exactness at 1e-7 mm.

## Capabilities policy

Truthful declarations per the contract's honesty discipline, **targeting exactly the matrix above**. Any op with no honest SpringRep equivalent is declared `false` and the refusal surfaces verbatim in the workbench — never a silent approximation. The contract suite (exact band 1e-9 relative volume / 1e-9 mm bounds for analytic claims; `CURVED_VOLUME_TOLERANCE = 0.05` for discretized ones) is the arbiter: declaring `true` but failing fixtures is worse than declining. Per-kernel ordinal hints into a fresh `box(30,20,10)` are REQUIRED for every address flag declared (fillet/chamfer/shell/localFaceOps) — "there is no cross-kernel ordinal convention… differ by design".

---

## Phase 0 — Environment bootstrap + native feasibility probe

Sequential. 1 implementer → 1 validator.

**Requirements**

1. `cargo install wasm-bindgen-cli` (pin the version installed; record it in `native/README.md` later in Phase 1).
2. Probe crate in a temp dir under `/tmp` (NOT in the repo): `cargo new springrep-probe`, `cargo add springrep@2.2`, write the official bracket example (`examples/bracket.rs` from the landing page, MIT/Apache-2.0 licensed), `cargo run --example bracket`.
3. **Hard gate from upstream**: output must be `volume 18276.001643 mm³`, `area 6452.128187 mm²`, `wrote bracket.step, 8 faces`. If it prints anything else: STOP and report — do not tweak geometry to force a match (upstream's explicit instruction).
4. Record: resolved springrep version, rustc, wasm-bindgen-cli version.

**Validation**: validator re-runs the probe from a clean target and confirms the exact expected output + toolchain versions. No repo files changed (except nothing — probe lives in /tmp).

## Phase 1 — WASM wrapper crate `packages/cad-kernel-springrep/native/`

Multi-sub-phase (sequential — same crate). After all sub-phases: phase-wide validator.

### 1a — Crate scaffold + core commands

- `native/Cargo.toml` (crate `springrep-wasm`; deps: `springrep = "2.2"`, `wasm-bindgen`, `serde`, `serde_json`; `[lib] crate-type = ["cdylib", "rlib"]`), `native/Cargo.lock`, `native/src/lib.rs` with: `execute()`/`version()` entry, command enum + serde, solid arena, error mapping to `kernel/*` codes, and commands: `solid.dispose`, `primitive.*` family, `solid.transform`/`solid.mirror` (rigid moves), `boolean.union/difference/intersection`, `measure.volume/area/bounds`, `mesh.tessellate` (flat positions/indices/normals), `solid.faceCount`, `check.check`.
- `native/build-wasm.sh` (release build; wasm-bindgen web + nodejs targets; version-match assertion), `native/README.md` (build + version pins).
- Rust unit tests (`cargo test`, native target) over the command protocol incl. the bracket sequence.

### 1b — Sweep/loft/wire family

- Commands: `sweep.extrude` (+ taper if `sweep` supports), `sweep.revolve`, `sweep.path`, `sweep.helix`, `loft.solid`, `wire.*` (KernelWire equivalents), `sweep.sweepWire`, `intersectionCurve` if honestly supportable (else omit and record the decline).
- Profile parsing from the contract's profile representation (segment loops) into `springrep::profile::Profile` — first loop outer, rest holes, named segments.

### 1c — Blend/edit/sheet family

- Commands: `blend.fillet` / `blend.chamfer` in **both** selection forms (face-name-pair and direct-edge via topology enumeration — expose `topo.edges` with adjacent face names so the TS side can map contract edge selectors), `blend.shell`, `edit.moveFace/tiltFace/replaceFace/deleteFace` (+ keep-result data), `edit.hollow`, `sheet.thicken`, `section` (planar section faces/wires) if honestly supportable.
- This is the highest-risk sub-phase (edge-selection semantics); the implementer MUST read `contract.ts` op docstrings for `FilletInput`/`ChamferInput`/`MoveFaceInput`/`DeleteFaceInput` semantics first and map them explicitly.

### 1d — STEP IO + wasm artifacts

- Commands: `step.write`, `step.read` (string ↔ solid id), `codec` untouched.
- Run `build-wasm.sh`; commit `src/wasm-web/` + `src/wasm-node/` outputs into the (Phase-2 scaffolded-later — for now `native/pkg-web/`, moved in Phase 2a) artifact location.
- Gate: `cargo test` green; `wasm-bindgen` outputs exist and load.

**Phase-wide validation (1)**: validator reads the whole crate, checks every command against `contract.ts` op semantics, re-runs `cargo test`, rebuilds wasm via the script, and runs a **Node smoke** (small script through the nodejs glue executing the bracket sequence; asserts volume/area to 1e-6 relative vs upstream's numbers).

## Phase 2 — TS package `packages/cad-kernel-springrep`

Multi-sub-phase (sequential — same adapter file). Phase-wide validator at the end. Every sub-phase runs `pnpm run check-types` + `pnpm run lint` (scoped) before done.

### 2a — Scaffold + backend id + runtime + core adapter

- `package.json` (`@slopcad/cad-kernel-springrep`, private, `type: module`, exports `.`/`./*` → `./src/*.ts`, deps `@slopcad/cad-core` + `@slopcad/cad-kernel` workspace:*), `tsconfig.json` (extends `@slopcad/config/tsconfig.base.json`, excludes `native/`), `vitest.config.ts` (`createTestConfig()`).
- Move/commit wasm artifacts under `src/wasm-web/`, `src/wasm-node/` (+ `.gitignore`-clean — artifacts ARE committed).
- `src/springrep-backend.ts` (`SPRINGREP_KERNEL_ID = "springrep"`); **register `"springrep"` in `KERNEL_BACKEND_IDS`** (`packages/cad-kernel/src/backend-ids.ts`) + extend `backend-ids.test.ts`.
- `src/springrep-runtime.ts` (web: `?url` pinning + init; node: nodejs glue import; singleton init guard), `src/springrep-commands.ts` (typed command/result union mirroring the Rust enum), `src/springrep-kernel.ts`: `createSpringrepKernel()` / `springrepKernelFromRuntime()` / `SPRINGREP_KERNEL_CAPABILITIES`, `createSolidTag()` WeakMap payload = `{ id }`, core ops (primitives, transforms, booleans, measure, tessellate, dispose).
- `src/wasm-smoke.test.ts` (bracket sequence through the node runtime; volume/area assertions).
- `knip.json`: ignoreDependencies entry for the engine artifacts (follow manifold precedent).

### 2b — Sweep/loft/wire/sheet adapter ops

- Sweep family (`sweep.along`/`along_curve`/`helix`), loft (ruled correspondence), `sweepWire` (collinear first; curved spine if honest), sheet bodies: `createSheet` five analytic patches, sheet-variant sweeps via sweep → `sheet::from_faces`(side ids), `sheet::thicken`/`flipped`.

### 2c — Blend/edit/shell/section adapter ops

- `blend.fillet`/`chamfer` via the **direct-`EdgeId`** forms; snapshot ordinals → `EdgeId`/`FaceId` resolution through the same occurrence-collapsed walk the snapshot producer uses (the OCCT `occtEntitiesAtOrdinals` discipline). `edit::shell` (open list) and the closed-hollow `thicken` composition; `moveFace`/`replaceFace` (parallel via surface replacement, oblique via covering-box cut); `deleteFace` answers the universal decline; `section` (covering-box cut + `measure::section_area`/centroid); extrudeTaper composition attempt (`extrude` + `edit::draft`) — keep only if the suite's 1e-9 prismatoid band passes, else decline.

### 2d — persistentTopology: snapshot + TopologyView + identity schema

- `solid.topology` snapshot op: occurrence-collapsed ordinal walk of the `topo` arena (`solid_faces`, `edge_uses`, `partner`, `beside`), `TopologyEntitySnapshot { kind, ordinal, identity, geometry }` per entity.
- `springrep-name/1` identity schema: faces = `feature.face` name strings; edges = sorted adjacent-face-name multiset (OCCT's `|`-joined convention); vertices = sorted face-name sets — derived from the native `FaceName` history rules (splits keep names, merges union, blends self-named).
- `TopologyGeometryDescriptor` minting (`measure::face_area`/`face_centroid`/`edge_length`, dual-anchored positions); `TopologyView` export; no-throw resolution semantics; snapshot consumed over the worker protocol exactly as `fixture-session.ts:680-706` does for OCCT.

### 2e — STEP IO + fixtures + capability constants + contract suite

- `step.read`/`step.write` adapter ops; `src/springrep-fixtures.ts` (`PLATE_WITH_HOLE`, `BOOLEAN_CHAIN` twins); frozen `SPRINGREP_KERNEL_CAPABILITIES` matching the qualification matrix; `src/contract.test.ts` running `defineKernelContractSuite` **with per-kernel ordinal hints** registered into a fresh `box(30,20,10)` (suite throws on misuse otherwise); `src/index.ts` public exports; the package's own `drawingView` test (`draw::hidden_lines`, orthographic).
- Fix suite failures (real ones — never weaken assertions; if an op can't pass honestly, capability-declare it false and record why).

**Phase-wide validation (2)**: validator reads the full adapter against the contract docstrings, verifies no `any`/slop, capability honesty vs actual implemented commands (declines answer `kernel/unsupported-operation` including on legal input), identity-schema stability across rebuilds, and runs the **full contract suite** + smoke + `pnpm run check-types`.

## Phase 3 — Worker hosting + session backend default

Sequential. Files:

- `src/springrep-worker.ts` (`hostSpringrepWorker`), `src/springrep-worker.web.ts`, `src/springrep-worker.node.ts`, `src/node-springrep-worker.ts` (mirror manifold set).
- `apps/web/src/worker-fixture/springrep-worker-entry.ts` (side-effect import).
- `apps/web/src/render-fixture/fixture-worker-boot.ts`: add the literal-URL branch (string literals inline — bundler requirement per module doc).
- `apps/web/src/render-fixture/session-backend.ts`: `FixtureSessionBackendId = "springrep" | "manifold" | "occt"`, `sessionBackendOf(backend = "springrep")`, `SPRINGREP_SESSION_BACKEND` pinning the adapter's capabilities const.
- `apps/web/src/render-fixture/fixture-session.ts:572`: default `options.backend ?? "springrep"` (+ fix the stale docstring above it).

**Validation**: targeted fixture-session tests + check-types + lint; a node test that boots the worker in-process and tessellates a body.

## Phase 4 — Flip every remaining default + copy/docs coherence

Sequential (≈15 small edits). Files:

- `apps/web/src/cad-workbench/CompleteWorkbenchPage.tsx:199` default `backend = "springrep"` (+ rewrite the explanatory doc comment).
- `apps/web/src/cad-workbench/complete-workbench.tsx:360` stale default doc; `workbench-engine.tsx:260` doc note.
- Hardcoded boots → springrep: `component-preview-session.ts:335`, `perf-measurements.ts:255`, `worker-fixture/WorkerFixturePage.tsx:71`, `viewer/viewer-standalone.tsx:21`.
- Home page: `routes/index.tsx:145` kernels count → 5; line ~93 body copy → SpringRep as the kernel.
- `packages/cad-components/src/kernel-cases.ts`: add springrep case.
- `packages/docs-examples/src/kernel/capabilities.ts`: `KERNEL_CAPABILITY_ROWS` + springrep row (real capability values).
- Docs: `docs/guides/kernels.md` backend table + default note; `docs/guides/custom-kernels.md` untouched (procedure doc).
- `AGENTS.md`: package table row for `packages/cad-kernel-springrep`; fix the "Manifold kernel backend (default)" line → SpringRep.
- WebMCP prose (not manifest keys): `apps/web/src/webmcp/cad-skill.ts:162`, `workbench-tools.ts` Manifold-topology notes — update to SpringRep-as-default truth.
- **Keep** explicitly-pinned OCCT/Manifold surfaces: `/worker-occt`, occt fixture pages — they remain as comparison/coverage surfaces (their pins are explicit, not defaults). `/workbench-complete-occt` was later retired in favor of the ONE-route kernel selector: `/workbench-complete?kernel=occt` boots the same composition under the same `workbench-complete-occt-root` id (the selector + the palette's Kernel rows switch it in place — see `CompleteWorkbenchPage`).

**Validation**: grep-level audit by validator that NO default selection point still resolves to a non-springrep backend; check-types + lint + format:check.

## Phase 5 — Cross-kernel suites, e2e session, surface, full gates

Sequential.

- `packages/cad-kernel-occt`: add `@slopcad/cad-kernel-springrep` devDep; extend `cross-kernel-equivalence.test.ts` + `cross-kernel-sweep-loft.test.ts` with springrep (semantic-agreement bands as with the others).
- e2e session (`apps/web/e2e-session/`): the default-backend stages now exercise springrep — update `session.spec.ts` stages/helper roots as needed (OCCT_ROOT stages stay for the pinned OCCT route). Adjust only what the default flip legitimately moves; no assertion weakening.
- `pnpm run surface:check` — regenerate the manifest ONLY if actual route/testid drift appears (expected: none, since we add no routes/testids; if the session spec adds any, regen + the diff is part of review).
- **Full gates**: `pnpm run verify` (check-types → lint → format:check → test → build) and `pnpm test:session`. Both must be green.
- Report: final capability matrix (springrep vs occt), wasm artifact size, any honest declines, files touched.

---

## Global constraints (every dispatch)

- NO-SLOP policy verbatim (no `any`/`as any`, no TODO/FIXME, no unused imports/vars, `import type` under verbatimModuleSyntax, import ordering, no placeholders/fake success).
- `pnpm` only; repo-root cwd; never start dev servers; never `git stash`/`reset --hard`/`clean`; **no commits or pushes** (owner reviews the tree).
- Never weaken a test assertion to pass; capability-honest declines instead of approximations.
- Gatekeeping before "done": Rust side `cargo test` + wasm build; TS side `pnpm run check-types` (+ scoped lint); final phases run the full `pnpm run verify`.
- tessellation buffer equality is never asserted (repo norm) — only semantic values + determinism.

## Risks / mitigations

| Risk                                                                                      | Mitigation                                                                                                  |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| wasm-bindgen cli/crate version mismatch                                                   | pinned versions + build-script assertion (1a)                                                               |
| Fillet edge-selection semantics                                                           | RESOLVED by research: `fillet_edges`/`chamfer_edges` direct-`EdgeId` form + ordinal walk (1c/2c)            |
| extrudeTaper composition (`extrude`+`edit::draft`) misses the 1e-9 prismatoid band        | suite decides in 2e; fallback is the honest `false` decline                                                 |
| persistentTopology ordinal/identity walk drift (snapshot producer ≠ kernel-side resolver) | single shared walk implementation for both, OCCT `occtEntitiesAtOrdinals` discipline; validator cross-reads |
| surfaceOps/intersectionCurve regressions vs OCCT                                          | disclosed up front in the matrix; the flip keeps OCCT routes pinned for comparison                          |
| Contract-suite op semantics drift                                                         | suite is the 2e gate; declines are explicit                                                                 |
| e2e baselines move with the default flip                                                  | Phase 5 owns session-spec updates; no assertion weakening                                                   |
| Node/vitest wasm loading                                                                  | dedicated nodejs-target glue + smoke test (1d/2a)                                                           |
| Bundle growth                                                                             | report size; no gate                                                                                        |

## Definition of done

1. `springrep` registered in `KERNEL_BACKEND_IDS`; full contract suite green on the new adapter at exactly the declared capability matrix (regressions `surfaceOps`/`intersectionCurve` decline structurally, never approximate).
2. Every default selection point resolves to springrep (workbench, fixture sessions, component preview, perf, worker fixture, standalone viewer, home copy, docs, AGENTS.md, WebMCP prose).
3. `pnpm run verify` ✓ and `pnpm test:session` ✓.
4. Working tree (uncommitted) contains the whole change; final report lists the as-built capability matrix vs the qualification matrix, declines, sizes, stats.
