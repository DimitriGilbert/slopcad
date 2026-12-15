//! End-to-end tests for the sweep/loft/wire command family over the JSON
//! protocol — the calls a TS adapter would make, judged analytically: exact
//! volumes where the geometry is exact (prisms, Pappus revolves, ruled
//! lofts, Cavalieri wire sweeps) and documented bands where SpringRep's own
//! representation is a bounded fit (the Hermite screw surface). Each test
//! runs on its own thread, so each owns fresh thread-local arenas (ids
//! start at 1).

use serde_json::{Value, json};

use springrep_wasm::execute;

/// Runs one request and parses the JSON response.
fn run(request: Value) -> Value {
    let response = execute(&request.to_string());
    serde_json::from_str(&response).expect("execute answered valid JSON")
}

/// Runs one request, asserts `ok`, and returns the `result` value.
fn run_ok(request: Value) -> Value {
    let wire = request.to_string();
    let response = run(request);
    assert_eq!(
        response["ok"], true,
        "expected ok response for {wire}, got {response}"
    );
    response["result"].clone()
}

/// Runs one request, asserts failure, and returns the error object.
fn run_err(request: Value) -> Value {
    let wire = request.to_string();
    let response = run(request);
    assert_eq!(
        response["ok"], false,
        "expected error response for {wire}, got {response}"
    );
    response["error"].clone()
}

/// Asserts the structured error shape: code, message, nothing else.
fn expect_code(error: &Value, code: &str, what: &str) {
    assert_eq!(error["code"], code, "{what}: {error}");
    assert!(error["message"].is_string(), "{what}: {error}");
    assert_eq!(error.as_object().expect("error object").len(), 2);
}

/// Measures a solid's volume through the protocol.
fn volume_of(solid: u32) -> f64 {
    let result = run_ok(json!({ "op": "measure.volume", "args": { "solid": solid } }));
    result["value"].as_f64().expect("volume is a number")
}

/// Reads a solid's tight bounds through the protocol.
fn bounds_of(solid: u32) -> ([f64; 3], [f64; 3]) {
    let result = run_ok(json!({ "op": "measure.bounds", "args": { "solid": solid } }));
    let read = |key: &str| {
        let mut out = [0.0; 3];
        for (i, cell) in result[key].as_array().expect("bounds array").iter().enumerate() {
            out[i] = cell.as_f64().expect("bound component");
        }
        out
    };
    (read("min"), read("max"))
}

const RELATIVE_EPSILON: f64 = 1e-9;

fn assert_close(actual: f64, expected: f64, what: &str) {
    let scale = expected.abs().max(1.0);
    assert!(
        (actual - expected).abs() <= RELATIVE_EPSILON * scale,
        "{what}: expected {expected}, got {actual}"
    );
}

/// The identity placement over the wire (the contract's `ProfilePlacementInput`).
fn placement() -> Value {
    json!({
        "rotation": { "axis": [0, 0, 1], "angle": 0 },
        "translation": { "x": 0, "y": 0, "z": 0 },
    })
}

/// A CCW rectangle loop `(x, y) ∈ [x0, x0+w] × [y0, y0+h]` of four lines.
fn rect_loop(x0: f64, y0: f64, w: f64, h: f64) -> Value {
    json!([
        { "kind": "line", "start": [x0, y0], "end": [x0 + w, y0] },
        { "kind": "line", "start": [x0 + w, y0], "end": [x0 + w, y0 + h] },
        { "kind": "line", "start": [x0 + w, y0 + h], "end": [x0, y0 + h] },
        { "kind": "line", "start": [x0, y0 + h], "end": [x0, y0] },
    ])
}

/// A closed full-circle loop.
fn circle_loop(cx: f64, cy: f64, radius: f64) -> Value {
    json!([{ "kind": "circle", "center": [cx, cy], "radius": radius }])
}

/// A closed full-ellipse loop.
fn ellipse_loop(cx: f64, cy: f64, rx: f64, ry: f64) -> Value {
    json!([{ "kind": "ellipse", "center": [cx, cy], "radiusX": rx, "radiusY": ry, "rotation": 0 }])
}

/// A closed half-ellipse loop: the parametric upper half (0..π) closed by
/// its diameter line, CCW.
fn half_ellipse_loop(rx: f64, ry: f64) -> Value {
    json!([
        { "kind": "ellipticalArc", "center": [0, 0], "radiusX": rx, "radiusY": ry, "rotation": 0, "startAngle": 0, "endAngle": std::f64::consts::PI },
        { "kind": "line", "start": [-rx, 0], "end": [rx, 0] },
    ])
}

/// A closed CCW loop of bottom line + one control-flavor cubic bulging up:
/// controls `(4,0), (3,6), (1,6), (0,0)`.
fn control_spline_loop() -> Value {
    json!([
        { "kind": "line", "start": [0, 0], "end": [4, 0] },
        { "kind": "spline", "flavor": "control", "points": [[4, 0], [3, 6], [1, 6], [0, 0]] },
    ])
}

/// A closed CCW loop of bottom line + an interpolated-flavor spline through
/// fit points `(4,0), (2,3), (0,0)` — two Catmull-Rom spans.
fn interpolated_spline_loop() -> Value {
    json!([
        { "kind": "line", "start": [0, 0], "end": [4, 0] },
        { "kind": "spline", "flavor": "interpolated", "points": [[4, 0], [2, 3], [0, 0]] },
    ])
}

// ---------------------------------------------------------------------------
// sweep.extrude
// ---------------------------------------------------------------------------

#[test]
fn extrude_of_a_rect_is_the_exact_box() {
    let result = run_ok(json!({
        "op": "sweep.extrude",
        "args": { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "height": 5, "direction": 1, "placement": placement() },
    }));
    assert_eq!(result["faces"], 6, "four side faces plus the two caps");
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 200.0, "rect extrusion volume");
    let (min, max) = bounds_of(solid);
    assert_eq!(min, [0.0, 0.0, 0.0], "the profile spans local x/y from its loop");
    assert_eq!(max, [10.0, 4.0, 5.0], "direction +1 spans local z 0..height");
}

#[test]
fn extrude_direction_minus_one_spans_negative_local_z() {
    let result = run_ok(json!({
        "op": "sweep.extrude",
        "args": { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "height": 5, "direction": -1, "placement": placement() },
    }));
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 200.0, "reverse extrusion volume");
    let (min, max) = bounds_of(solid);
    assert_eq!(min, [0.0, 0.0, -5.0], "direction -1 spans local z -height..0");
    assert_eq!(max, [10.0, 4.0, 0.0]);
}

#[test]
fn extrude_placement_maps_the_whole_solid() {
    // The contract's composition: rotate about the world origin first
    // (+90° about z: x ↦ −y, y ↦ x), translate last.
    let result = run_ok(json!({
        "op": "sweep.extrude",
        "args": {
            "loop": rect_loop(0.0, 0.0, 10.0, 4.0),
            "height": 5,
            "direction": 1,
            "placement": {
                "rotation": { "axis": [0, 0, 1], "angle": std::f64::consts::FRAC_PI_2 },
                "translation": { "x": 7, "y": -3, "z": 2 },
            },
        },
    }));
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 200.0, "placed extrusion volume");
    let (min, max) = bounds_of(solid);
    assert_close(min[0], -4.0 + 7.0, "placed min x");
    assert_close(max[0], 0.0 + 7.0, "placed max x");
    assert_close(min[1], 0.0 - 3.0, "placed min y");
    assert_close(max[1], 10.0 - 3.0, "placed max y");
    assert_eq!(min[2], 2.0);
    assert_eq!(max[2], 7.0);
}

#[test]
fn extrude_of_a_holed_profile_carves_the_hole() {
    // First loop outer (rect 20×10), second loop a hole (circle r = 2).
    let result = run_ok(json!({
        "op": "sweep.extrude",
        "args": {
            "loops": [rect_loop(0.0, 0.0, 20.0, 10.0), circle_loop(10.0, 5.0, 2.0)],
            "height": 4,
            "direction": 1,
            "placement": placement(),
        },
    }));
    assert_eq!(
        result["faces"], 7,
        "two caps, the rect's four walls, the hole's one cylindrical wall"
    );
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), (200.0 - std::f64::consts::PI * 4.0) * 4.0, "holed extrusion volume");
}

#[test]
fn extrude_structured_error_paths() {
    let zero = run_err(json!({
        "op": "sweep.extrude",
        "args": { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "height": 0, "direction": 1, "placement": placement() },
    }));
    expect_code(&zero, "kernel/invalid-input", "height zero sweeps nothing");

    let negative = run_err(json!({
        "op": "sweep.extrude",
        "args": { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "height": -2, "direction": 1, "placement": placement() },
    }));
    expect_code(&negative, "kernel/invalid-input", "negative height");

    let direction = run_err(json!({
        "op": "sweep.extrude",
        "args": { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "height": 5, "direction": 0, "placement": placement() },
    }));
    expect_code(&direction, "kernel/invalid-input", "direction must be ±1");

    let unclosed = run_err(json!({
        "op": "sweep.extrude",
        "args": {
            "loop": json!([
                { "kind": "line", "start": [0, 0], "end": [10, 0] },
                { "kind": "line", "start": [10, 0], "end": [10, 4] },
            ]),
            "height": 5,
            "direction": 1,
            "placement": placement(),
        },
    }));
    expect_code(&unclosed, "kernel/invalid-input", "the loop must close");

    let sheet = run_err(json!({
        "op": "sweep.extrude",
        "args": {
            "loop": rect_loop(0.0, 0.0, 10.0, 4.0),
            "height": 5,
            "direction": 1,
            "placement": placement(),
            "sheet": true,
        },
    }));
    expect_code(&sheet, "kernel/unsupported", "an open shell declines (sheets: false)");

    let tapered = run_err(json!({
        "op": "sweep.extrude",
        "args": {
            "loop": rect_loop(0.0, 0.0, 10.0, 4.0),
            "height": 5,
            "direction": 1,
            "placement": placement(),
            "taper": 0.1,
        },
    }));
    expect_code(&tapered, "kernel/unsupported", "a non-zero draft declines, never a silent plain prism");

    let untapered = run_ok(json!({
        "op": "sweep.extrude",
        "args": {
            "loop": rect_loop(0.0, 0.0, 10.0, 4.0),
            "height": 5,
            "direction": 1,
            "placement": placement(),
            "taper": 0,
        },
    }));
    let untapered = untapered["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(untapered), 200.0, "a zero taper is the plain prism");

    let carrier = run_err(json!({
        "op": "sweep.extrude",
        "args": {
            "loop": rect_loop(0.0, 0.0, 10.0, 4.0),
            "loops": [rect_loop(0.0, 0.0, 10.0, 4.0)],
            "height": 5,
            "direction": 1,
            "placement": placement(),
        },
    }));
    expect_code(&carrier, "kernel/invalid-request", "one profile carrier, not both");
}

// ---------------------------------------------------------------------------
// the ellipse-family and spline profile vocabulary (analytic volumes)
// ---------------------------------------------------------------------------

#[test]
fn extrude_of_an_ellipse_is_the_exact_elliptic_prism() {
    // Area π·a·b = 6π, height 5 → V = 30π, exact. The full ellipse carries
    // as two conic half-arcs (SpringRep's single-segment loops must be
    // closed curves), so the walls come in two pieces.
    let result = run_ok(json!({
        "op": "sweep.extrude",
        "args": { "loop": ellipse_loop(0.0, 0.0, 3.0, 2.0), "height": 5, "direction": 1, "placement": placement() },
    }));
    assert_eq!(result["faces"], 4, "two elliptical wall halves plus the two caps");
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 30.0 * std::f64::consts::PI, "elliptic prism volume");
    let (min, max) = bounds_of(solid);
    assert_eq!(min, [-3.0, -2.0, 0.0], "the ellipse's own extent rides x/y");
    assert_eq!(max, [3.0, 2.0, 5.0]);
}

#[test]
fn extrude_of_an_elliptical_arc_loop_is_the_exact_half_prism() {
    // Half ellipse (parametric 0..π over the top) closed by its diameter:
    // area π·a·b/2 = 4π, height 10 → V = 40π, exact.
    let result = run_ok(json!({
        "op": "sweep.extrude",
        "args": { "loop": half_ellipse_loop(4.0, 2.0), "height": 10, "direction": 1, "placement": placement() },
    }));
    assert_eq!(
        result["faces"], 4,
        "the arc's conic wall, the diameter's flat wall, and the two caps"
    );
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 40.0 * std::f64::consts::PI, "half-ellipse prism volume");
    let (min, max) = bounds_of(solid);
    assert_eq!(min, [-4.0, 0.0, 0.0], "the upper half rides y 0..ry");
    assert_eq!(max, [4.0, 2.0, 10.0]);
}

#[test]
fn extrude_of_a_control_spline_loop_is_the_exact_bezier_prism() {
    // The loop: bottom line (0,0)→(4,0), then the control cubic
    // (4,0)→(3,6)→(1,6)→(0,0) traversed back. Green's theorem over the
    // cubic gives the exact signed area 63/5 (the line contributes zero
    // along y = 0), so the height-5 prism is V = 63 exactly — the same
    // polybezier the TS contract builds from these controls.
    let result = run_ok(json!({
        "op": "sweep.extrude",
        "args": { "loop": control_spline_loop(), "height": 5, "direction": 1, "placement": placement() },
    }));
    assert_eq!(result["faces"], 4, "line wall, Bézier wall, two caps");
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 63.0, "control-spline prism volume");
}

#[test]
fn extrude_of_an_interpolated_spline_loop_is_the_exact_catmull_rom_prism() {
    // The loop: bottom line (0,0)→(4,0), then the interpolated spline
    // through (4,0), (2,3), (0,0) traversed back. The contract's published
    // per-span conversion turns the two Catmull-Rom spans into cubics with
    // exact signed area 71/10, so the height-5 prism is V = 35.5 exactly.
    let result = run_ok(json!({
        "op": "sweep.extrude",
        "args": { "loop": interpolated_spline_loop(), "height": 5, "direction": 1, "placement": placement() },
    }));
    assert_eq!(result["faces"], 5, "line wall, two Bézier span walls, two caps");
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 35.5, "interpolated-spline prism volume");
}

// ---------------------------------------------------------------------------
// sweep.revolve
// ---------------------------------------------------------------------------

/// The rect `(x, y) ∈ [10, 14] × [0, 6]`, revolved about the local y axis
/// (the axis line x = 0 in the profile's own plane): x is radial, y axial.
fn revolve_rect(angle: f64) -> Value {
    run_ok(json!({
        "op": "sweep.revolve",
        "args": {
            "loop": rect_loop(10.0, 0.0, 4.0, 6.0),
            "axis": { "point": [0, 0], "direction": [0, 1] },
            "angle": angle,
            "placement": placement(),
        },
    }))
}

#[test]
fn revolve_full_turn_matches_pappus_exactly() {
    let result = revolve_rect(std::f64::consts::TAU);
    assert_eq!(result["faces"], 4, "a full turn has no caps: two cylinders, two annuli");
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    // Pappus: V = θ·d̄·A = 2π · 12 · 24.
    assert_close(volume_of(solid), std::f64::consts::TAU * 12.0 * 24.0, "full-turn Pappus volume");
    let (min, max) = bounds_of(solid);
    assert_eq!(min, [-14.0, 0.0, -14.0], "the ring closes about the axis");
    assert_eq!(max, [14.0, 6.0, 14.0]);
}

#[test]
fn revolve_partial_turn_matches_pappus_with_caps() {
    let result = revolve_rect(std::f64::consts::FRAC_PI_2);
    assert_eq!(result["faces"], 6, "a partial turn adds the start/end caps");
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    // Pappus holds for a partial turn: V = θ·d̄·A = (π/2) · 12 · 24.
    assert_close(volume_of(solid), std::f64::consts::FRAC_PI_2 * 12.0 * 24.0, "partial-turn Pappus volume");
}

#[test]
fn revolve_structured_error_paths() {
    let zero = run_err(json!({
        "op": "sweep.revolve",
        "args": {
            "loop": rect_loop(10.0, 0.0, 4.0, 6.0),
            "axis": { "point": [0, 0], "direction": [0, 1] },
            "angle": 0,
            "placement": placement(),
        },
    }));
    expect_code(&zero, "kernel/invalid-input", "angle zero sweeps no material");

    let beyond = run_err(json!({
        "op": "sweep.revolve",
        "args": {
            "loop": rect_loop(10.0, 0.0, 4.0, 6.0),
            "axis": { "point": [0, 0], "direction": [0, 1] },
            "angle": std::f64::consts::TAU + 0.1,
            "placement": placement(),
        },
    }));
    expect_code(&beyond, "kernel/invalid-input", "beyond a full turn double-covers");

    let negative = run_err(json!({
        "op": "sweep.revolve",
        "args": {
            "loop": rect_loop(10.0, 0.0, 4.0, 6.0),
            "axis": { "point": [0, 0], "direction": [0, 1] },
            "angle": -1.0,
            "placement": placement(),
        },
    }));
    expect_code(&negative, "kernel/invalid-input", "negative angle is outside the domain");

    let zero_axis = run_err(json!({
        "op": "sweep.revolve",
        "args": {
            "loop": rect_loop(10.0, 0.0, 4.0, 6.0),
            "axis": { "point": [0, 0], "direction": [0, 0] },
            "angle": 1.0,
            "placement": placement(),
        },
    }));
    expect_code(&zero_axis, "kernel/invalid-input", "a zero axis direction is degenerate");

    // The profile straddles the axis line x = 0: material strictly on both
    // sides (SpringRep's own crossing rule, before any geometry).
    let crossing = run_err(json!({
        "op": "sweep.revolve",
        "args": {
            "loop": rect_loop(-2.0, 0.0, 4.0, 3.0),
            "axis": { "point": [0, 0], "direction": [0, 1] },
            "angle": 1.0,
            "placement": placement(),
        },
    }));
    expect_code(&crossing, "kernel/invalid-input", "the axis must not cross the profile");
}

// ---------------------------------------------------------------------------
// sweep.path — the contract's planar-XZ sweep
// ---------------------------------------------------------------------------

#[test]
fn straight_path_is_the_exact_extrusion() {
    let result = run_ok(json!({
        "op": "sweep.path",
        "args": {
            "loop": rect_loop(0.0, 0.0, 10.0, 4.0),
            "path": [{ "kind": "line", "start": [0, 0], "end": [0, 40] }],
            "placement": placement(),
        },
    }));
    assert_eq!(result["faces"], 6);
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 40.0 * 40.0, "Cavalieri A·L over the straight path");
    let (min, max) = bounds_of(solid);
    assert_eq!(min, [0.0, 0.0, 0.0]);
    assert_eq!(max, [10.0, 4.0, 40.0]);
}

#[test]
fn arc_bend_path_is_pappus_exact() {
    // A quarter-circle bend of radius 20 that starts at the origin heading
    // +z: centre (−20, 0), startAngle 0, sweep +π/2 (bending toward −x).
    let result = run_ok(json!({
        "op": "sweep.path",
        "args": {
            "loop": rect_loop(0.0, 0.0, 10.0, 4.0),
            "path": [{
                "kind": "arc", "center": [-20, 0], "radius": 20,
                "startAngle": 0, "endAngle": std::f64::consts::FRAC_PI_2,
            }],
            "placement": placement(),
        },
    }));
    assert_eq!(result["faces"], 6, "four side faces plus the two bend-plane caps");
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    // Every arc piece is a partial revolution: V = θ·d̄·A with d̄ the profile
    // centroid's distance to the bend axis (20 + 5 = 25).
    let theta = std::f64::consts::FRAC_PI_2;
    assert_close(volume_of(solid), theta * 25.0 * 40.0, "arc-bend Pappus volume");
}

#[test]
fn combined_line_and_bend_sums_both_pieces() {
    // A straight run of 30, then the same quarter bend starting where the
    // line ends (G1: the arc's start tangent at angle 0 is +z).
    let result = run_ok(json!({
        "op": "sweep.path",
        "args": {
            "loop": rect_loop(0.0, 0.0, 10.0, 4.0),
            "path": [
                { "kind": "line", "start": [0, 0], "end": [0, 30] },
                {
                    "kind": "arc", "center": [-20, 30], "radius": 20,
                    "startAngle": 0, "endAngle": std::f64::consts::FRAC_PI_2,
                },
            ],
            "placement": placement(),
        },
    }));
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    // Face count is SpringRep's union topology here (the coincident joint
    // caps merge/partition at the boolean's discretion — the two pieces'
    // seam edges can split the shared cap); the analytic volume is the
    // contract's claim, asserted exact.
    assert!(result["faces"].as_u64().expect("faces") >= 6, "at least the six faces of the swept tube");
    let theta = std::f64::consts::FRAC_PI_2;
    assert_close(volume_of(solid), 40.0 * 30.0 + theta * 25.0 * 40.0, "line + bend volume");
}

#[test]
fn full_circle_path_is_the_exact_torus() {
    // A lone full-circle arc is the canonical closed ring: a circle profile
    // sweeps the ring torus, capped at nothing.
    let result = run_ok(json!({
        "op": "sweep.path",
        "args": {
            "loop": circle_loop(0.0, 0.0, 1.0),
            "path": [{
                "kind": "arc", "center": [-5, 0], "radius": 5,
                "startAngle": 0, "endAngle": std::f64::consts::TAU,
            }],
            "placement": placement(),
        },
    }));
    assert_eq!(result["faces"], 1, "a full turn closes into the single torus face");
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 2.0 * std::f64::consts::PI * 5.0 * std::f64::consts::PI, "torus volume by Pappus");
}

#[test]
fn path_structured_error_paths() {
    let base = |path: Value| {
        json!({
            "op": "sweep.path",
            "args": {
                "loop": rect_loop(0.0, 0.0, 10.0, 4.0),
                "path": path,
                "placement": placement(),
            },
        })
    };
    let empty = run_err(base(json!([])));
    expect_code(&empty, "kernel/invalid-input", "the path is empty");

    let off_origin = run_err(base(json!([
        { "kind": "line", "start": [3, 0], "end": [3, 40] },
    ])));
    expect_code(&off_origin, "kernel/invalid-input", "the path must start at the local origin");

    let oblique = run_err(base(json!([
        { "kind": "line", "start": [0, 0], "end": [40, 0] },
    ])));
    expect_code(&oblique, "kernel/invalid-input", "the initial tangent must be +z");

    let kinked = run_err(base(json!([
        { "kind": "line", "start": [0, 0], "end": [0, 10] },
        { "kind": "line", "start": [0, 10], "end": [10, 10] },
    ])));
    expect_code(&kinked, "kernel/invalid-input", "a tangent discontinuity is a kink");

    let gapped = run_err(base(json!([
        { "kind": "line", "start": [0, 0], "end": [0, 10] },
        { "kind": "line", "start": [5, 10], "end": [5, 20] },
    ])));
    expect_code(&gapped, "kernel/invalid-input", "the chain must be continuous");

    let zero_line = run_err(base(json!([
        { "kind": "line", "start": [0, 0], "end": [0, 0] },
    ])));
    expect_code(&zero_line, "kernel/invalid-input", "a zero-length line is degenerate");

    let zero_radius = run_err(base(json!([
        { "kind": "arc", "center": [-1, 0], "radius": 0, "startAngle": 0, "endAngle": 1 },
    ])));
    expect_code(&zero_radius, "kernel/invalid-input", "a zero-radius arc is degenerate");

    let zero_sweep = run_err(base(json!([
        { "kind": "arc", "center": [-1, 0], "radius": 1, "startAngle": 0, "endAngle": 0 },
    ])));
    expect_code(&zero_sweep, "kernel/invalid-input", "a zero-sweep arc is degenerate");

    let over_full = run_err(base(json!([
        { "kind": "arc", "center": [-1, 0], "radius": 1, "startAngle": 0, "endAngle": 3.0 * std::f64::consts::PI },
    ])));
    expect_code(&over_full, "kernel/invalid-input", "an arc sweep is at most a full turn");

    // A G1 horseshoe whose return leg crosses the entry leg (the contract's
    // chord-polyline self-intersection fixture).
    let crossing = run_err(base(json!([
        { "kind": "line", "start": [0, 0], "end": [0, 40] },
        { "kind": "arc", "center": [-15, 40], "radius": 15, "startAngle": 0, "endAngle": std::f64::consts::PI },
        { "kind": "line", "start": [-30, 40], "end": [-30, 20] },
        { "kind": "arc", "center": [-15, 20], "radius": 15, "startAngle": std::f64::consts::PI, "endAngle": 1.5 * std::f64::consts::PI },
        { "kind": "line", "start": [-15, 5], "end": [15, 5] },
    ])));
    expect_code(&crossing, "kernel/invalid-input", "a self-crossing spine sweeps an undefined solid");
}

#[test]
fn path_profile_pinched_through_a_bend_declines() {
    // The profile straddles the bend axis (u = −20 for the +π/2 bend): the
    // tube would pinch. SpringRep's per-leg revolve crossing rule rejects
    // it as structured invalid-input (the adapter refines the code).
    let error = run_err(json!({
        "op": "sweep.path",
        "args": {
            "loop": rect_loop(-25.0, 0.0, 10.0, 4.0),
            "path": [{
                "kind": "arc", "center": [-20, 0], "radius": 20,
                "startAngle": 0, "endAngle": std::f64::consts::FRAC_PI_2,
            }],
            "placement": placement(),
        },
    }));
    expect_code(&error, "kernel/invalid-input", "the profile must not cross the bend axis");
}

#[test]
fn path_segment_count_beyond_the_cap_refuses_and_a_thousand_pass() {
    // A collinear +z chain of 10_001 straight segments (0.01 mm each): every
    // structural rule holds, but the quadratic chord self-intersection
    // battery would try ~5e7 non-adjacent pairs, so the count cap refuses
    // first, naming the count and the cap.
    let over_cap: Vec<Value> = (0..10_001)
        .map(|i| {
            json!({ "kind": "line", "start": [0, 0.01 * i as f64], "end": [0, 0.01 * (i + 1) as f64] })
        })
        .collect();
    let error = run_err(json!({
        "op": "sweep.path",
        "args": { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "path": over_cap, "placement": placement() },
    }));
    expect_code(&error, "kernel/invalid-input", "a five-digit segment count refuses");
    let message = error["message"].as_str().expect("message");
    assert!(message.contains("10001"), "the message names the count: {message}");
    assert!(message.contains("10000"), "the message names the cap: {message}");

    // A 1_000-segment chain of the same shape sweeps the exact prism.
    let within_cap: Vec<Value> = (0..1_000)
        .map(|i| {
            json!({ "kind": "line", "start": [0, 0.01 * i as f64], "end": [0, 0.01 * (i + 1) as f64] })
        })
        .collect();
    let result = run_ok(json!({
        "op": "sweep.path",
        "args": { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "path": within_cap, "placement": placement() },
    }));
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 40.0 * 10.0, "the collinear chain is the Cavalieri prism");
}

// ---------------------------------------------------------------------------
// sweep.helix — the contract's helixSweep
// ---------------------------------------------------------------------------

#[test]
fn helix_screw_volume_sits_in_the_hermite_band() {
    // Meridian profile (u, v) = rect u ∈ [0, 2] (radial), v ∈ [0, 1]
    // (axial), measured from the spine start: A = 2, ū = 1, axial extent 1.
    // Spine: R₀ = 10, pitch 4, 1.5 turns, right-handed, θ₀ = 0 — axial
    // extent 1 ≤ pitch 4, so the turns never overlap and the multiplicity
    // integral IS the set volume: V = θ·A·(R̄ + ū) = 3π·2·11 = 66π.
    //
    // Expectation band: SpringRep's screw surface carries each profile
    // control point's helix as degree-7 Hermite pieces held within
    // SCREW_FIT = 1e-11 mm of the true screw, so the exact-volume deficit
    // is orders below 1e-7 relative; 1e-7 relative is the pinned band.
    let result = run_ok(json!({
        "op": "sweep.helix",
        "args": {
            "loop": rect_loop(0.0, 0.0, 2.0, 1.0),
            "spine": { "radius": 10, "pitch": 4, "turns": 1.5, "handedness": 1, "startAngle": 0 },
            "placement": placement(),
        },
    }));
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    let expected = 3.0 * std::f64::consts::PI * 2.0 * 11.0;
    let actual = volume_of(solid);
    assert!(
        (actual - expected).abs() <= 1e-7 * expected,
        "screw volume within the Hermite band: expected {expected}, got {actual}"
    );
    // The untapered screw solid's bounds read straight off the spine: radial
    // 10..12, axial 0..(pitch·turns + v extent) = 0..7.
    let (min, max) = bounds_of(solid);
    assert!((min[0] + 12.0).abs() <= 1e-6 && (max[0] - 12.0).abs() <= 1e-6, "radial x bounds");
    assert!((min[1] + 12.0).abs() <= 1e-6 && (max[1] - 12.0).abs() <= 1e-6, "radial y bounds");
    assert!(min[2].abs() <= 1e-6 && (max[2] - 7.0).abs() <= 1e-6, "axial bounds");
}

#[test]
fn helix_left_handed_descends() {
    // Handedness −1 winds clockwise: the start meridian is the same, the
    // volume identical (Pappus's mean radius does not care which way the
    // screw turns).
    let result = run_ok(json!({
        "op": "sweep.helix",
        "args": {
            "loop": rect_loop(0.0, 0.0, 2.0, 1.0),
            "spine": { "radius": 10, "pitch": 4, "turns": 1.5, "handedness": -1, "startAngle": 0 },
            "placement": placement(),
        },
    }));
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    let expected = 3.0 * std::f64::consts::PI * 2.0 * 11.0;
    assert!(
        (volume_of(solid) - expected).abs() <= 1e-7 * expected,
        "left-handed screw volume matches the same closed form"
    );
}

#[test]
fn helix_turns_beyond_the_cap_refuse_and_a_realistic_count_builds() {
    // 1e6 turns: node and column allocation grows linearly in turns (≈ 4 GB
    // per column, a ~34 GB collect on wasm32), so the battery refuses with
    // the count, the cap, and the reason in the message.
    let huge = run_err(json!({
        "op": "sweep.helix",
        "args": {
            "loop": rect_loop(0.0, 0.0, 2.0, 1.0),
            "spine": { "radius": 10, "pitch": 4, "turns": 1_000_000.0, "handedness": 1, "startAngle": 0 },
            "placement": placement(),
        },
    }));
    expect_code(&huge, "kernel/invalid-input", "a seven-digit turn count refuses");
    let message = huge["message"].as_str().expect("message");
    assert!(message.contains("10000"), "the message names the cap: {message}");
    assert!(message.contains("1000000"), "the message names the count: {message}");

    // 100 turns stays well inside the cap and builds the same closed form
    // (extent 1 ≤ pitch 4 keeps the multiplicity integral the set volume:
    // V = θ·A·(R̄ + ū) = 200π·2·11).
    let result = run_ok(json!({
        "op": "sweep.helix",
        "args": {
            "loop": rect_loop(0.0, 0.0, 2.0, 1.0),
            "spine": { "radius": 10, "pitch": 4, "turns": 100.0, "handedness": 1, "startAngle": 0 },
            "placement": placement(),
        },
    }));
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    let expected = 200.0 * std::f64::consts::PI * 2.0 * 11.0;
    let actual = volume_of(solid);
    assert!(
        (actual - expected).abs() <= 1e-7 * expected,
        "100-turn screw volume: expected {expected}, got {actual}"
    );
}

#[test]
fn helix_structured_error_paths() {
    let base = |spine: Value| {
        json!({
            "op": "sweep.helix",
            "args": {
                "loop": rect_loop(0.0, 0.0, 2.0, 1.0),
                "spine": spine,
                "placement": placement(),
            },
        })
    };
    let zero_radius = run_err(base(json!({ "radius": 0, "pitch": 4, "turns": 1, "handedness": 1, "startAngle": 0 })));
    expect_code(&zero_radius, "kernel/invalid-input", "the radius must be strictly positive");

    let negative_pitch = run_err(base(json!({ "radius": 10, "pitch": -4, "turns": 1, "handedness": 1, "startAngle": 0 })));
    expect_code(&negative_pitch, "kernel/invalid-input", "handedness carries the direction, not the pitch sign");

    let zero_turns = run_err(base(json!({ "radius": 10, "pitch": 4, "turns": 0, "handedness": 1, "startAngle": 0 })));
    expect_code(&zero_turns, "kernel/invalid-input", "the turn count must be strictly positive");

    let handedness = run_err(base(json!({ "radius": 10, "pitch": 4, "turns": 1, "handedness": 0, "startAngle": 0 })));
    expect_code(&handedness, "kernel/invalid-input", "handedness is ±1");

    let flat_circle = run_err(base(json!({ "radius": 10, "pitch": 0, "turns": 1, "handedness": 1, "startAngle": 0 })));
    expect_code(&flat_circle, "kernel/invalid-input", "zero pitch and zero taper is a circle, not a helix");

    let tapered = run_err(base(json!({ "radius": 10, "pitch": 4, "turns": 1, "handedness": 1, "startAngle": 0, "taper": 2 })));
    expect_code(&tapered, "kernel/unsupported", "the screw sweep carries no taper");

    let axis_wrapping = run_err(json!({
        "op": "sweep.helix",
        "args": {
            "loop": rect_loop(-11.0, 0.0, 2.0, 1.0),
            "spine": { "radius": 10, "pitch": 4, "turns": 1, "handedness": 1, "startAngle": 0 },
            "placement": placement(),
        },
    }));
    expect_code(&axis_wrapping, "kernel/invalid-input", "the profile must stay off the axis");
}

// ---------------------------------------------------------------------------
// loft.solid
// ---------------------------------------------------------------------------

#[test]
fn loft_of_two_equal_rects_is_the_exact_extrusion() {
    let result = run_ok(json!({
        "op": "loft.solid",
        "args": {
            "sections": [
                { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 0 },
                { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 10 },
            ],
            "placement": placement(),
        },
    }));
    assert_eq!(result["faces"], 6, "a prismatic loft is the extrusion");
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 400.0, "prismatic loft volume");
    let (min, max) = bounds_of(solid);
    assert_eq!(min, [0.0, 0.0, 0.0]);
    assert_eq!(max, [10.0, 4.0, 10.0]);
}

#[test]
fn ruled_and_smooth_lofts_differ_where_the_morph_curves() {
    // Three stations of concentric similar rects: the ruled morph is
    // Simpson-exact per span (h/6·(A₀ + 4·A_mid + A₁)), the smooth skin
    // across three stations rides a degree-2 Bézier — a different solid.
    let sections = json!([
        { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 0 },
        { "loop": rect_loop(0.0, 0.0, 20.0, 8.0), "z": 5 },
        { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 10 },
    ]);
    let ruled = run_ok(json!({
        "op": "loft.solid",
        "args": { "sections": sections, "ruled": true, "placement": placement() },
    }));
    let ruled = ruled["solid"].as_u64().expect("solid id") as u32;
    // Each span: 5/6·(40 + 4·90 + 160) = 1400/3; two spans.
    let ruled_volume = volume_of(ruled);
    assert_close(ruled_volume, 2800.0 / 3.0, "ruled morph Simpson volume");

    let smooth = run_ok(json!({
        "op": "loft.solid",
        "args": { "sections": sections, "ruled": false, "placement": placement() },
    }));
    let smooth = smooth["solid"].as_u64().expect("solid id") as u32;
    let smooth_volume = volume_of(smooth);
    assert!(
        (smooth_volume - ruled_volume).abs() > 1e-3 * ruled_volume,
        "the smooth skin differs from the ruled morph: ruled {ruled_volume}, smooth {smooth_volume}"
    );
    // The smooth skin interpolates the same three stations with a degree-2
    // Bézier whose waist control sits at the mid section, so between the
    // stations it bulges OUTSIDE the ruled envelope (the ruled morph is
    // linear in vertex space; the skin is not): over similar concentric
    // rects the skin's scale is s(t) = 1 + 4t − 4t², ∫s² = 43/15, and
    // V = 400·43/15 = 3440/3 — pinned exact, above the ruled 2800/3.
    assert_close(smooth_volume, 3440.0 / 3.0, "smooth skin volume");
    assert!(
        smooth_volume > ruled_volume,
        "the smooth skin bulges outside the ruled envelope: ruled {ruled_volume}, smooth {smooth_volume}"
    );
    assert!(smooth_volume > 0.0);
}

#[test]
fn loft_structured_error_paths() {
    let single = run_err(json!({
        "op": "loft.solid",
        "args": {
            "sections": [{ "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 0 }],
            "placement": placement(),
        },
    }));
    expect_code(&single, "kernel/invalid-input", "a loft needs at least two sections");

    let unordered = run_err(json!({
        "op": "loft.solid",
        "args": {
            "sections": [
                { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 0 },
                { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 10 },
                { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 5 },
            ],
            "placement": placement(),
        },
    }));
    expect_code(&unordered, "kernel/invalid-input", "the stations must strictly increase");

    let flat = run_err(json!({
        "op": "loft.solid",
        "args": {
            "sections": [
                { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 5 },
                { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 5 },
            ],
            "placement": placement(),
        },
    }));
    expect_code(&flat, "kernel/invalid-input", "equal stations span zero height");

    // A rect (4-chord polygon) and a circle (63-chord polygon at the shared
    // deflection) cannot be put in vertex correspondence.
    let incompatible = run_err(json!({
        "op": "loft.solid",
        "args": {
            "sections": [
                { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 0 },
                { "loop": circle_loop(5.0, 2.0, 1.0), "z": 10 },
            ],
            "placement": placement(),
        },
    }));
    expect_code(&incompatible, "kernel/invalid-input", "chord vertex counts must match");

    let sheet = run_err(json!({
        "op": "loft.solid",
        "args": {
            "sections": [
                { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 0 },
                { "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "z": 10 },
            ],
            "placement": placement(),
            "sheet": true,
        },
    }));
    expect_code(&sheet, "kernel/unsupported", "an open ruled wall declines (sheets: false)");
}

#[test]
fn loft_of_identical_ellipses_is_the_exact_prism_and_mismatched_ellipses_decline() {
    // Compatible pair: two identical full-ellipse sections chord to the
    // same 126-vertex polygon (ratio 4/2 → step 0.1/2), so the ruled morph
    // is the prism V = π·4·2·10 = 80π, exact.
    let compatible = run_ok(json!({
        "op": "loft.solid",
        "args": {
            "sections": [
                { "loop": ellipse_loop(0.0, 0.0, 4.0, 2.0), "z": 0 },
                { "loop": ellipse_loop(0.0, 0.0, 4.0, 2.0), "z": 10 },
            ],
            "placement": placement(),
        },
    }));
    let solid = compatible["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 80.0 * std::f64::consts::PI, "elliptic loft prism volume");

    // Incompatible pair: ratio 4/2 chords to 126 vertices, ratio 3/2 to 95
    // — no index correspondence, so the collection battery declines before
    // any geometry.
    let incompatible = run_err(json!({
        "op": "loft.solid",
        "args": {
            "sections": [
                { "loop": ellipse_loop(0.0, 0.0, 4.0, 2.0), "z": 0 },
                { "loop": ellipse_loop(0.0, 0.0, 3.0, 2.0), "z": 10 },
            ],
            "placement": placement(),
        },
    }));
    expect_code(&incompatible, "kernel/invalid-input", "ellipse chord counts must match");
    assert!(
        incompatible["message"]
            .as_str()
            .expect("message")
            .contains("vertex correspondence"),
        "the decline names the correspondence rule: {incompatible}"
    );
}

// ---------------------------------------------------------------------------
// wire.create / wire.dispose
// ---------------------------------------------------------------------------

fn create_wire(points: Value) -> Value {
    run_ok(json!({ "op": "wire.create", "args": { "points": points } }))
}

#[test]
fn wire_create_answers_the_kernel_wire_shape() {
    let result = create_wire(json!([[0, 0, 0], [0, 0, 25], [0, 0, 50]]));
    assert_eq!(result["wire"], 1, "the first wire handle is 1");
    assert_eq!(result["polyline"].as_array().expect("polyline").len(), 3);
    assert_eq!(result["chains"].as_array().expect("chains").len(), 1, "a curve entity answers one chain");
    assert_close(result["length"].as_f64().expect("length"), 50.0, "the chord sum");
    assert_eq!(result["bounds"]["min"], json!([0.0, 0.0, 0.0]));
    assert_eq!(result["bounds"]["max"], json!([0.0, 0.0, 50.0]));
}

#[test]
fn wire_create_structured_error_paths() {
    let single = run_err(json!({ "op": "wire.create", "args": { "points": [[0, 0, 0]] } }));
    expect_code(&single, "kernel/invalid-input", "a wire needs at least two stations");

    let repeated = run_err(json!({
        "op": "wire.create",
        "args": { "points": [[0, 0, 0], [0, 0, 10], [0, 0, 10], [0, 0, 20]] },
    }));
    expect_code(&repeated, "kernel/invalid-input", "consecutive stations must be distinct");
}

#[test]
fn wire_dispose_releases_and_never_fails() {
    let created = create_wire(json!([[0, 0, 0], [0, 0, 10]]));
    let wire = created["wire"].as_u64().expect("wire id") as u32;
    let disposed = run_ok(json!({ "op": "wire.dispose", "args": { "wire": wire } }));
    assert_eq!(disposed, json!({}));
    let again = run_ok(json!({ "op": "wire.dispose", "args": { "wire": wire } }));
    assert_eq!(again, json!({}));
    let swept = run_err(json!({
        "op": "sweep.sweepWire",
        "args": { "wire": wire, "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "placement": placement() },
    }));
    expect_code(&swept, "kernel/invalid-input", "a disposed wire id is unknown");
}

// ---------------------------------------------------------------------------
// sweep.sweepWire
// ---------------------------------------------------------------------------

#[test]
fn collinear_spine_is_the_exact_cavalieri_prism() {
    let wire = create_wire(json!([[0, 0, 0], [0, 0, 25], [0, 0, 50]]));
    let wire = wire["wire"].as_u64().expect("wire id") as u32;
    let result = run_ok(json!({
        "op": "sweep.sweepWire",
        "args": { "wire": wire, "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "placement": placement() },
    }));
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 40.0 * 50.0, "Cavalieri A·L over the collinear spine");
    // The +z spine keeps the identity frame: the profile rides x and y.
    let (min, max) = bounds_of(solid);
    assert_eq!(min, [0.0, 0.0, 0.0]);
    assert_eq!(max, [10.0, 4.0, 50.0]);
}

#[test]
fn sweep_wire_seats_the_profile_at_the_spine_start_and_places_the_whole() {
    // A spine away from the origin, with a placement on top: the profile's
    // sketch origin seats at the spine start (the perpendicular-attachment
    // seating), then the placement maps the assembly into world space.
    let wire = create_wire(json!([[0, 5, 0], [0, 5, 20]]));
    let wire = wire["wire"].as_u64().expect("wire id") as u32;
    let result = run_ok(json!({
        "op": "sweep.sweepWire",
        "args": {
            "wire": wire,
            "loop": rect_loop(0.0, 0.0, 10.0, 4.0),
            "placement": {
                "rotation": { "axis": [0, 0, 1], "angle": 0 },
                "translation": { "x": 1, "y": 2, "z": 3 },
            },
        },
    }));
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 40.0 * 20.0, "the collinear prism volume");
    let (min, max) = bounds_of(solid);
    assert_eq!(min, [1.0, 7.0, 3.0], "spine y = 5 rides the seating, then the translation");
    assert_eq!(max, [11.0, 11.0, 23.0]);
}

#[test]
fn sweep_wire_structured_error_paths() {
    // A kinked spine: the tangent-continuity battery rejects before any
    // geometry.
    let kinked = create_wire(json!([[0, 0, 0], [0, 0, 25], [10, 0, 25]]));
    let kinked = kinked["wire"].as_u64().expect("wire id") as u32;
    let kink = run_err(json!({
        "op": "sweep.sweepWire",
        "args": { "wire": kinked, "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "placement": placement() },
    }));
    expect_code(&kink, "kernel/invalid-input", "a kinked spine declines");

    // A gently curved spine passes the G1 battery and then hits the
    // exactness boundary: SpringRep has no exact parallel transport over a
    // curved polyline, so the wrapper declines.
    let eighth = std::f64::consts::PI / 24.0;
    let arc_point = |t: f64| [100.0 * t.cos(), 0.0, 100.0 * t.sin()];
    let curved = create_wire(json!([
        arc_point(0.0),
        arc_point(eighth),
        arc_point(2.0 * eighth),
    ]));
    let curved = curved["wire"].as_u64().expect("wire id") as u32;
    let curved_error = run_err(json!({
        "op": "sweep.sweepWire",
        "args": { "wire": curved, "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "placement": placement() },
    }));
    expect_code(&curved_error, "kernel/unsupported", "only collinear spines sweep exactly");

    let bad_profile = create_wire(json!([[0, 0, 0], [0, 0, 10]]));
    let bad_profile = bad_profile["wire"].as_u64().expect("wire id") as u32;
    let unclosed = run_err(json!({
        "op": "sweep.sweepWire",
        "args": {
            "wire": bad_profile,
            "loop": json!([{ "kind": "line", "start": [0, 0], "end": [10, 0] }]),
            "placement": placement(),
        },
    }));
    expect_code(&unclosed, "kernel/invalid-input", "the profile loop must close");

    let unknown = run_err(json!({
        "op": "sweep.sweepWire",
        "args": { "wire": 424242, "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "placement": placement() },
    }));
    expect_code(&unknown, "kernel/invalid-input", "an unknown wire id is structured");
}

#[test]
fn wire_station_count_beyond_the_cap_refuses_and_a_thousand_pass() {
    // A collinear +z polyline of 10_001 stations (0.01 mm apart): G1-clean
    // and self-intersection-free, but the quadratic chord battery would try
    // ~5e7 non-adjacent pairs, so the station cap refuses first, naming the
    // count and the cap.
    let over_cap: Vec<Value> = (0..10_001)
        .map(|i| json!([0.0, 0.0, 0.01 * i as f64]))
        .collect();
    let wire = create_wire(json!(over_cap));
    let wire = wire["wire"].as_u64().expect("wire id") as u32;
    let error = run_err(json!({
        "op": "sweep.sweepWire",
        "args": { "wire": wire, "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "placement": placement() },
    }));
    expect_code(&error, "kernel/invalid-input", "a five-digit station count refuses");
    let message = error["message"].as_str().expect("message");
    assert!(message.contains("10001"), "the message names the count: {message}");
    assert!(message.contains("10000"), "the message names the cap: {message}");

    // A 1_000-station spine of the same shape sweeps the exact prism: the
    // stations span 0.01·999 = 9.99 mm of spine (999 chords).
    let within_cap: Vec<Value> = (0..1_000)
        .map(|i| json!([0.0, 0.0, 0.01 * i as f64]))
        .collect();
    let wire = create_wire(json!(within_cap));
    let wire = wire["wire"].as_u64().expect("wire id") as u32;
    let result = run_ok(json!({
        "op": "sweep.sweepWire",
        "args": { "wire": wire, "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "placement": placement() },
    }));
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    assert_close(volume_of(solid), 40.0 * 9.99, "the collinear spine is the Cavalieri prism");
}

#[test]
fn sweep_wire_of_a_closed_ring_spine_is_a_self_crossing() {
    // A closed 26-gon ring (circle radius 5 centred (10,10), 0.2417 rad per
    // joint — G1-clean, then station 27 repeats station 1 to close the
    // ring). Its wrap chord pair touches at the shared closure point, so
    // the chord-polyline battery answers distance 0 — the same verdict the
    // TS battery reaches with the identical clamped-segment distance.
    let ring = json!([
        [15.0, 10.0, 0.0],
        [14.85470908713026, 11.196578321437789, 0.0],
        [14.42728012826605, 12.323615860218842, 0.0],
        [13.742553740855506, 13.315613291203976, 0.0],
        [12.84032373365578, 14.114919329468282, 0.0],
        [11.77302443521268, 14.675081213427074, 0.0],
        [10.602683401276616, 14.96354437049027, 0.0],
        [9.397316598723386, 14.96354437049027, 0.0],
        [8.226975564787322, 14.675081213427074, 0.0],
        [7.1596762663442215, 14.114919329468282, 0.0],
        [6.257446259144496, 13.315613291203977, 0.0],
        [5.572719871733951, 12.323615860218844, 0.0],
        [5.145290912869741, 11.19657832143779, 0.0],
        [5.0, 10.0, 0.0],
        [5.145290912869739, 8.803421678562213, 0.0],
        [5.57271987173395, 7.676384139781158, 0.0],
        [6.257446259144493, 6.684386708796025, 0.0],
        [7.159676266344221, 5.8850806705317185, 0.0],
        [8.22697556478732, 5.324918786572926, 0.0],
        [9.397316598723382, 5.03645562950973, 0.0],
        [10.602683401276611, 5.03645562950973, 0.0],
        [11.773024435212678, 5.324918786572926, 0.0],
        [12.840323733655778, 5.885080670531718, 0.0],
        [13.742553740855504, 6.684386708796023, 0.0],
        [14.427280128266048, 7.676384139781154, 0.0],
        [14.85470908713026, 8.803421678562207, 0.0],
        [15.0, 10.0, 0.0],
    ]);
    let created = create_wire(ring);
    let wire = created["wire"].as_u64().expect("wire id") as u32;
    let crossing = run_err(json!({
        "op": "sweep.sweepWire",
        "args": { "wire": wire, "loop": rect_loop(0.0, 0.0, 10.0, 4.0), "placement": placement() },
    }));
    expect_code(&crossing, "kernel/invalid-input", "the closed ring grazes itself at the wrap");
    assert!(
        crossing["message"].as_str().expect("message").contains("crosses itself"),
        "the decline names the chord-polyline crossing: {crossing}"
    );
}
