# springrep-wasm (native/)

The wasm-bindgen wrapper crate around the [SpringRep](https://crates.io/crates/springrep)
exact B-rep kernel — one of slopcad's geometry-kernel backends. The TypeScript
adapter (built in a later phase) calls **one** entry, `execute(json_command)`,
and reads one JSON response back; all kernel state lives in this crate's two
arenas — solids (`Brep`s) and wires (spine polylines). Written entirely in
safe Rust.

## Version pins (the toolchain this glue is generated with)

| Tool                 | Version                  |
| -------------------- | ------------------------ |
| rustc                | 1.97.1                   |
| wasm-bindgen-cli     | **0.2.130**              |
| `springrep` crate    | 2.2.1 (dep range `2.2`)  |
| `wasm-bindgen` crate | **=0.2.130** (exact pin) |

The wasm-bindgen **crate** pin must equal the wasm-bindgen-**cli** version —
the glue reads the wasm ABI, and a mismatch misreads it. `build-wasm.sh`
asserts the match and fails loudly otherwise. `Cargo.lock` is committed so
`springrep` resolves identically everywhere.

## Build

```sh
cd packages/cad-kernel-springrep/native
./build-wasm.sh
```

The script: asserts `wasm-bindgen --version` matches the Cargo.toml pin →
`cargo build --release --target wasm32-unknown-unknown` → generates BOTH glue
flavors from the same `.wasm` — `pkg-web/` (`--target web`) and `pkg-node/`
(`--target nodejs`) — mirroring the manifold backend's `.web.ts`/`.node.ts`
convention → copies the glue into the COMMITTED artifacts:

| Path              | Contents                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| `artifacts/web/`  | `springrep_wasm.js`, `springrep_wasm_bg.wasm`, `springrep_wasm.d.ts` — the `--target web` ES-module glue |
| `artifacts/node/` | the same trio from `--target nodejs`, PLUS a `{"type": "commonjs"}` `package.json` marker                |

`target/` and `pkg-*` stay build intermediates (gitignored); `artifacts/` is
committed and is what the TS adapter and the smoke load.

### Why the CommonJS marker in `artifacts/node/`

The repo root `package.json` says `"type": "module"`, and the
wasm-bindgen **nodejs** glue is CommonJS — it uses `__dirname` and
`require('fs')` to load `springrep_wasm_bg.wasm` synchronously. The marker
file makes Node treat `artifacts/node/springrep_wasm.js` as CommonJS, which
is what lets an ESM scope load it via `createRequire(...)` — and what lets
vitest load it at all.

### Reproducing the artifacts

`./build-wasm.sh` is the regeneration path, and it is deterministic given
the pinned toolchain — but a wasm rebuild is NOT guaranteed bit-identical
across machines or toolchain updates (LLVM codegen may differ between rustc
builds). The COMMITTED artifacts are the source of truth; run the script to
regenerate them deliberately (and commit the diff when it changes).

Committed sizes (wasm-bindgen 0.2.130, rustc 1.97.1, springrep 2.2.1):

| File                                    | Bytes     |
| --------------------------------------- | --------- |
| `artifacts/web/springrep_wasm_bg.wasm`  | 7 928 550 |
| `artifacts/web/springrep_wasm.js`       | 8 538     |
| `artifacts/web/springrep_wasm.d.ts`     | 2 862     |
| `artifacts/node/springrep_wasm_bg.wasm` | 7 928 550 |
| `artifacts/node/springrep_wasm.js`      | 4 963     |
| `artifacts/node/springrep_wasm.d.ts`    | 1 398     |
| `artifacts/node/package.json`           | 23        |

### The post-build smoke

```sh
cd packages/cad-kernel-springrep
node native/smoke-bracket.mjs
```

(any working directory works — the glue resolves relative to the script).

Walks the upstream SpringRep `examples/bracket.rs` sequence through the REAL
committed wasm (`artifacts/node`) over the JSON protocol — extrude the
60×40×8 plate, extrude the Ø12 bore from below, `boolean.difference`,
`blend.fillet` of the (plate.end, bore wall) rim resolved through
`solid.topology` names, then measure — and pins upstream's own printed
values (`volume  18276.001643 mm³`, `area  6452.128187 mm²`, 8 faces, to
1e-6 relative), then round-trips the bracket through `step.write` /
`step.read` and pins volume, area and the face-name set exactly. It exits
non-zero on any mismatch; run it after every `./build-wasm.sh`.

Tests run on the native target (the `rlib` crate-type exists for exactly
this):

```sh
cargo test
```

## Units

Millimetres everywhere — inputs, volumes (mm³), areas (mm²), bounds,
deflections. No conversion happens in this wrapper.

## Input magnitude limits

The wrapper caps input magnitudes whose naive acceptance would demand
unbounded work or memory (sampling and pair-testing grow as 1/deflection
and N², with no internal floors upstream; on the wasm32 target `usize` is
32-bit and division counts saturate the cast at 2³²). Every cap is a
structured `kernel/invalid-input` refusal naming the offending field, its
value, and the constant:

| Constant                      | Value     | Guards                                                                                                    |
| ----------------------------- | --------- | --------------------------------------------------------------------------------------------------------- |
| `PROFILE_MAX_ASPECT_RATIO`    | 1e6       | an ellipse-family segment's `max(radiusX/radiusY, radiusY/radiusX)`                                       |
| `MAX_PROFILE_CHORD_DIVISIONS` | 1 000 000 | one ellipse-family segment's chord divisions in the loft compatibility tessellation (belt-and-suspenders) |
| `MAX_HELIX_TURNS`             | 10 000    | `spine.turns` on `sweep.helix` (allocation grows linearly in turns)                                       |
| `MAX_PATH_SEGMENTS`           | 10 000    | a `sweep.path` chain's segment count (quadratic chord-pair battery)                                       |
| `MAX_WIRE_STATIONS`           | 10 000    | a `sweep.sweepWire` spine's station count (the same quadratic battery)                                    |
| `MIN_TESSELLATE_LINEAR_MM`    | 1e-4      | `solid.tessellate`'s `linear` deflection floor                                                            |
| `MIN_TESSELLATE_ANGULAR_RAD`  | 1e-3      | `solid.tessellate`'s `angular` deflection floor                                                           |
| `MIN_HIDDENLINE_TOLERANCE_MM` | 1e-4      | `draw.hiddenLines`' sampling `tolerance` floor                                                            |

## Command protocol

Request:

```json
{ "op": "<dotted.op.name>", "args": { ... } }
```

Success response: `{"ok": true, "result": { ... }}`. Failure response:
`{"ok": false, "error": {"code": "<kernel/*-code>", "message": "<detail>"}}`.
Malformed JSON, an unparseable argument shape, or an unknown op answer
`kernel/invalid-request`. Structured `Result`s are the primary defense
everywhere: every fallible step — in springrep and in this wrapper's guards
— returns an error rather than panicking. `execute` additionally wraps
dispatch in `catch_unwind`, which catches an unexpected internal panic on
the native target (where `cargo test` runs) and answers `kernel/numerical`
with its message; on `wasm32-unknown-unknown` the crate builds with
`panic = "abort"` (unwind is unavailable on stable for that target), so an
internal panic there lowers to an unreachable trap the host catches as a
`WebAssembly.RuntimeError` — the instance is NOT torn down, and because
dispatch runs inside the arena's `with_borrow_mut`, the trap leaves the
`RefCell` borrow flag set: every subsequent `execute` on the same runtime
fails identically until the runtime is discarded (the boundary is a
native-target safety net, not a wasm recovery). Solid handles are `u32` ids
minted monotonically from 1 and never reused; `solid.dispose` releases one,
and every op referencing a handle validates it against the arena. Wire
handles live in a SEPARATE monotonic `u32` space of their own (minted by
`wire.create`, released by `wire.dispose`): a wire id names a wire and a
solid id names a solid, never each other.

Every op that produces a solid answers `{"solid": <id>, "faces": <count>}`
and leaves its inputs untouched (transform/mirror/booleans clone their
sources — the contract's pure-function discipline). The STEP exchange family
is the documented exception: `step.read` answers one entry per minted solid
plus the union and the rejections, and `step.write` answers the file text,
minting nothing.

### Units and the profile vocabulary

Phase 1a's primitives take canonical numbers; so does the sweep/loft/wire
family: lengths in millimetres, angles in radians, dimensionless vectors as
finite arrays — the TS adapter canonicalizes the contract's dimensional
values (`LengthValue`/`AngleValue`) before calling. A profile arrives as
the contract's `ProfileSegmentInput` segments (canonical numbers):

- `line`: `start`, `end` (2D, mm);
- `arc`: `center` (2D), `radius`, `startAngle`, `endAngle` (rad) — the
  contract's convention, CCW from start to end with sweep
  `(end − start) mod 2π`, never zero (a whole turn must be a `circle`);
- `circle`: `center`, `radius` — the closed loop;
- `ellipse`: `center`, `radiusX`, `radiusY`, `rotation` (rad) — the closed
  full ellipse, carried as two conic half-arcs (SpringRep's
  single-segment loops must be closed curves, and only `circle` and
  periodic splines qualify);
- `ellipticalArc`: the same plus `startAngle`/`endAngle` — the CCW
  PARAMETRIC sweep `(end − start) mod 2π`, never zero;
- `spline`: `flavor` (`"control"` — the polybezier controls, counts
  4, 7, 10, …; `"interpolated"` — the uniform Catmull-Rom fit points) and
  `points` (2D). Both flavors build exactly: the control points become
  SpringRep's rational Bézier segments verbatim (weights 1), the fit points
  go through the contract's published per-span Bézier conversion
  (`b1 = Pᵢ + (Pᵢ₊₁ − Pᵢ₋₁)/6`, `b2 = Pᵢ₊₁ − (Pᵢ₊₂ − Pᵢ)/6`, clamped ends).
  An unrecognized `kind` fails at the argument-shape layer
  (`kernel/invalid-request`), before any semantic battery.

The loops carry as `loop` (one closed loop — the contract's singular shape)
or `loops` (an array: FIRST loop outer, the rest holes — SpringRep's
profile model; exactly one of the two keys). Every profile op runs the
shared structural battery BEFORE any geometry — the contract's
`profileLoopProblem` scope — and answers `kernel/invalid-input` (the
adapter refines to `kernel/invalid-profile`): an empty loop; non-finite
coordinates; a zero-length line; a non-positive radius; a zero-sweep arc;
non-positive semi-axes; a malformed spline (wrong control count,
coincident endpoints); and endpoint gaps beyond the closure tolerance,
last-to-first included. The EFFECTIVE closure tolerance is 1e-7 mm —
aligned with SpringRep's own `tol::LINEAR`, 10× stricter than the
contract's published 1e-6 battery tolerance — so gaps in (1e-7, 1e-6] are
refused by the wrapper battery with the precise gap in the message instead
of slipping through and failing inside SpringRep with the wrong layer's
closure error. SpringRep's own `normalized()` adds closure, area, and
self-intersection refusals with its own messages.

Segment naming: the contract carries no names, so segments are named
`seg<i>` — `i` the segment's 0-based index in the WHOLE profile (loop
index + running count of the earlier loops' segments; a spline's Bézier
chain — and a full ellipse's two conic halves — share their one contract
segment's name). Every swept side face takes
its segment's name; caps are SpringRep's `start` (on the sketch plane) and
`end`. Every op here also accepts the optional contract `featureId`
(absent, the op's own name is used — `extrude`, `revolve`, `sweep`,
`helixSweep`, `sweepWire`, `loft`) and the optional contract `sheet` flag
where the contract defines one: `sheet: true` declines with
`kernel/unsupported` (these PROFILE ops build closed solids only — the
dedicated sheet family below, `sheet.fromFaces`/`sheet.thicken`/
`sheet.flipped`, is where this wrapper serves the sheets capability).

### Primitives — `primitive.box` / `primitive.cylinder` / `primitive.cone` / `primitive.sphere` / `primitive.ellipsoid` / `primitive.torus`

Placements mirror the contract's canonical millimetre space exactly
(`packages/cad-kernel/src/contract.ts`, "Placement conventions"):

| Op                    | Args                                  | Placement                                                                                              |
| --------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `primitive.box`       | `width`, `depth`, `height`            | min corner at the origin; occupies `[0,width] × [0,depth] × [0,height]`                                |
| `primitive.cylinder`  | `radius`, `height`                    | on the +z axis, `x²+y² ≤ radius²`, `0 ≤ z ≤ height`                                                    |
| `primitive.cone`      | `bottomRadius`, `topRadius`, `height` | frustum on the z axis; `bottomRadius` at `z = 0` interpolating linearly to `topRadius` at `z = height` |
| `primitive.sphere`    | `radius`                              | centred at the origin                                                                                  |
| `primitive.ellipsoid` | `radiusX`, `radiusY`, `radiusZ`       | centred at the origin; semi-axes along x, y, z                                                         |
| `primitive.torus`     | `majorRadius`, `minorRadius`          | ring torus about the +z axis, centred on the origin; requires `minorRadius < majorRadius`              |

Every primitive also accepts the optional contract `featureId` (string;
SpringRep names faces after their constructing feature). Absent, the op's
own name is used. Positivity rules are SpringRep's (`box`'s extents,
`cylinder`'s radius/height, `sphere`'s radius strictly positive;
`cone`'s radii non-negative and not both zero — so a sharp `topRadius: 0`
apex is legal; `torus` needs `0 < minorRadius < majorRadius`); violations
answer `kernel/invalid-input` with SpringRep's message verbatim.

### `solid.transform`

Args: `solid`, `x`, `y`, `z` (the translation), optional
`rotation: { "axis": [x, y, z], "angle": <radians> }`, optional
`scale` (a strictly positive uniform factor). The contract's fixed order:
`p ↦ s·R·p + t` — the rotation applies first about the **world-origin**
axis (right-handed; the axis is normalized by the wrapper, so callers never
pre-normalize), the scale composes about the world origin with it, the
translation applies last. A scale of exactly 1 (or absent) is the identity
scale — the pure rigid path. A zero or non-finite rotation axis, a
non-finite angle, or a non-positive/non-finite scale answers
`kernel/invalid-input`. Result: the moved copy as a new solid.

### `solid.mirror`

Args: `solid`, `axis` (`"x"`, `"y"`, or `"z"` — the plane's normal axis),
`offset` (the plane's signed position along it; **any finite value** is
legal — zero and negative included). The reflection maps the axis
coordinate `c ↦ 2·offset − c`, leaving the other two unchanged. Volume is
identical, bounds are the reflected bounds, and winding stays outward
(SpringRep's similarity transform re-winds reflected faces). Result: the
mirrored copy as a new solid.

### Booleans — `boolean.union` / `boolean.difference` / `boolean.intersection`

- `boolean.union`: args `operands` — **two or more** solid ids.
- `boolean.difference`: args `target` (id) and `tools` (id array, **at least
  one**) — every tool is taken away.
- `boolean.intersection`: args `operands` — **two or more** solid ids,
  folded pairwise. Disjoint operands produce the **empty solid** (a real
  handle: `volume` 0, `faces` 0, `tessellate` an empty soup, `bounds`
  failing `kernel/bounds-empty`).

### Measures — `measure.volume` / `measure.area` / `measure.bounds` / `measure.massProperties`

- `measure.volume`: args `solid`; result `{"value": <mm³>}` (0 for the
  empty solid). Exact Green's-theorem integration.
- `measure.area`: args `solid`; result `{"value": <mm²>}` (0 for the
  empty solid).
- `measure.bounds`: args `solid`; result
  `{"min": [x, y, z], "max": [x, y, z]}` — the tight box. The empty solid
  has no bounding box: the call fails `kernel/bounds-empty`.
- `measure.massProperties`: args `solid`; result
  `{"volume": <mm³>, "centre": [x, y, z], "inertia": [[3×3]]}` — volume,
  centre and inertia of every solid in the target at UNIT density
  (SpringRep's exact Green's-theorem moments), the inertia tensor carried
  ABOUT THE CENTRE as `∭ (|r|²·I − r rᵀ) dV` per the source doc: its
  diagonal holds the moments about axes through the centre
  (`m(b² + c²)/12` on a box's x axis), its off-diagonal the negated
  products of inertia. Serialized row-major as three rows of three. The
  rigid-translation invariance falls out of the convention: a moved body
  answers the SAME tensor with the translated centre. The empty solid
  answers honest zeros (volume 0, centre at the origin, a zero tensor) —
  a real result, not a refusal. An unknown solid id fails
  `kernel/invalid-input` like every reader.

### Drawing — `draw.hiddenLines`

The contract's base drawing view (exact hidden-line removal) over
SpringRep's own `draw::hidden_lines`. This op backs an hlr-exact
`drawingView`: the TS adapter wraps its chains in the contract's
`fidelity: "hlr-exact"` class — the marker is the ADAPTER's
contract-level job, so the wrapper's result carries no fidelity field.

Args: `solid`, `eye` (`[x, y, z]` — the contract's eye direction, the
unit vector from the body toward the viewer; any non-zero finite vector,
normalized here), `up` (optional `[x, y, z]` hint — see below),
`tolerance` (optional mm sampling deflection, strictly positive; default
1e-3 mm). Result:

```json
{
  "visible": [ [[u, v], ...], ... ],
  "hidden":  [ [[u, v], ...], ... ],
  "bounds":  { "min2": [u, v], "max2": [u, v] }
}
```

Chains are SpringRep's own polyline segmentation — visible and hidden
edge chains in VIEW-PLANE model millimetres (`u` along the derived
sheet-right basis, `v` along the derived sheet-up basis), bounds over
every chain of both sets. Deliberately NOT merged or resampled: the
OCCT adapter walks each HLR curve at 16 uniform stations, while
SpringRep returns exact analytic polylines cut exactly where visibility
changes — its curves are walked at enough stations that each chord's
mid and quarter points stay within half `tolerance` of the exact curve
(a straight edge samples at its 16-station minimum regardless, and the
projection of an exact straight segment is exact either way), which is
finer and exact where the OCCT walk is fixed. The deterministic chain
order matches the OCCT adapter's discipline: sorted by first-point
coordinates, then chain length, so the same solid and view always
serialize to identical bytes. A drawing with no strokes (the empty
solid) answers two empty arrays and `bounds: null` — never a degenerate
box of infinities crossing the wire.

The direction mapping (read off the pinned source): SpringRep's
`hidden_lines` takes the sight DIRECTION — its doc reads "the drawing
of `b` looking along `direction`", and its visibility test casts the
occlusion ray along `-direction`, commented "the ray toward the
viewer" — so the viewer stands on the NEGATIVE `direction` side and the
line of sight travels along `+direction`. The contract's `eye` points
the opposite way, so the wrapper calls the kernel with `-eye`.

The sheet frame is the contract's published `viewBasis` derivation: the
eye normalized; a provided `up` normalized, purified onto the view
plane by ONE Gram-Schmidt step (`up − (up·ê)ê`, renormalized); `right =
up × ê`; a chain point's sheet coordinates are `(p·right, p·up)`. An
ABSENT `up` derives one deterministically with SpringRep's own
`any_perpendicular` convention (cross the eye with the x axis, or the y
axis when the eye's x component is already at least 0.6), which for the
canonical axis-aligned eyes reproduces the contract's canonical up
hints exactly (top +z eye → +y, front −y eye → +z, right +x eye → +z);
the derived hint runs the same purification as a provided one.

Validations, all before any geometry, `kernel/invalid-input` (the
adapter refines to its specific codes): a zero or non-finite eye; an up
hint parallel to the eye — `|û·ê| > 1 − 1e-9`, the OCCT adapter's
documented threshold, anti-parallel included; a non-positive or
non-finite tolerance; an unknown solid id. A SHEET (faces in no solid)
declines too: SpringRep's `hidden_lines` would silently answer an
empty drawing for one, and the contract's drawingView projects a SOLID
— the honest answer is the structured refusal, not a silently blank
picture.

### `solid.tessellate`

Args: `solid`, `linear` (largest triangle-to-geometry distance, mm, > 0),
`angular` (largest normal turn across one triangle, radians, > 0). Result:
`{"positions": [x, y, z, ...], "indices": [i, j, k, ...]}` — flat arrays;
`indices` counts in triangles (`length % 3 == 0`), every index is within the
vertex count, triangles wind CCW outward, and the mesh is watertight by
construction. Normals are optional in the contract and omitted here. The
empty solid tessellates to two empty arrays.

### `solid.faceCount`

Args: `solid`; result `{"faces": <count>}`.

### `solid.dispose`

Args: `solid`. Releases the handle's kernel-side resources. Never fails —
an unknown (or already disposed) handle answers `{"ok": true, "result": {}}`
all the same.

### The profile ops' shared placement

`placement` (required on `sweep.extrude`, `sweep.revolve`, `sweep.path`,
`sweep.helix`, `sweep.sweepWire`, `loft.solid`) is the contract's
`ProfilePlacementInput`: `rotation` (`axis`, a non-zero finite vector the
wrapper normalizes so callers never pre-normalize; `angle`, radians,
right-handed about the axis) applied FIRST about the world origin, then
`translation` (`x`, `y`, `z`). Every profile op builds its solid in the
contract's LOCAL frame — the profile in the local XY plane — and applies
the placement to the RESULT, so `p ↦ R·p + t` maps the swept solid. A
non-finite angle, a zero/non-finite axis, or a non-finite translation
component answers `kernel/invalid-input` (the adapter refines to
`kernel/invalid-rotation` / `kernel/invalid-length`).

### `sweep.extrude`

Args: `loop` | `loops`, `height` (strictly positive, mm), `direction` (`1`
= local +z, `-1` = local −z), `placement`, optional `featureId`, optional
`sheet`, optional `taper`. The contract's `ProfileExtrudeInput`: the
profile lies in the local XY plane and the extrusion runs along local z —
`direction: 1` spans local z ∈ [0, height], `-1` spans [−height, 0]
(SpringRep names the sketch-plane cap `start` in both cases, the far cap
`end`). `height` ≤ 0 or non-finite, a `direction` other than ±1, and
profile/placement violations answer `kernel/invalid-input`. The contract's
Phase 41 draft `taper` is NOT carried — SpringRep has no extrude draft —
so a NON-ZERO taper answers `kernel/unsupported` rather than the wrong
plain prism; a zero (or absent) taper IS the plain prism, the contract's
own default.

### `sweep.revolve`

Args: `loop` | `loops`, `axis` (`point`, local 2D mm — a line IN the
profile's own plane; `direction`, local 2D dimensionless, any non-zero
finite vector, normalized here), `angle` (radians, domain exactly
`(0, 2π]` — zero sweeps no material, beyond a full turn double-covers it),
`placement`, optional `featureId`, optional `sheet`. The sweep follows the
right-hand rule about the normalized direction starting at the profile's
own plane: `2π` is the closed solid of revolution (no caps), a partial
turn carries `start`/`end` caps. A profile crossing the axis (material
strictly on both sides; touching legal) is rejected by SpringRep's own
crossing rule before geometry — `kernel/invalid-input` with SpringRep's
"revolve axis crosses the profile" verbatim (the adapter refines to
`kernel/profile-axis-crossing`).

### `sweep.path` — the contract's planar-XZ `sweep`

Args: `loop` | `loops`, `path` (the contract's `SweepPathSegmentInput`
chain: `line` with `start`/`end`, `arc` with `center`/`radius`/
`startAngle`/`endAngle` — 2D `(x, z)` mm and radians, arcs carrying the
SIGNED sweep `endAngle − startAngle`, magnitude in `(0, 2π]`),
`placement`, optional `featureId`, optional `sheet`. The path runs in the
LOCAL XZ plane from the local origin along the profile plane's normal
(the perpendicular-attachment rule), and straight legs translate the
profile while arc legs revolve it about the arc's centre axis — every
piece of the swept volume Pappus-exact.

The contract's path battery runs BEFORE any geometry, as
`kernel/invalid-input` (the adapter refines to `kernel/invalid-path` /
`kernel/path-self-intersecting`): an empty path; a zero-length line; a
non-positive radius; a zero or over-full (|sweep| > 2π) arc; a non-finite
field; a first segment that does not start at the local origin (within
the 1e-7 mm closure tolerance); an initial tangent that is not +z; an
endpoint gap between segments (beyond the same 1e-7 mm); a tangent
discontinuity (kink) at a joint — the
contract's sweep demands G1, so kinked paths decline (SpringRep's
sharp-turn legs stay unused, they are not contract shapes); a closed
ring's wrap-joint kink; and the chord-polyline self-intersection (arcs
chorded at the shared 0.1 rad deflection; proper crossings and collinear
overlaps away from shared joint endpoints — every non-adjacent chord
pair checked, the closed ring's wrap pair included, its single shared
point not an overlap). A profile crossing an arc leg's centre axis (the tight-radius
bend) is caught by SpringRep's per-leg revolve crossing rule —
`kernel/invalid-input` with SpringRep's message verbatim (the adapter
refines to `kernel/sweep-self-intersecting`). A path whose final endpoint
returns to the origin is a CLOSED ring: the tube closes on itself, capped
at nothing (a lone full-circle arc is the canonical closed ring —
a circle profile sweeps the exact torus, one face).

### `sweep.helix` — the contract's `helixSweep`

Args: `loop` | `loops` (drawn in the START MERIDIAN: loop coordinates
`(u, v) = (radial offset, axial offset)` measured from the spine's start
point), `spine` (`radius` mm, strictly positive; `pitch` mm per full turn,
non-negative — handedness carries the direction; `turns`, strictly
positive, fractional legal; `handedness`, `1` right-handed / `-1`
left-handed; `startAngle` θ₀ in radians; optional `taper`), `placement`,
optional `featureId`. The spine is the contract's LOCAL analytic helix
(axis = local +z, base centre at the local origin): the wrapper builds the
meridian plane through `p(0) = R₀·(cos θ₀, sin θ₀, 0)` — which contains
the axis — and SpringRep screws it about the axis, exactly the contract's
meridian transport (drift-free by construction; the volume is the screw
solid's `V = 2π·turns·A·(R̄ + ū)` while the turns do not overlap, which
SpringRep enforces itself along with the axis-distance rule — both
`kernel/invalid-input`, the adapter refines to `kernel/invalid-helix` /
`kernel/profile-axis-crossing` / `kernel/helix-turn-overlap`).

Honesty boundary: SpringRep's screw sweep is a PURE screw motion (rise +
handedness, no radius growth), so a `taper` other than 0 answers
`kernel/unsupported` — never an approximate straight-radius solid. The
other spine battery rejects are wrapper-side: non-positive radius,
negative pitch, non-positive turns, a handedness other than ±1, and the
flat circle (zero pitch AND zero taper — the planar sweep machinery owns
circles).

### `sweep.sweepWire` — profile along a stored 3D wire

Args: `wire` (a `wire.create` handle), `loop` | `loops`, `placement`,
optional `featureId`. The spine polyline lives in the call's LOCAL frame
(the contract's `ProfileSweepWireInput` semantics: the placement maps the
whole assembly); the profile's sketch origin seats at the spine's start
with its axes on the deterministic initial transport frame (x̂ = the
normalized rejection of the world axis least aligned with the first
tangent — candidates tried in x, y, z order, ties resolved to the
earliest — so a +z spine keeps the identity frame and
the planar-compatible subset sweeps the identical solid to the planar
`sweep`), then parallel transport carries it — for the exact subset, the
degenerate collinear transport, a pure translation.

The contract's generalized battery runs before geometry: G1 through every
station joint (chord directions within the contract's 0.25 rad tolerance —
a failure answers `kernel/invalid-input`, the adapter's
`kernel/invalid-path`) and the 3D chord-polyline self-intersection
(`kernel/invalid-input`, the adapter's `kernel/path-self-intersecting`).

Honesty boundary: this wrapper sweeps only COLLINEAR spines exactly (the
Cavalieri prism `V = A·L`). A curved station polyline would have to enter
SpringRep as an interpolated spline — a DIFFERENT spine, not the
contract's parallel transport over the polyline — so a G1-clean curved
spine answers `kernel/unsupported` and the adapter declines the rest.

### `loft.solid`

Args: `sections` (an ORDERED list of at least two; each the contract's
`ProfileLoftSectionInput`: `loop` — one closed loop per section, no holes,
the contract's shape — and `z`, the station height along the local z axis,
strictly increasing along the list), `placement`, optional `ruled`
(default `true`), optional `featureId`, optional `sheet`. The contract's
loft IS the ruled vertex morph — index correspondence on the chord
polygons — so `ruled: true` (the default) is the contract op; `ruled:
false` is the wrapper's documented extension exposing SpringRep's smooth
B-spline skinning across the sections (the contract adapter never sends
it).

Collection battery BEFORE any geometry, as `kernel/invalid-input` (the
adapter refines to `kernel/invalid-operands` /
`kernel/loft-incompatible-profiles` / `kernel/loft-unordered-stations`):
fewer than two sections; a member loop failing the shared profile battery
(the message names the offending section's 1-based index); stations not
strictly increasing (equal stations span zero height, a folding list lofts
a self-overlapping solid — the section order IS the loft direction, never
re-sorted); and chord-polygon VERTEX-COUNT compatibility — all sections
chorded at the shared 0.1 rad deflection (lines endpoints, arcs/circles
ceil(sweep/0.1) chords, ellipse-family at the turning-bounded parametric
step 0.1/max(rx/ry, ry/rx), splines flattened by the 0.01 mm convex-hull
bound) must carry the SAME vertex count, the contract's index-correspondence
rule — callers morph loops to matching counts BEFORE the kernel.
SpringRep's own loft errors (degenerate spans, unordered parallel planes)
surface verbatim through the same code.

### The topology snapshot — `solid.topology` and the `(kind, ordinal)` addresses

The blend/edit/sheet commands address faces and edges by
`(kind, ordinal)` into the target's TOPOLOGY SNAPSHOT — the
within-regeneration numbering the contract pins (`contract.ts`, the
"Edge addressing — snapshot ordinals" discipline: occurrence-collapsed,
deterministic within one regeneration; OCCT's equivalent walk is
`occt-topology.ts`'s `occtEntitiesAtOrdinals`). In this wrapper the walk
IS the arena: SpringRep's `Brep` stores every face, edge and vertex
exactly once in its own vector, so `face_ids()`/`edge_ids()`/
`vertex_ids()` are already the collapsed walk, and a snapshot ordinal is
the entity's index into it. Enumeration and resolution run over the same
index space of the same stored body — one walk, two uses, zero drift —
and ordinals are stable for as long as the handle lives (solid handles
name immutable `Brep`s; no op ever mutates a stored body).

`solid.topology` (args: `solid`) enumerates the whole snapshot with the
per-entity geometry the persistent-identity layer consumes:

```json
{
  "faces":    [{ "ordinal": 0, "names": ["box.start"], "area": 600,
                 "centroid": [15.0, 10.0, 0.0] }, ...],
  "edges":    [{ "ordinal": 0, "length": 10.0, "faces": [0, 2],
                 "vertices": [0, 1] }, ...],
  "vertices": [{ "ordinal": 0, "position": [0.0, 0.0, 0.0] }, ...]
}
```

Ordinals number per kind in walk order from 0. `names` carries every
`feature.face` string the stored face wears (sorted). `edges`' `faces`
lists every face using the edge, in coedge order — two for a solid's
ordinary edge, the same face twice at a seam (a cylinder's side), one at
a pole (a degenerate edge, whose `length` is 0) — and its `vertices` the
sorted, deduplicated ordinals of the edge's end vertices (one at a closed
circular edge), the adjacency the identity layer derives vertex names and
edge tie-break keys from. The empty solid
enumerates three empty arrays. Two calls on the same
handle answer byte-identically (the suite pins it).

The single-face addresses of the edit family (`edit.moveFace` /
`edit.replaceFace`'s `face` ordinal) route through the SAME
`resolved_faces` machinery as the list addresses — a one-element call
of the identical battery and walk, so a negative or unknown ordinal
answers byte-identically to the list ops' structured refusals.

### Blends — `blend.fillet` / `blend.chamfer`

Args: `solid`, `edges` (snapshot edge ordinals — at least one, no
duplicates, every one non-negative), the size (`radius` for fillet,
`distance` for chamfer — one finite, strictly positive length shared by
every selected edge), optional `featureId` (absent, the op's own contract
name `fillet`/`chamfer` is used; the blend faces are
`<feature>.round_<i>` / `<feature>.bevel_<i>` and every untouched face
keeps its names). Route: SpringRep's direct-EdgeId forms
`blend::fillet_edges` / `blend::chamfer_edges` — the ordinals resolve
through the snapshot walk and the geometry runs on the resolved edges
themselves, no name-pair re-derivation. The chamfer is the SYMMETRIC one
(`distance` cut along both adjacent faces, a 45° bevel at perpendicular
walls).

Validations, all `kernel/invalid-input` before any geometry (the adapter
refines: empty/duplicate/negative lists to `kernel/invalid-operands`, a
non-positive size to `kernel/invalid-length`, an unknown ordinal to the
operation's `kernel/fillet-edge-unknown` / `kernel/chamfer-edge-unknown`
— the stale-reference signature; the structured message always names the
offending ordinal). SpringRep failures on unfittable blends map verbatim.

Honesty note (SpringRep vs the OCCT probe): SpringRep's rolling blends
BUILD ON past a radius that still fits both adjacent faces (a fillet
rolls tangentially onto the neighbouring walls and stays exact), so
"oversized" for this backend means the ball TAKES A WHOLE FACE —
SpringRep refuses then with `kernel/invalid-input` ("a blend that takes
a whole face"), the analogue of the OCCT probe's `IsDone() = false`
`kernel/fillet-failed`. A radius past the edge's own length is legal and
exact on both engines.

### Edits — `edit.shell` / `solid.thicken` / `edit.moveFace` / `edit.replaceFace` / `edit.deleteFace`

- `edit.shell` — the contract's OPEN hollow. Args: `solid`, `faces`
  (snapshot face ordinals — the faces REMOVED, i.e. the openings; at
  least one, no duplicates), `thickness` (finite, strictly positive),
  optional `featureId` (absent, `shell`; the cavity's faces carry
  `<feature>.inner`). Route: SpringRep's own `edit::shell` with
  `Wall::Inward` — "inside the solid: its outside stays where it is" is
  exactly the contract's hollow (the OCCT probe's inward offset); every
  listed face stays put as the opening while the walls grow inward to
  uniform thickness. Validations mirror the blends' (empty list,
  duplicates, unknown ordinal, non-positive thickness — all
  `kernel/invalid-input`, the adapter refines to `kernel/invalid-operands`
  / `kernel/invalid-length` / `kernel/shell-face-unknown`); walls that
  meet or cross before an opening is reached are SpringRep's own
  structured failure, mapped verbatim (the adapter refines to
  `kernel/shell-failed`).

- `solid.thicken` — the contract's CLOSED hollow (no openings). Args:
  `solid`, `thickness`, optional `featureId` (absent, `thicken`). Route:
  the SAME `edit::shell` with an EMPTY open list — SpringRep moves every
  face inward and, with nothing shared between body and cavity, builds
  the hollow as `boolean::difference(s, cavity)`, the exact
  `V − V_inset` the contract pins (`W·D·H − (W−2t)(D−2t)(H−2t)` on the
  fixture box). The contract's thicken post-condition runs wrapper-side:
  a result of zero volume (walls met or crossed) or unchanged volume (no
  cavity was built) answers `kernel/invalid-result` naming the
  degeneracy (the adapter refines to `kernel/thicken-failed`); non-zero
  thickness ≤ the tolerance and SpringRep's own degeneracies map
  verbatim.

- `edit.moveFace` — the contract's swept-prism move. Args: `solid`,
  `face` (ONE snapshot face ordinal), `direction` (dimensionless,
  non-zero finite, normalized here — the rotation axis's discipline),
  `distance` (finite, SIGNED: positive = out of material). Route: the
  face's outward unit normal n̂ is taken where its area centroid's
  projection lands on its surface, and the composition is SpringRep's own
  slab primitive — `edit::thicken(s, [face], d)` IS the prism the face
  sweeps along its outward normal (positive `moved − s` is what the fuse
  adds, negative `s − moved` what the cut takes) — so an axial
  displacement builds as one `thicken` plus one `boolean::union` /
  `boolean::difference`. The composition is exact for a PLANAR face only:
  the contract's moveFace translates the face rigidly, while
  `edit::thicken` offsets each of the face's points along its own surface
  normal, and the two coincide only in the plane (the box probes
  `A·|d|·(d̂·n̂)` exactly: +2 on the 30×20×10 top face is 7200, −2 is 4800) — so the sweep carries a planarity gate, and a face whose surface
  is not a plane declines `kernel/unsupported` before any geometry (offset
  ≠ rigid translation on a curved face; the gate runs inside the shared
  composition, so the replaceFace station move declines the same way).
  No `featureId`: the route names nothing new (moved faces keep their
  names), so a provided one is DECLINED with `kernel/unsupported`
  (`step.write`'s discipline — naming nothing is never silently dropped).
  Structured refusals: a non-finite distance and a zero direction are
  input errors (`kernel/invalid-input`; the adapter refines to
  `kernel/invalid-length` / `kernel/invalid-rotation`); ZERO distance and
  a face-PERPENDICULAR displacement (`d̂·n̂ = 0`, the prism sweeps nothing)
  refuse `kernel/faceop-failed` — the contract's RESULT no-op refusals,
  emitted directly; an in-plane component (an OBLIQUE sheared prism)
  declines `kernel/unsupported` — SpringRep's facade builds the face-sweep
  along the face's normal only (its sweeps take 2D profiles, and
  `move_faces_by` re-seats vertices on the moved surfaces rather than
  carrying the face rigidly), so an oblique move declines rather than move
  a different solid (OCCT carries the full op). Declared boundary: the
  oblique test is the EXACT in-plane-norm equality — a direction a hair
  off the face's normal (e.g. `[0, 1e-17, 1]` on a z-facing face, or a
  wire-estimated normal of a curved face) still declines
  `kernel/unsupported`; nothing sits between exact-axial and oblique. A
  result that collapses (zero volume) or changes nothing refuses
  `kernel/faceop-failed`; an unknown face ordinal is the structured
  stale-reference failure naming it (the adapter refines to
  `kernel/faceop-face-unknown`); SpringRep failures on unfollowable
  faces map verbatim.

- `edit.replaceFace` — the datum-plane re-closing. Args: `solid`, `face`
  (ONE snapshot face ordinal), `plane` (`origin`, world mm — every
  component finite; `normal`, dimensionless, non-zero finite, normalized
  here). No `featureId` (same reasoning as moveFace: a provided one is
  DECLINED with `kernel/unsupported`). Routes: a PARALLEL
  plane (`|n̂_plane·n̂_face| = 1`) is the STATION MOVE — the signed
  distance from the face's plane to the datum plane runs along the
  face's outward normal (the plane is geometric: its normal's own sign
  cannot flip the station), and the move runs the moveFace machinery
  exactly, both directions (the probe's 4800 / 7200 stations; planar
  faces only — the shared planarity gate declines a curved face's
  station move); an OBLIQUE plane is the SHrink-only covering-box cut —
  `boolean::half_space` (the covering box whose near face lies in the
  datum plane) intersected with the target, keeping the SOLID's BULK (the
  side its volume centroid leans to; exactly on the plane, the plane
  normal's side — the deterministic tie-break), so the half-space REMOVED
  is the one on the face's side of the plane and only material goes away.
  The cut is guarded on the face it re-closes: the face's area centroid
  must lie STRICTLY beyond the plane on the removed side (beyond the
  kernel's linear tolerance; an exact-zero lean refuses too), and a plane
  that fails that guard — the face's centre on the kept side or within
  the tolerance of the plane — does not bound the replaced face's region
  and refuses `kernel/faceop-failed` (the cut would replace a different
  boundary, never silently reinterpreted). The OCCT probe's 45° fixture
  lands exact here: the plane through (15, 10, 7) with normal
  (0, −√2/2, +√2/2) on the 30×20×10 box keeps 3 600 of 6 000. Growth
  across an oblique plane stays out of scope, the contract's own regime.
  A plane at the face's own station, an oblique plane that does not bound
  the replaced face, one that removes nothing, and a cut that collapses
  the solid refuse `kernel/faceop-failed`; unknown face ordinal → the
  stale-reference failure (adapter: `kernel/faceop-face-unknown`);
  degenerate plane normal / non-finite origin → `kernel/invalid-input`
  (adapter: `kernel/invalid-rotation` / `kernel/invalid-length`).

- `edit.deleteFace` — the contract's UNIVERSAL DECLINE. The op exists so
  the seam stays complete, and answers every call
  `kernel/unsupported` with the contract's reasoning verbatim:
  "deleteFace is universally declined by the kernel contract (heal and
  raw modes); springrep's native edit::delete_faces remains unused
  pending a contract change". The decline precedes argument
  interpretation entirely — both heal modes and even a malformed body
  get the same structured refusal (the suite pins it).

### `section`

Args: `target` (solid id), `origin` (`[x, y, z]`, world mm, finite),
`normal` (`[x, y, z]`, dimensionless, non-zero finite, normalized here),
`keepSide` (`1` keeps the normal's side, `-1` the opposite). Result: the
uniform solid-producing shape — `{"solid": <id>, "faces": <count>}` —
PLUS the contract's section measurements:
`"section": {"areaMm2": <mm²>, "centroidMm": [x, y, z]}`.

Route (one engine boolean yields both halves): the kept solid is
`boolean::intersection(target, boolean::half_space)` — SpringRep's own
covering box whose near face lies exactly in the section plane, sized
from the target's loose bounds. The cross-section face is read off the
cut solid's own boundary: the planar faces lying in the plane (the cap
classification — parallel within 1e-9, within ten linear tolerances of
the plane's station), their exact areas and area centroids summed.
Refusals: a plane the kept side holds nothing of, holds whole (no cut
exists), or grazes (zero-area cut region) answers `kernel/section-empty`
— the contract's structured verdict, never a zero-area face with a
fabricated centroid; a non-finite origin component, a zero normal, or a
`keepSide` outside the closed `1 | -1` union answers
`kernel/invalid-input` (the adapter refines to `kernel/invalid-length`).

### Sheets — `sheet.fromFaces` / `sheet.thicken` / `sheet.flipped`

The sheets-capability building blocks (the contract's `surfaceOps`
family — untrimmed base sheets of the five analytic surfaces — is
declined; these three ops are the compositions the capability can build
exactly). Sheets live in the SAME solid arena and handle space: a sheet
is an open-shell `Brep` — faces in NO solid — stored as-is, its
sheet-ness a property of the body that SpringRep's own ops check;
`solid.dispose` releases a sheet handle like any other, and every handle
referencing op validates it against the arena exactly like the solids
do.

- `sheet.fromFaces` — args: `solid`, `faces` (snapshot face ordinals;
  at least one, no duplicates). Route: `sheet::from_faces` — copies of
  the faces as a checked sheet, each keeping its surface, outward normal
  and names; faces sharing an edge in the solid share it in the sheet.
  NO `featureId`: the route keeps the source faces' names and takes no
  feature parameter, so a provided one is DECLINED with
  `kernel/unsupported` — exactly `step.write`'s discipline (naming
  nothing is never silently dropped).

- `sheet.thicken` — args: `sheet` (handle), `front`, `back` (each a
  finite, NON-NEGATIVE thickness along/against the sheet faces' normals,
  mm; their sum must exceed SpringRep's tolerance — its refusal maps
  verbatim), optional `corners` (`"sharp"` — moved faces extended until
  they meet, the default; `"rounded"` — the points within the thickness
  of the sheet; SpringRep's `Corners` enum exposed faithfully), optional
  `featureId` (absent, `sheet.thicken`; the walls carry
  `<feature>.side`, the rounds `<feature>.round`). Route:
  `sheet::thicken`, the sheets-capability solid former. A body that is
  NOT a sheet fails with SpringRep's own verbatim refusal ("only a
  sheet, faces in no solid, is thickened") — `kernel/invalid-input`.

- `sheet.flipped` — args: `sheet`. Route: `sheet::flipped` — the same
  faces turned over (outward normals and loops reversed), front becomes
  back; every measure survives (area exactly). NO `featureId` (the
  `sheet.fromFaces` discipline: a provided one is DECLINED with
  `kernel/unsupported`).

### `wire.create`

Args: `points` — the wire's station polyline in mm (an array of
`[x, y, z]`). This wrapper's wire vocabulary is the contract's
`KernelWire.polyline` form: the contract's `wire` op is pure
kernel-independent math ("no engine participates" — the shared
`curve-geometry.ts` derivation is byte-identical across kernels by
construction), so the adapter runs the `SerializedCurve` payload battery
and the deterministic station walk itself and lands here with the
canonicalized polyline; this wrapper does not re-derive spline knots,
helix stations, or equation ASTs. Battery: at least two stations, every
component finite, consecutive stations distinct (a zero-length chord
carries no geometry) — violations answer `kernel/invalid-input`.

Result: the `KernelWire` shape — `wire` (the new handle, a separate `u32`
space from the solids'), `polyline` (echo), `chains` (exactly one chain —
a curve entity answers one), `length` (the stored polyline's own chord
sum; for curve payloads with a closed-form length — the untapered helix —
the adapter substitutes its value), and `bounds` (`min`/`max`, the
polyline's axis-aligned extrema).

### `wire.dispose`

Args: `wire`. Releases the stored polyline. Never fails — an unknown (or
already disposed) handle answers `{"ok": true, "result": {}}` all the same
(the `solid.dispose` convention).

### STEP exchange — `step.write` / `step.read`

The file-exchange pair over SpringRep's own AP214 writer and reader, in the
wrapper's units everywhere (millimetres and radians). These are this
wrapper's own op names — the worker vocabulary's `step.export`/`step.import`
(`packages/cad-kernel/src/worker-operations.ts`, the disclosed STEP
extension groups) map onto them one-to-one in the TS adapter phase
(`step.export` → `step.write`, `step.import` → `step.read`); the wire forms
here are the kernel-side sub-shapes of those protocol operations, not the
base64 carrier (that wrapping happens adapter-side).

- `step.write` — args: `solids` (an array of solid ids, **at least one**,
  every id known — `kernel/invalid-input` otherwise; a repeated id is a
  deliberate duplicate and becomes distinct solids of the file), `name`
  (the part's product name, non-empty — `kernel/invalid-input` otherwise),
  and NO `featureId`: the write names no new feature (the written faces
  keep the names they carry), so a NON-NULL `featureId` declines
  `kernel/unsupported` rather than being silently ignored (absent and null
  are the same: fine). Result: `{"text": <the STEP file>}` — one part,
  AP214 (`AUTOMOTIVE_DESIGN`), every named solid gathered into the one body
  the writer takes. Faces are written named as they carry, so names survive
  round-trips through this kernel. Writing a SHEET (faces in no solid) is
  SpringRep's own structured refusal, mapped verbatim
  (`kernel/unsupported`, "… is a sheet …"). Writing a body that holds only
  the empty solid is legal and writes a part with no geometry — which no
  reader can then read as a solid (see `step.read`).

- `step.read` — args: `text` (the STEP file; empty →
  `kernel/invalid-input`), optional `featureId` — the feature FOREIGN files'
  faces are named after (`<featureId>.face_<i>`, numbered in placement
  order across the whole import); absent, the op's own name `step.read` is
  the feature. A file this kernel wrote (`springrep` marks the header's
  originating system) keeps its own face names and ignores the feature.
  Result:

  ```json
  {
    "solids":   [{ "solid": 1, "faces": 8, "healed": false }, ...],
    "rejected": ["#286: invalid input: STEP #39: refers to itself"],
    "unioned":  1
  }
  ```

  `solids` — one entry per VALID solid, in the file's placement order:
  the minted handle, its face count, and `healed`, true exactly when
  healing MOVED that solid's geometry to close it (SpringRep's
  `Import::healed` reports, per placed solid). A solid kept with local
  tolerances, or one that passes through itself and is kept as the file
  has it, heals nothing and reports `healed: false` — the import's other
  reports (`tolerant`, `crossed`, `separated`, `turned_bounds`,
  `placement_adjustments`) are SpringRep's honest bookkeeping of those
  states and are not carried on this wire yet. `rejected` — every
  rejection reason verbatim (`"#<step-id>: <error>"`), side by side with
  the valid solids when the read was partial: a file with one wounded and
  one healthy solid answers both. `unioned` — `read_part`'s union of the
  valid pieces: the SAME handle as the single solid when one survived
  (the union IS that piece — no second, identical handle), otherwise a
  fresh handle holding `union_all` of the pieces (which may still hold
  several solids when they are disjoint). The union computes BEFORE any
  handle is minted, so a failed union leaves nothing behind and maps
  through the ordinary table.

  Zero valid solids is the structured `kernel/step-empty` failure — the
  rejection reasons ride the message verbatim (or SpringRep's own "the
  file holds no solids" where none are given). A file that cannot even be
  parsed maps through the ordinary table (`kernel/invalid-input` with
  SpringRep's message, "not an ISO-10303-21 file at byte N", "the file
  holds no solids", …).

## Error codes

| Code                     | Source                                              | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kernel/invalid-request` | wrapper                                             | malformed JSON, unparseable argument shape, unknown op                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `kernel/invalid-input`   | SpringRep `InvalidInput`, wrapper guards            | meaningless input (non-positive dimension, zero/non-finite rotation or revolve axis, non-positive scale, unknown solid/wire id, boolean/section arity, non-finite number, bad tessellate deflection (including the magnitude floors above), extrude height/direction, revolve angle outside `(0, 2π]`, a degenerate profile/path/loft/wire battery failure, a helix spine battery failure, a profile crossing a revolve or bend axis; the blend/edit family's ordinal batteries — empty/duplicate/negative lists, non-positive sizes, an unknown face/edge ordinal named in the message; a zero blend-fit ("a blend that takes a whole face"), a shell on a body that is not a sheet; the drawing battery — a zero/non-finite eye, an up hint parallel to the eye, a non-positive or sub-floor tolerance, a drawing requested of a sheet) |
| `kernel/unsupported`     | SpringRep `Unsupported`, wrapper                    | meaningful input this backend does not build (SpringRep's own unsupported surfaces, a profile-op sheet request, a non-zero extrude draft, a tapered helix spine, a curved sweepWire spine, an OBLIQUE `edit.moveFace` displacement, a moveFace / replaceFace-station sweep of a CURVED face — offset ≠ rigid translation — each declining rather than approximating; a `step.write` with a non-null `featureId` (the write names no new feature) and a `step.write` of a sheet (SpringRep's own "… is a sheet …" verbatim); a provided `featureId` on the other featureless ops — `sheet.fromFaces`, `sheet.flipped`, `edit.moveFace`, `edit.replaceFace` (the same discipline); also the `edit.deleteFace` universal decline, and the fallback for future SpringRep error variants)                                                      |
| `kernel/numerical`       | SpringRep `Numerical` (and a caught internal panic) | a numerical step failed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `kernel/invalid-result`  | SpringRep `InvalidResult`                           | the result would not be a valid closed manifold solid; issues joined with `; `. Also the wrapper's `solid.thicken` post-condition: a closed hollow of zero or unchanged volume (the adapter refines to `kernel/thicken-failed`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `kernel/canceled`        | SpringRep `Canceled`                                | unreachable with this wrapper (no cancelation context is wired)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `kernel/faceop-failed`   | wrapper (the contract's code table)                 | a face operation's RESULT refusal, emitted directly: a zero or face-perpendicular `edit.moveFace` displacement, a `edit.replaceFace` plane at the face's own station / not bounding the replaced face's region (the face's area centroid not strictly on the removed side of the oblique plane) / removing nothing / collapsing the solid                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `kernel/section-empty`   | wrapper (the contract's code table)                 | a section plane the kept side holds nothing of, holds whole, or grazes — no cross-section face exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `kernel/step-empty`      | wrapper                                             | a STEP read with NO valid kernel solid: every solid of the file was rejected (the `#id: error` reasons ride the message verbatim) or the file holds none. A PARTIAL read never lands here — its result carries the valid solids and the rejection reasons together                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `kernel/bounds-empty`    | wrapper                                             | bounds requested of the empty solid                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `kernel/arena-exhausted` | wrapper                                             | the solid or wire handle space is exhausted (`u32` ids are minted monotonically and never reused)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

The TS adapter refines these into the contract's specific codes
(`kernel/invalid-length`, `kernel/invalid-rotation`, `kernel/solid-not-owned`,
…); the `message` field carries SpringRep's (or the guard's) detail verbatim
so refusals surface verbatim in the workbench, per the contract's honesty
discipline.
