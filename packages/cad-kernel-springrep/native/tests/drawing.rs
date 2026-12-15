//! End-to-end tests for the `draw.hiddenLines` family — the contract's base
//! drawing view over SpringRep's exact hidden-line removal. The analytic
//! expectations are the box's exact projected geometry: the sheet axes are
//! the contract's `viewBasis` (`u = p·right, v = p·up` with
//! `right = up × ê` after one Gram-Schmidt purification), so every pin
//! below is a closed-form coordinate. Each test runs on its own thread, so
//! each owns a fresh thread-local arena (ids start at 1).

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

/// Creates the contract's canonical box, asserting its handle and faces.
fn make_box(width: f64, depth: f64, height: f64) -> u32 {
    let result = run_ok(json!({
        "op": "primitive.box",
        "args": { "width": width, "depth": depth, "height": height },
    }));
    assert_eq!(result["faces"], 6, "a box has six faces");
    result["solid"].as_u64().expect("solid id is a number") as u32
}

/// Reads a drawing result's chain set as flat `(u, v)` point lists.
fn chains(result: &Value, set: &str) -> Vec<Vec<(f64, f64)>> {
    result[set]
        .as_array()
        .unwrap_or_else(|| panic!("{set} is an array"))
        .iter()
        .map(|chain| {
            chain
                .as_array()
                .expect("a chain is an array of points")
                .iter()
                .map(|point| {
                    let coords = point.as_array().expect("a [u, v] pair");
                    assert_eq!(coords.len(), 2, "a chain point is a [u, v] pair");
                    (
                        coords[0].as_f64().expect("u is a number"),
                        coords[1].as_f64().expect("v is a number"),
                    )
                })
                .collect()
        })
        .collect()
}

/// Reads a drawing result's bounds as `(min2, max2)`.
fn bounds_of(result: &Value) -> ((f64, f64), (f64, f64)) {
    let bounds = result["bounds"]
        .as_object()
        .expect("bounds carry min2/max2");
    let read = |key: &str| {
        let pair = bounds[key].as_array().expect("a [u, v] pair");
        (
            pair[0].as_f64().expect("u"),
            pair[1].as_f64().expect("v"),
        )
    };
    (read("min2"), read("max2"))
}

const EPSILON: f64 = 1e-9;

fn assert_close(actual: f64, expected: f64, what: &str) {
    let scale = expected.abs().max(1.0);
    assert!(
        (actual - expected).abs() <= EPSILON * scale,
        "{what}: expected {expected}, got {actual}"
    );
}

fn assert_point_close(actual: (f64, f64), expected: (f64, f64), what: &str) {
    assert_close(actual.0, expected.0, &format!("{what} u"));
    assert_close(actual.1, expected.1, &format!("{what} v"));
}

/// Runs `draw.hiddenLines` with explicit arguments.
fn hidden_lines(solid: u32, eye: [f64; 3], up: Option<[f64; 3]>) -> Value {
    let mut args = json!({ "solid": solid, "eye": eye });
    if let Some(up) = up {
        args["up"] = json!(up);
    }
    run_ok(json!({ "op": "draw.hiddenLines", "args": args }))
}

/// The top view of a plain box (eye +z, up +y): the sheet axes are the
/// world x/y, so the drawing is the exact outline square. SpringRep draws
/// every stroke: the four top edges AND the four bottom edges (whose
/// occlusion rays slide just outside the side walls, so the coincident
/// outline square is drawn twice — correct in projection) plus the four
/// vertical edges, which project to the four corner points. A convex body
/// from an axis view hides nothing.
#[test]
fn box_top_view_draws_the_outline_square_and_hides_nothing() {
    let solid = make_box(30.0, 20.0, 10.0);
    let result = hidden_lines(solid, [0.0, 0.0, 1.0], Some([0.0, 1.0, 0.0]));
    let visible = chains(&result, "visible");
    let hidden = chains(&result, "hidden");

    assert_eq!(hidden.len(), 0, "a convex box from an axis view hides nothing");
    assert_eq!(visible.len(), 12, "twelve strokes: two coincident squares and four corner points");
    assert!(
        visible.iter().all(|chain| chain.len() == 17),
        "each full stroke walks at its 16-station minimum plus its end"
    );

    // The four square edges, each drawn twice (top edge + coincident
    // bottom edge), plus four degenerate corner chains.
    let mut edges: Vec<((f64, f64), (f64, f64))> = Vec::new();
    let mut corners: Vec<(f64, f64)> = Vec::new();
    for chain in &visible {
        let first = chain[0];
        let last = chain[chain.len() - 1];
        if (first.0 - last.0).abs() <= EPSILON && (first.1 - last.1).abs() <= EPSILON {
            assert!(
                chain.iter().all(|p| (p.0 - first.0).abs() <= EPSILON && (p.1 - first.1).abs() <= EPSILON),
                "a vertical edge projects to one point, all stations on it"
            );
            corners.push(first);
        } else {
            edges.push((first, last));
        }
    }
    corners.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.total_cmp(&b.1)));
    let expected_corners = [(0.0, 0.0), (0.0, 20.0), (30.0, 0.0), (30.0, 20.0)];
    assert_eq!(corners.len(), 4, "the four vertical edges project to the four corners");
    for (actual, expected) in corners.iter().zip(expected_corners) {
        assert_point_close(*actual, expected, "corner chain");
    }

    let mut expected_edges: Vec<((f64, f64), (f64, f64))> = vec![
        ((0.0, 0.0), (30.0, 0.0)),
        ((0.0, 0.0), (30.0, 0.0)),
        ((0.0, 20.0), (0.0, 0.0)),
        ((0.0, 20.0), (0.0, 0.0)),
        ((30.0, 0.0), (30.0, 20.0)),
        ((30.0, 0.0), (30.0, 20.0)),
        ((30.0, 20.0), (0.0, 20.0)),
        ((30.0, 20.0), (0.0, 20.0)),
    ];
    expected_edges.sort_by(|a, b| {
        a.0 .0.total_cmp(&b.0 .0)
            .then(a.0 .1.total_cmp(&b.0 .1))
            .then(a.1 .0.total_cmp(&b.1 .0))
            .then(a.1 .1.total_cmp(&b.1 .1))
    });
    let mut actual_edges: Vec<((f64, f64), (f64, f64))> = edges.clone();
    actual_edges.sort_by(|a, b| {
        a.0 .0.total_cmp(&b.0 .0)
            .then(a.0 .1.total_cmp(&b.0 .1))
            .then(a.1 .0.total_cmp(&b.1 .0))
            .then(a.1 .1.total_cmp(&b.1 .1))
    });
    assert_eq!(actual_edges.len(), expected_edges.len(), "eight edge chains");
    for (actual, expected) in actual_edges.iter().zip(&expected_edges) {
        assert_point_close(actual.0, expected.0, "edge chain start");
        assert_point_close(actual.1, expected.1, "edge chain end");
    }

    let ((min_u, min_v), (max_u, max_v)) = bounds_of(&result);
    assert_point_close((min_u, min_v), (0.0, 0.0), "bounds min2");
    assert_point_close((max_u, max_v), (30.0, 20.0), "bounds max2");
}

/// The isometric view (eye (1,1,1), up +z): the sheet axes are
/// `up = (−1,−1,2)/√6` and `right = up × ê = (−1,1,0)/√2`, so a world
/// point `(x, y, z)` lands at `(u, v) = ((y−x)/√2, (2z−x−y)/√6)`. Exactly
/// the three far-corner edges — the two bottom edges and the vertical edge
/// meeting at the origin, each between two unseen faces — hide behind the
/// body; every other stroke stays visible.
#[test]
fn box_isometric_view_hides_exactly_the_far_corner_edges() {
    let solid = make_box(30.0, 20.0, 10.0);
    let result = hidden_lines(solid, [1.0, 1.0, 1.0], Some([0.0, 0.0, 1.0]));
    let visible = chains(&result, "visible");
    let hidden = chains(&result, "hidden");

    assert_eq!(visible.len(), 9, "nine strokes stay visible");
    assert_eq!(hidden.len(), 3, "the three far-corner edges hide");
    assert!(
        visible.iter().chain(hidden.iter()).all(|chain| chain.len() == 17),
        "each full stroke walks at its 16-station minimum plus its end"
    );

    // The hidden set, in closed-form sheet coordinates.
    let sqrt2 = 2.0_f64.sqrt();
    let sqrt6 = 6.0_f64.sqrt();
    let at = |x: f64, y: f64, z: f64| ((y - x) / sqrt2, (2.0 * z - x - y) / sqrt6);
    let mut expected_hidden: Vec<((f64, f64), (f64, f64))> = vec![
        // Bottom edge along x, from the origin to (30, 0, 0).
        (at(0.0, 0.0, 0.0), at(30.0, 0.0, 0.0)),
        // Far vertical edge, from the origin up to (0, 0, 10).
        (at(0.0, 0.0, 0.0), at(0.0, 0.0, 10.0)),
        // Bottom edge along y, from (0, 20, 0) back to the origin.
        (at(0.0, 20.0, 0.0), at(0.0, 0.0, 0.0)),
    ];
    expected_hidden.sort_by(|a, b| {
        a.0 .0.total_cmp(&b.0 .0)
            .then(a.0 .1.total_cmp(&b.0 .1))
            .then(a.1 .0.total_cmp(&b.1 .0))
            .then(a.1 .1.total_cmp(&b.1 .1))
    });
    let mut actual_hidden: Vec<((f64, f64), (f64, f64))> = hidden
        .iter()
        .map(|chain| (chain[0], chain[chain.len() - 1]))
        .collect();
    actual_hidden.sort_by(|a, b| {
        a.0 .0.total_cmp(&b.0 .0)
            .then(a.0 .1.total_cmp(&b.0 .1))
            .then(a.1 .0.total_cmp(&b.1 .0))
            .then(a.1 .1.total_cmp(&b.1 .1))
    });
    for (actual, expected) in actual_hidden.iter().zip(&expected_hidden) {
        assert_point_close(actual.0, expected.0, "hidden chain start");
        assert_point_close(actual.1, expected.1, "hidden chain end");
    }

    // Bounds: the projection of the box's eight corners.
    let ((min_u, min_v), (max_u, max_v)) = bounds_of(&result);
    assert_point_close((min_u, min_v), (-30.0 / sqrt2, -50.0 / sqrt6), "bounds min2");
    assert_point_close((max_u, max_v), (20.0 / sqrt2, 20.0 / sqrt6), "bounds max2");
}

/// An up hint with an eye-parallel component purifies to the hint's
/// in-plane remainder: eye +x with the 45° hint (1,0,1) draws exactly what
/// the pure +z hint draws — the front view with `u = y`, `v = z`.
#[test]
fn an_up_hint_with_an_eye_component_purifies_to_the_front_view() {
    let solid = make_box(30.0, 20.0, 10.0);
    let purified = hidden_lines(solid, [1.0, 0.0, 0.0], Some([1.0, 0.0, 1.0]));
    let reference = hidden_lines(solid, [1.0, 0.0, 0.0], Some([0.0, 0.0, 1.0]));
    assert_eq!(purified, reference, "the 45° hint purifies to the same drawing as pure +z");
    let visible = chains(&purified, "visible");
    let hidden = chains(&purified, "hidden");
    assert_eq!(hidden.len(), 0, "the front view of a convex box hides nothing");
    assert_eq!(visible.len(), 12, "twelve strokes, the front-view analogue of the top view");
    let ((min_u, min_v), (max_u, max_v)) = bounds_of(&purified);
    assert_point_close((min_u, min_v), (0.0, 0.0), "front bounds min2");
    assert_point_close((max_u, max_v), (20.0, 10.0), "front bounds max2 (u = y, v = z)");
}

/// An ABSENT up hint derives one deterministically with SpringRep's own
/// `any_perpendicular` convention — which for the +z eye yields the
/// contract's canonical top hint +y, so the derived frame draws the exact
/// canonical top view (u = x, v = y).
#[test]
fn an_absent_up_hint_derives_the_canonical_top_frame() {
    let solid = make_box(30.0, 20.0, 10.0);
    let derived = hidden_lines(solid, [0.0, 0.0, 1.0], None);
    let canonical = hidden_lines(solid, [0.0, 0.0, 1.0], Some([0.0, 1.0, 0.0]));
    assert_eq!(derived, canonical, "the derived hint equals the canonical +y top hint");
    let ((min_u, min_v), (max_u, max_v)) = bounds_of(&derived);
    assert_point_close((min_u, min_v), (0.0, 0.0), "derived bounds min2");
    assert_point_close((max_u, max_v), (30.0, 20.0), "derived bounds max2 (u = x, v = y)");
}

/// A cylinder seen from +x: the curved face's silhouette draws as the two
/// grazing generators (exact lines at u = ±radius spanning the height, the
/// wrapper's fineness note against the OCCT adapter's 16-station walk —
/// these outlines are exact polylines), the caps' circles project onto the
/// cap edges' exact segments, and a convex body from any axis view hides
/// nothing. Bounds are exact whatever the sampling tolerance.
#[test]
fn a_cylinder_side_view_draws_its_two_grazing_generators_exactly() {
    let result = run_ok(json!({
        "op": "primitive.cylinder",
        "args": { "radius": 5, "height": 10 },
    }));
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    let drawing = hidden_lines(solid, [1.0, 0.0, 0.0], Some([0.0, 0.0, 1.0]));
    let visible = chains(&drawing, "visible");
    let hidden = chains(&drawing, "hidden");
    assert_eq!(hidden.len(), 0, "a convex cylinder from an axis view hides nothing");

    // The two generators: full-height chains at u = −5 and u = +5.
    for generator_u in [-5.0, 5.0] {
        assert!(
            visible.iter().any(|chain| {
                let first = chain[0];
                let last = chain[chain.len() - 1];
                (first.0 - generator_u).abs() <= EPSILON
                    && (last.0 - generator_u).abs() <= EPSILON
                    && (first.1 - 0.0).abs() <= EPSILON
                    && (last.1 - 10.0).abs() <= EPSILON
            }),
            "a grazing generator runs u = {generator_u}, v = 0..10"
        );
    }

    let ((min_u, min_v), (max_u, max_v)) = bounds_of(&drawing);
    assert_point_close((min_u, min_v), (-5.0, 0.0), "cylinder bounds min2");
    assert_point_close((max_u, max_v), (5.0, 10.0), "cylinder bounds max2");

    // A tighter tolerance redraws the same exact geometry (the sampling
    // only densifies curved strokes; the bounds and generator stations
    // stay put). Half the default, still above the sampling floor.
    let fine = run_ok(json!({
        "op": "draw.hiddenLines",
        "args": { "solid": solid, "eye": [1.0, 0.0, 0.0], "up": [0.0, 0.0, 1.0], "tolerance": 5e-4 },
    }));
    let ((min_u, min_v), (max_u, max_v)) = bounds_of(&fine);
    assert_point_close((min_u, min_v), (-5.0, 0.0), "fine-tolerance bounds min2");
    assert_point_close((max_u, max_v), (5.0, 10.0), "fine-tolerance bounds max2");
    assert_eq!(fine["hidden"].as_array().unwrap().len(), 0);
}

/// The empty solid draws nothing: both chain sets empty, bounds `null`
/// (never a degenerate box of infinities crossing the wire).
#[test]
fn the_empty_solid_draws_nothing_with_null_bounds() {
    let a = make_box(10.0, 10.0, 10.0);
    let b = make_box(10.0, 10.0, 10.0);
    let moved = run_ok(json!({
        "op": "solid.transform",
        "args": { "solid": b, "x": 100, "y": 0, "z": 0 },
    }));
    let moved = moved["solid"].as_u64().unwrap() as u32;
    let empty = run_ok(json!({
        "op": "boolean.intersection",
        "args": { "operands": [a, moved] },
    }));
    let empty = empty["solid"].as_u64().unwrap() as u32;
    let result = hidden_lines(empty, [0.0, 0.0, 1.0], Some([0.0, 1.0, 0.0]));
    assert_eq!(result["visible"].as_array().unwrap().len(), 0);
    assert_eq!(result["hidden"].as_array().unwrap().len(), 0);
    assert!(result["bounds"].is_null(), "no strokes, no bounds");
}

/// A sheet (faces in no solid) carries no hidden-line picture — the honest
/// answer declines rather than silently draw nothing.
#[test]
fn a_sheet_refuses_instead_of_drawing_nothing() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = run_ok(json!({ "op": "solid.topology", "args": { "solid": solid } }));
    let first_face = topology["faces"][0]["ordinal"].as_i64().expect("ordinal");
    let sheet = run_ok(json!({
        "op": "sheet.fromFaces",
        "args": { "solid": solid, "faces": [first_face] },
    }));
    let sheet = sheet["solid"].as_u64().unwrap() as u32;
    let error = run_err(json!({
        "op": "draw.hiddenLines",
        "args": { "solid": sheet, "eye": [0.0, 0.0, 1.0], "up": [0.0, 1.0, 0.0] },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
    assert!(
        error["message"]
            .as_str()
            .expect("message")
            .contains("open sheet"),
        "the refusal names the sheet: {error}"
    );
}

/// The structured input battery: a zero eye, an up hint parallel or
/// anti-parallel to the eye (within the documented 1 − 1e-9 threshold), a
/// non-positive tolerance, and an unknown solid all refuse
/// `kernel/invalid-input` before any geometry.
#[test]
fn the_input_battery_refuses_structured() {
    let solid = make_box(30.0, 20.0, 10.0);

    {
        let error = run_err(json!({
            "op": "draw.hiddenLines",
            "args": { "solid": solid, "eye": [0.0, 0.0, 0.0], "up": [0.0, 1.0, 0.0] },
        }));
        assert_eq!(error["code"], "kernel/invalid-input", "a zero eye refuses: {error}");
        assert!(
            error["message"].as_str().expect("message").contains("non-zero"),
            "the refusal names the zero eye: {error}"
        );
    }

    for up in [[0.0, 0.0, 2.0], [0.0, 0.0, -1.0], [1e-10, 0.0, 1.0]] {
        let error = run_err(json!({
            "op": "draw.hiddenLines",
            "args": { "solid": solid, "eye": [0.0, 0.0, 1.0], "up": up },
        }));
        assert_eq!(error["code"], "kernel/invalid-input", "a parallel up hint refuses: {error}");
        assert!(
            error["message"]
                .as_str()
                .expect("message")
                .contains("parallel to the eye"),
            "the refusal names the parallel hint: {error}"
        );
    }

    for tolerance in [0.0, -1e-3] {
        let error = run_err(json!({
            "op": "draw.hiddenLines",
            "args": { "solid": solid, "eye": [0.0, 0.0, 1.0], "tolerance": tolerance },
        }));
        assert_eq!(error["code"], "kernel/invalid-input", "a non-positive tolerance refuses");
    }

    // A strictly positive tolerance below the sampling floor refuses too
    // (stroke sampling grows as 1/tolerance with no internal floor), with
    // the value and the floor in the message; the absent-tolerance default
    // sits far above the floor and draws.
    {
        let error = run_err(json!({
            "op": "draw.hiddenLines",
            "args": { "solid": solid, "eye": [0.0, 0.0, 1.0], "tolerance": 1e-300 },
        }));
        assert_eq!(error["code"], "kernel/invalid-input", "a sub-floor tolerance refuses: {error}");
        let message = error["message"].as_str().expect("message");
        assert!(
            message.contains("tolerance") && message.contains("0.0001"),
            "the message names the floor: {message}"
        );
        let drawn = run_ok(json!({
            "op": "draw.hiddenLines",
            "args": { "solid": solid, "eye": [0.0, 0.0, 1.0] },
        }));
        assert!(
            !drawn["visible"].as_array().expect("visible").is_empty(),
            "the default tolerance draws the box"
        );
    }

    let error = run_err(json!({
        "op": "draw.hiddenLines",
        "args": { "solid": 424242, "eye": [0.0, 0.0, 1.0] },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "an unknown solid refuses");

    // A malformed argument shape is the caller's failure.
    let error = run_err(json!({
        "op": "draw.hiddenLines",
        "args": { "solid": solid, "eye": "up" },
    }));
    assert_eq!(error["code"], "kernel/invalid-request");
}

/// Two calls on the same solid and view serialize to identical bytes (the
/// deterministic chain order, the OCCT adapter's discipline).
#[test]
fn repeated_calls_answer_byte_identically() {
    let solid = make_box(30.0, 20.0, 10.0);
    let first = hidden_lines(solid, [1.0, 1.0, 1.0], Some([0.0, 0.0, 1.0]));
    let second = hidden_lines(solid, [1.0, 1.0, 1.0], Some([0.0, 0.0, 1.0]));
    assert_eq!(first.to_string(), second.to_string());
}
