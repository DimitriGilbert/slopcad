# Kernels

`@slopcad/cad-kernel` is the pluggable geometry-kernel abstraction. A
backend implements the `GeometryKernel` interface — primitives, profile
operations (extrude/revolve/sweep/loft), fillet/chamfer/shell/mirror,
booleans, transform, measurements, tessellation, dispose — behind opaque
solid handles, and declares what it can actually do through
`KernelCapabilities`. Five backends ship; the default is `springrep`, the
exact B-rep kernel every workbench, fixture session, preview, perf probe,
and standalone viewer boots unless a host pins another backend
explicitly. The complete workbench makes the pin a first-class control:
ONE route (`/workbench-complete`), three kernels — the `?kernel=` search
param seeds the boot, and the status row's selector and the command
palette's Kernel rows switch it in place (each re-executes the SAME
document on the new kernel; the retired `/workbench-complete-occt` route
is now `?kernel=occt`):

| Backend       | Package                         | Runtime                             | Role                                                                                                         |
| ------------- | ------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `springrep`   | `@slopcad/cad-kernel-springrep` | SpringRep WASM (~7.6 MB)            | **the default**: exact B-rep — fillet/chamfer/shell, local face ops, persistent topology, STEP-only exchange |
| `manifold`    | `@slopcad/cad-kernel-manifold`  | manifold-3d WASM (541 KB)           | the production mesh kernel (explicitly pinned fixtures and baselines)                                        |
| `opencascade` | `@slopcad/cad-kernel-occt`      | replicad-opencascadejs WASM (23 MB) | exact BREP: the surface-op family, intersection curves, IGES/`.brep` exchange — explicitly selectable        |
| `jscad`       | `@slopcad/cad-jscad`            | pure-JS `@jscad/modeling`           | the compatibility/reference backend, in-process                                                              |
| `fake`        | `@slopcad/cad-kernel`           | none                                | deterministic, dependency-free; the contract suite's reference                                               |

## The capability matrix

Read the flags from the kernels' own constants
(`packages/docs-examples/src/kernel/capabilities.ts` re-exports them; the
`/docs` page renders this table live):

| capability            | manifold | opencascade | springrep | jscad | fake |
| --------------------- | -------- | ----------- | --------- | ----- | ---- |
| booleans              | ✓        | ✓           | ✓         | ✓     | ✓    |
| transformTranslation  | ✓        | ✓           | ✓         | ✓     | ✓    |
| transformRotation     | —        | ✓           | ✓         | ✓     | —    |
| transformScale        | ✓        | ✓           | ✓         | ✓     | ✓    |
| exactPrimitiveVolumes | ✓        | ✓           | ✓         | ✓     | ✓    |
| exactBooleanVolumes   | ✓        | ✓           | ✓         | —     | —    |
| tightBooleanBounds    | ✓        | ✓           | ✓         | ✓     | —    |
| persistentTopology    | —        | ✓           | ✓         | —     | —    |
| sweep                 | —        | ✓           | ✓         | ✓     | ✓    |
| loft                  | —        | ✓           | ✓         | ✓     | ✓    |
| helix                 | —        | ✓           | ✓         | —     | ✓    |
| fillet                | —        | ✓           | ✓         | —     | ✓    |
| chamfer               | —        | ✓           | ✓         | —     | ✓    |
| shell                 | —        | ✓           | ✓         | —     | ✓    |
| thicken               | —        | ✓           | ✓         | —     | ✓    |
| extrudeTaper          | —        | ✓           | —         | ✓     | ✓    |
| mirror                | ✓        | ✓           | ✓         | ✓     | ✓    |
| surfaceArea           | ✓        | ✓           | ✓         | ✓     | ✓    |
| sheets                | —        | ✓           | ✓         | —     | —    |
| localFaceOps          | —        | ✓           | ✓         | —     | —    |
| surfaceOps            | —        | ✓           | —         | —     | —    |
| section               | ✓        | ✓           | ✓         | ✓     | ✓    |
| sweepWire             | —        | ✓ *         | ✓ *       | —     | ✓    |
| intersectionCurve     | —        | ✓           | —         | —     | —    |
| hiddenLineRemoval     | —        | ✓           | ✓         | —     | —    |

Phase 47 adds three curve-entity operations. `wire` — a curve entity's
deterministic polyline, length, and bounds
(`packages/cad-kernel/src/curve-geometry.ts`) — is PURE MATH, not an
engine capability: every backend delegates to the one shared evaluation,
so the results are byte-identical across kernels (pinned by the wire
equivalence tests) and the op carries no capability flag.
`sweepWire` sweeps a profile along a 3D wire spine with parallel
transport: the fake kernel answers the Cavalieri reference `V = A·L`
exactly (the analytic node), OCCT pipes the spine through
`BRepOffsetAPI_MakePipeShell` and SpringRep prisms the shared station
polyline through its native wire sweep — both `✓ *` their probed scope:
COLLINEAR spines pipe exact (pinned at the prism volume), curved spines
DECLINE structurally (OCCT's binding pipe over the G0 chordal station
spine yields inverted solids — negative volume against the reference;
see the prespike findings — the exact C2 spine waits on the binding's
`GeomAPI_Interpolate` point-array setter; SpringRep's curved-spine
request answers `kernel/unsupported-operation` from its own honesty
declines), and JSCAD/Manifold decline wholesale (no native sweep
primitive / the probed sweep verdict).
`intersectionCurve` sections a solid with a solid or a plane through
OCCT's `BRepAlgoAPI_Section`, walking the section edges' EXACT geometry
at the fixed uniform station rule (`BRepAdaptor_Curve.Value` — the
binding has no `GCPnts` deflection sampler, so the deterministic station
discipline IS the honest polyline); every other kernel declines
structurally (no exact section-edge geometry). The projected-curve
family is declined outright this phase: the probe found `ProjLib`
absent from the binding — the pinned vocabulary and probe note carry
forward to the surface phases.

Phase 53 adds the drawing-view operation. `drawingView` projects a
solid onto a view plane with EXACT hidden-line removal: OCCT answers
through `HLRBRep_Algo` + `HLRBRep_HLRToShape` (the probe record is the
prespike findings' Phase 53 addendum — camera-frame projector, the
2D-compound menu, the station-rule edge walk), and SpringRep answers
through its own exact HLR (`draw.hiddenLines`, chains in view-plane
model millimetres), while the fake, Manifold, and JSCAD kernels decline
structurally (`hiddenLineRemoval: false` — no engine-side occlusion
model). Callers needing a picture from a non-HLR kernel compose
cad-core's `edgesOverlayProjection` from `tessellate` output; its
geometry is fidelity-labelled `"edges-overlay"` (feature edges only,
every chain visible, no occlusion), never passed off as the
`"hlr-exact"` class the OCCT and SpringRep routes produce.

Every capability-gated decline answers the structured
`kernel/unsupported-operation` — Manifold's `sweep`, its `fillet`,
JSCAD's `shell`, Manifold's and JSCAD's `helix`, all of them — never a
silently wrong approximation. Phase 46's `section` (the arbitrary-plane
cut: the cut solid plus the cross-section face's area/centroid) is the
mirror precedent — every kernel implements it, each by its own honest
route: OCCT by one exact `BRepAlgoAPI_Cut` with a covering box and
exact BREP cap-face integration, the fake kernel by the analytic
cross-section polygon over its pristine-box subset (declining other
targets structurally) with the cut solid riding the split composition,
and the mesh kernels (Manifold, JSCAD) by the same covering-box
composition through their own exact booleans with the cap faces summed
over the cut solid's own boundary mesh — the mesh-tessellated-honest
band. SpringRep's section is exact like OCCT's: one engine half-space
cut yields the kept solid AND the cross-section face's exact
area/centroid. A plane that misses or grazes the target answers the
structured `kernel/section-empty` on every kernel, never a zero-area
face.
Phase 41's additions: the uniform
`transformScale` is the mirror precedent (every kernel implements it —
OCCT through `gp_Trsf.SetScale`, the mesh kernels through their affine
matrices); `thicken` (the CLOSED hollow, `MakeThickSolidByJoin`'s cavity
plus one exact cut on OCCT, the analytic box/sphere subset on the fake
kernel) declines on Manifold and JSCAD (no 3D offset — the shell
verdict); `extrudeTaper` (the draft wall-angle on `extrude`) builds on
OCCT (`BRepOffsetAPI_DraftAngle`, declining ellipse/spline loops per
shape — its face domain is planar/cylindrical) and the chord-model
kernels (the fake kernel's two-station inset loft, JSCAD's
`extrudeFromSlices` pair), while Manifold declines — its extrude's
uniform top-scale is a provably different solid, never a draft — and
SpringRep declines too (no extrude draft parameter and no exact
composition; the honest refusal, never the wrong plain prism).
The `helix` flag carries one per-kernel
subset twist: the fake kernel's analytic screw-solid model declines
OVERLAPPING turns (`kernel/helix-turn-overlap`) rather than
overcounting, while OCCT builds them — the general helical sweep is
OCCT territory (its ruled meridian stations sit at the derived
`sin(Δθ)/Δθ` chord band of the exact screw volume). SpringRep's screw
sweep carries the transported profile natively, so its volumes are the
EXACT closed form; it declines overlapping turns engine-native (the
fake kernel's subset discipline) and declines an axis-TOUCHING profile
(`kernel/profile-axis-crossing` — the wrapper's screw battery; the
per-kernel narrowing declared through the contract suite's
`axisTouchingBuilds: false` hint).
That discipline is the point of the flags: callers and suites branch on
the declaration upfront instead of discovering limits through failures.

## Derived coverage: the structured hole types (Phase 42)

The structured hole feature composes EXISTING ops — no new capability
flag — so its per-kernel coverage DERIVES from the flags above: every
type except the threaded one is one revolved meridian per position plus
one subtract (`revolve` + `booleans`, which every kernel implements),
and the threaded type adds Phase 40's ISO ridge sweep (`helix`):

| structured hole type                         | manifold | opencascade | springrep | jscad | fake |
| -------------------------------------------- | -------- | ----------- | --------- | ----- | ---- |
| straight / counterbore / countersink / taper | ✓        | ✓           | ✓         | ✓     | ✓    |
| threaded (pilot + ISO ridge)                 | —        | ✓           | ✓         | —     | ✓    |

The threaded decline is the bridge's capability gate (a feature
diagnostic naming the `helix` flag, before any geometry — the
mirror/scale precedent), not a per-call `kernel/unsupported-operation`.
Volumes: straight-edge meridians revolve to EXACT analytic
cylinders/cones on the fake kernel (Pappus closed form), OCCT (BREP),
and SpringRep (exact B-rep), with the mesh kernels inside their
documented sweep-angle chord band; the threaded ridge rides Phase 40's
exact screw-volume model, SpringRep's native screw sweep, and OCCT's
ruled band.

Phase 43's pattern & mirror completion adds NO new capability flags —
it needs none: the three new feature kinds (`patternFeature`,
`patternPath`, `patternFace`) and the mirror merge option are
FEATURE-LEVEL COMPOSITION over `transform`, `union`, and `mirror` —
contract operations every kernel already carries. The one capability
that gates is `transformRotation`, the existing flag: circular patterns
and the path pattern's tangent-follow orientation need real rotations,
and the bridge refuses structurally on a kernel that may ignore one
(the probed fake-kernel verdict) rather than silently stack copies —
the same gate Phase 26.8 established. `patternFace`'s boundary test is
the synthetic-face discipline (the target's own tessellation, filtered
to the referenced face's resolved plane), so it runs wherever
`tessellate` does; its face references resolve through the topology
view and the datum seam like `fillet`'s and `split`'s inputs.

## Booting a kernel

```ts
// In-process (Node or browser with the wasm:url pin):
import {
  createManifoldRuntime,
  manifoldKernelFromRuntime,
} from "@slopcad/cad-kernel-manifold";
const kernel = manifoldKernelFromRuntime(await createManifoldRuntime());

// SpringRep, the default kernel (Node form; the browser worker entry
// pins the committed artifact with Vite's `?url`):
import { createSpringrepKernel } from "@slopcad/cad-kernel-springrep";
const springrep = await createSpringrepKernel();

// The fake kernel needs nothing:
import { createFakeKernel } from "@slopcad/cad-kernel";
const fake = createFakeKernel();
```

The runtime is a per-JavaScript-context singleton; use one kernel per
bridge (and per regeneration run). Browser bundles pin the wasm asset
with `import wasmUrl from "manifold-3d/manifold.wasm?url"` and hand it
to `createManifoldRuntime({ locateFile: () => wasmUrl })` — the
consumer fixture and the `/docs` page both do exactly this; the
SpringRep worker entry pins its committed artifact the same `?url` way
(see `@slopcad/cad-kernel-springrep`'s `springrep-worker.web`).

## Switching the workbench's kernel

The workbench's session backend is BOOT-TIME configuration: the engine
boots one worker session per mount and the boot law is "remount the host
to change it" (`apps/web/src/cad-workbench/engine/session-boot.ts`).
`CompleteWorkbenchPage` turns that law into the product surface:

- the `?kernel=` search param seeds the boot (validated to the three
  bootable ids; `springrep` when absent or junk);
- the status row's kernel selector
  (`apps/web/src/cad-workbench/kernel-selector.tsx` — the reusable,
  engine-free radiogroup) and the palette's `Kernel` rows switch it,
  both through one writer that keys the workbench body on the backend id
  (the remount) and `history.replaceState`s the new `?kernel=`;
- the machine root publishes the boot as `data-kernel`, and the
  OCCT-booted root keeps its own id (`workbench-complete-occt-root`) so
  every locator keyed to the retired `/workbench-complete-occt` route
  keeps answering;
- a host may still pin the backend through the page's `backend` prop —
  the prop wins over the URL and the selector is then absent.

## Testing equality

`defineKernelContractSuite(createKernel, label, options?)` — from the
documented subpath `@slopcad/cad-kernel/contract-suite` — registers the
shared battery every conforming kernel runs (semantic, tolerance-based,
capability-aware; see [testing.md](testing.md)). Semantic assertion
helpers (`assertVolumeClose`, `assertBoundsEqual`,
`assertTessellationValid`, `expectKernelFailure`, `unwrapKernelResult`)
live on the main entry.

## The runnable example

`packages/docs-examples/src/kernel/primitives.ts` (the operation tour),
`src/kernel/capabilities.ts` (the matrix data), and
`src/contract-suite.test.ts` (the suite over a custom adapter).
