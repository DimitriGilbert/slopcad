//! End-to-end tests over the JSON protocol: the whole program a TS adapter
//! would drive, one `execute()` call at a time. Each test runs on its own
//! thread, so each owns a fresh thread-local arena (ids start at 1).

use serde_json::{Value, json};

use springrep_wasm::{execute, version};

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

#[test]
fn version_reports_kernel_and_wrapper() {
    let reported: Value =
        serde_json::from_str(&version()).expect("version() answered valid JSON");
    assert_eq!(reported["springrep"], springrep::VERSION);
    assert_eq!(reported["wrapper"], "0.1.0");
}

#[test]
fn primitives_place_by_the_contract_conventions() {
    let box_result = run_ok(json!({
        "op": "primitive.box",
        "args": { "width": 60, "depth": 40, "height": 8 },
    }));
    assert_eq!(box_result["solid"], 1, "the first handle is 1");
    assert_eq!(box_result["faces"], 6);
    let (min, max) = bounds_of(1);
    assert_eq!(min, [0.0, 0.0, 0.0], "the box's min corner sits at the origin");
    assert_eq!(max, [60.0, 40.0, 8.0]);

    let cylinder_result = run_ok(json!({
        "op": "primitive.cylinder",
        "args": { "radius": 10, "height": 5 },
    }));
    assert_eq!(cylinder_result["solid"], 2);
    let (min, max) = bounds_of(2);
    assert_eq!(min, [-10.0, -10.0, 0.0], "the cylinder spans z 0..height");
    assert_eq!(max, [10.0, 10.0, 5.0]);

    let sphere_result = run_ok(json!({
        "op": "primitive.sphere",
        "args": { "radius": 3 },
    }));
    assert_eq!(sphere_result["faces"], 1, "a sphere is one face");
    let (min, max) = bounds_of(3);
    assert_eq!(min, [-3.0, -3.0, -3.0], "the sphere is origin-centred");
    assert_eq!(max, [3.0, 3.0, 3.0]);

    let cone_result = run_ok(json!({
        "op": "primitive.cone",
        "args": { "bottomRadius": 4, "topRadius": 0, "height": 6 },
    }));
    let (min, max) = bounds_of(cone_result["solid"].as_u64().unwrap() as u32);
    assert_eq!(min, [-4.0, -4.0, 0.0], "the cone's bottom radius sits at z 0");
    assert_eq!(max, [4.0, 4.0, 6.0]);

    let ellipsoid_result = run_ok(json!({
        "op": "primitive.ellipsoid",
        "args": { "radiusX": 5, "radiusY": 2, "radiusZ": 1 },
    }));
    let ellipsoid = ellipsoid_result["solid"].as_u64().unwrap() as u32;
    assert_close(volume_of(ellipsoid), 4.0 / 3.0 * std::f64::consts::PI * 5.0 * 2.0 * 1.0, "ellipsoid volume");

    let torus_result = run_ok(json!({
        "op": "primitive.torus",
        "args": { "majorRadius": 10, "minorRadius": 2 },
    }));
    let torus = torus_result["solid"].as_u64().unwrap() as u32;
    assert_eq!(torus_result["faces"], 1, "a ring torus is one face");
    assert_close(
        volume_of(torus),
        2.0 * std::f64::consts::PI * std::f64::consts::PI * 10.0 * 2.0 * 2.0,
        "torus volume (Pappus)",
    );
    let (min, max) = bounds_of(torus);
    assert_eq!(min, [-12.0, -12.0, -2.0], "the torus rings the z axis");
    assert_eq!(max, [12.0, 12.0, 2.0]);
}

#[test]
fn plate_with_through_bore_measures_exactly() {
    let plate = make_box(60.0, 40.0, 8.0);
    let bore = run_ok(json!({
        "op": "primitive.cylinder",
        "args": { "radius": 12, "height": 10 },
    }));
    let bore = bore["solid"].as_u64().unwrap() as u32;
    // Centre the tool in the plate (the box spans from the origin) and
    // overhang it by one millimetre each way, so the through bore never
    // asks the boolean about coincident faces.
    let moved_bore = run_ok(json!({
        "op": "solid.transform",
        "args": { "solid": bore, "x": 30, "y": 20, "z": -1 },
    }));
    let moved_bore = moved_bore["solid"].as_u64().unwrap() as u32;

    let cut_result = run_ok(json!({
        "op": "boolean.difference",
        "args": { "target": plate, "tools": [moved_bore] },
    }));
    let cut = cut_result["solid"].as_u64().unwrap() as u32;

    let expected = 60.0 * 40.0 * 8.0 - std::f64::consts::PI * 12.0 * 12.0 * 8.0;
    assert_close(volume_of(cut), expected, "plate-with-bore volume");
    // Six plate faces (top and bottom pierced, still one face each) plus the
    // bore's single lateral face — SpringRep extrudes the bore as one
    // cylindrical face and its seam edge does not split it at the boolean.
    assert_eq!(cut_result["faces"], 7);

    let area_result = run_ok(json!({ "op": "measure.area", "args": { "solid": cut } }));
    let area = area_result["value"].as_f64().expect("area is a number");
    // The exact closed form: two pierced 60×40 faces, four 8-tall walls, and
    // the bore's 2π·12·8 cylindrical wall (a dropped OR double-counted bore
    // wall moves this by ±192π ≈ 603 mm²).
    let expected_area = 2.0 * (60.0 * 40.0 - std::f64::consts::PI * 12.0 * 12.0)
        + 2.0 * (60.0 + 40.0) * 8.0
        + 2.0 * std::f64::consts::PI * 12.0 * 8.0;
    assert_close(area, expected_area, "plate-with-bore area");

    let faces_result = run_ok(json!({ "op": "solid.faceCount", "args": { "solid": cut } }));
    assert_eq!(faces_result["faces"], 7);
}

#[test]
fn tessellation_is_a_valid_indexed_soup() {
    let solid = make_box(30.0, 20.0, 10.0);
    let result = run_ok(json!({
        "op": "solid.tessellate",
        "args": { "solid": solid, "linear": 0.1, "angular": 0.5 },
    }));
    let positions = result["positions"].as_array().expect("positions array");
    let indices = result["indices"].as_array().expect("indices array");
    assert!(
        !positions.is_empty(),
        "a non-empty solid tessellates to a non-empty soup"
    );
    assert_eq!(indices.len() % 3, 0, "triangle indices come in triples");
    let vertex_count = positions.len() / 3;
    assert_eq!(positions.len() % 3, 0, "positions come in xyz triples");
    for index in indices {
        let index = index.as_u64().expect("an index");
        assert!(
            (index as usize) < vertex_count,
            "index {index} is within {vertex_count} vertices"
        );
    }
    // A box's soup, however triangulated, stays inside its bounds.
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for triple in positions.chunks(3) {
        for axis in 0..3 {
            let value = triple[axis].as_f64().expect("a coordinate");
            min[axis] = min[axis].min(value);
            max[axis] = max[axis].max(value);
        }
    }
    assert_eq!(min, [0.0, 0.0, 0.0]);
    assert_eq!(max, [30.0, 20.0, 10.0]);
}

#[test]
fn tessellate_deflections_below_the_floors_refuse() {
    let solid = make_box(30.0, 20.0, 10.0);
    // Sampling grows as 1/deflection with no internal floor (1e-9 angular ≈
    // 6.3e9 samples ≈ ~34 GB on wasm32), so degenerate deflections are
    // refused by name — the value and the floor both in the message.
    let error = run_err(json!({
        "op": "solid.tessellate",
        "args": { "solid": solid, "linear": 1e-9, "angular": 0.1 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "{error}");
    let message = error["message"].as_str().expect("message");
    assert!(
        message.contains("linear") && message.contains("0.0001"),
        "the message names the linear floor: {message}"
    );

    let error = run_err(json!({
        "op": "solid.tessellate",
        "args": { "solid": solid, "linear": 0.1, "angular": 1e-9 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "{error}");
    let message = error["message"].as_str().expect("message");
    assert!(
        message.contains("angular") && message.contains("0.001"),
        "the message names the angular floor: {message}"
    );

    // The adapter-pinned defaults sit comfortably above the floors.
    let result = run_ok(json!({
        "op": "solid.tessellate",
        "args": { "solid": solid, "linear": 0.1, "angular": 0.1 },
    }));
    assert!(
        !result["positions"].as_array().expect("positions").is_empty(),
        "the pinned defaults tessellate"
    );
}

#[test]
fn tessellate_of_the_empty_solid_is_an_empty_soup() {
    let a = make_box(10.0, 10.0, 10.0);
    let b = make_box(10.0, 10.0, 10.0);
    // Disjoint operands intersect to the empty solid (translated apart).
    let moved = run_ok(json!({
        "op": "solid.transform",
        "args": { "solid": b, "x": 100, "y": 0, "z": 0 },
    }));
    let moved = moved["solid"].as_u64().unwrap() as u32;
    let result = run_ok(json!({
        "op": "boolean.intersection",
        "args": { "operands": [a, moved] },
    }));
    let empty = result["solid"].as_u64().unwrap() as u32;
    assert_eq!(result["faces"], 0, "the empty solid has no faces");
    assert_eq!(volume_of(empty), 0.0);
    let soup = run_ok(json!({
        "op": "solid.tessellate",
        "args": { "solid": empty, "linear": 0.1, "angular": 0.5 },
    }));
    assert_eq!(soup["positions"].as_array().unwrap().len(), 0);
    assert_eq!(soup["indices"].as_array().unwrap().len(), 0);
    let bounds = run_err(json!({ "op": "measure.bounds", "args": { "solid": empty } }));
    assert_eq!(bounds["code"], "kernel/bounds-empty");
}

#[test]
fn translation_moves_bounds_exactly() {
    let solid = make_box(10.0, 20.0, 5.0);
    let result = run_ok(json!({
        "op": "solid.transform",
        "args": { "solid": solid, "x": 7, "y": -3, "z": 2 },
    }));
    let moved = result["solid"].as_u64().unwrap() as u32;
    let (min, max) = bounds_of(moved);
    assert_eq!(min, [7.0, -3.0, 2.0]);
    assert_eq!(max, [17.0, 17.0, 7.0]);
    // The source handle stays alive and untouched.
    let (min, max) = bounds_of(solid);
    assert_eq!(min, [0.0, 0.0, 0.0]);
    assert_eq!(max, [10.0, 20.0, 5.0]);
}

#[test]
fn rotation_and_scale_follow_the_contract_order() {
    // A 10×20×5 box rotated +90° about z: x extents become y's and vice versa.
    let solid = make_box(10.0, 20.0, 5.0);
    let quarter = std::f64::consts::FRAC_PI_2;
    let result = run_ok(json!({
        "op": "solid.transform",
        "args": {
            "solid": solid,
            "x": 1, "y": 2, "z": 3,
            "rotation": { "axis": [0, 0, 1], "angle": quarter },
        },
    }));
    let rotated = result["solid"].as_u64().unwrap() as u32;
    let (min, max) = bounds_of(rotated);
    // p ↦ R·p + t: x ↦ −y + 1, y ↦ x + 2.
    assert_close(min[0], -20.0 + 1.0, "rotated min x");
    assert_close(max[0], 0.0 + 1.0, "rotated max x");
    assert_close(min[1], 0.0 + 2.0, "rotated min y");
    assert_close(max[1], 10.0 + 2.0, "rotated max y");
    assert_eq!(min[2], 3.0);
    assert_eq!(max[2], 8.0);

    // Scale 2 about the world origin doubles bounds and volumes by 8.
    let scaled_result = run_ok(json!({
        "op": "solid.transform",
        "args": { "solid": solid, "x": 0, "y": 0, "z": 0, "scale": 2 },
    }));
    let scaled = scaled_result["solid"].as_u64().unwrap() as u32;
    let (min, max) = bounds_of(scaled);
    assert_eq!(min, [0.0, 0.0, 0.0]);
    assert_eq!(max, [20.0, 40.0, 10.0]);
    assert_close(volume_of(scaled), 10.0 * 20.0 * 5.0 * 8.0, "scaled volume");
}

#[test]
fn mirror_reflects_bounds_and_keeps_volume() {
    let solid = make_box(60.0, 40.0, 8.0);
    let volume = volume_of(solid);

    let through_origin = run_ok(json!({
        "op": "solid.mirror",
        "args": { "solid": solid, "axis": "x", "offset": 0 },
    }));
    let mirrored = through_origin["solid"].as_u64().unwrap() as u32;
    assert_close(volume_of(mirrored), volume, "mirror keeps volume");
    let (min, max) = bounds_of(mirrored);
    assert_eq!(min, [-60.0, 0.0, 0.0]);
    assert_eq!(max, [0.0, 40.0, 8.0]);

    // Offset 5 reflects c ↦ 10 − c on the plane's axis only.
    let offset_plane = run_ok(json!({
        "op": "solid.mirror",
        "args": { "solid": solid, "axis": "z", "offset": 5 },
    }));
    let mirrored = offset_plane["solid"].as_u64().unwrap() as u32;
    let (min, max) = bounds_of(mirrored);
    assert_eq!(min, [0.0, 0.0, 10.0 - 8.0]);
    assert_eq!(max, [60.0, 40.0, 10.0 - 0.0]);
    assert_close(volume_of(mirrored), volume, "offset mirror keeps volume");
}

#[test]
fn booleans_combine_measure_and_chain() {
    let a = make_box(10.0, 10.0, 10.0);
    let b = make_box(10.0, 10.0, 10.0);
    let moved = run_ok(json!({
        "op": "solid.transform",
        "args": { "solid": b, "x": 10, "y": 0, "z": 0 },
    }));
    let moved = moved["solid"].as_u64().unwrap() as u32;

    let union_result = run_ok(json!({
        "op": "boolean.union",
        "args": { "operands": [a, moved] },
    }));
    let joined = union_result["solid"].as_u64().unwrap() as u32;
    assert_close(volume_of(joined), 2000.0, "union of touching halves");
    assert_eq!(union_result["faces"], 6, "the fused block's coplanar faces merge");

    let difference_result = run_ok(json!({
        "op": "boolean.difference",
        "args": { "target": joined, "tools": [b] },
    }));
    let cut = difference_result["solid"].as_u64().unwrap() as u32;
    assert_close(volume_of(cut), 1000.0, "difference restores the first half");

    let intersection_result = run_ok(json!({
        "op": "boolean.intersection",
        "args": { "operands": [joined, b, b] },
    }));
    let common = intersection_result["solid"].as_u64().unwrap() as u32;
    assert_close(volume_of(common), 1000.0, "n-ary intersection of a box with itself twice");
}

#[test]
fn dispose_releases_and_handles_stay_monotonic() {
    let a = make_box(5.0, 5.0, 5.0);
    let b = make_box(5.0, 5.0, 5.0);
    assert_eq!(b, a + 1, "handles increase monotonically");

    let disposed = run_ok(json!({ "op": "solid.dispose", "args": { "solid": a } }));
    assert_eq!(disposed, json!({}), "dispose answers an empty result");

    let after = run_err(json!({ "op": "measure.volume", "args": { "solid": a } }));
    assert_eq!(after["code"], "kernel/invalid-input");
    assert!(after["message"]
        .as_str()
        .expect("message is a string")
        .contains(&a.to_string()));

    // Disposing an unknown handle never fails (the contract's convention).
    let again = run_ok(json!({ "op": "solid.dispose", "args": { "solid": a } }));
    assert_eq!(again, json!({}));

    let c = make_box(5.0, 5.0, 5.0);
    assert_eq!(c, b + 1, "disposed handles are never reused");
}

#[test]
fn structured_errors_never_panic() {
    let malformed = run_err(json!("not an object"));
    assert_eq!(malformed["code"], "kernel/invalid-request");

    let unknown_op = run_err(json!({ "op": "no.such.op", "args": {} }));
    assert_eq!(unknown_op["code"], "kernel/invalid-request");
    assert!(unknown_op["message"]
        .as_str()
        .expect("message is a string")
        .contains("no.such.op"));

    let bad_args = run_err(json!({ "op": "primitive.box", "args": { "width": "wide", "depth": 1, "height": 1 } }));
    assert_eq!(bad_args["code"], "kernel/invalid-request");

    let missing_args = run_err(json!({ "op": "primitive.box" }));
    assert_eq!(missing_args["code"], "kernel/invalid-request");

    let bad_id = run_err(json!({ "op": "measure.volume", "args": { "solid": 424242 } }));
    assert_eq!(bad_id["code"], "kernel/invalid-input");

    let negative = run_err(json!({
        "op": "primitive.sphere",
        "args": { "radius": -1 },
    }));
    assert_eq!(negative["code"], "kernel/invalid-input");

    let zero_axis = run_err(json!({
        "op": "solid.transform",
        "args": { "solid": 1, "x": 0, "y": 0, "z": 0, "rotation": { "axis": [0, 0, 0], "angle": 1 } },
    }));
    assert_eq!(zero_axis["code"], "kernel/invalid-input");

    let bad_scale = run_err(json!({
        "op": "solid.transform",
        "args": { "solid": 1, "x": 0, "y": 0, "z": 0, "scale": 0 },
    }));
    assert_eq!(bad_scale["code"], "kernel/invalid-input");

    let unary_union = run_err(json!({ "op": "boolean.union", "args": { "operands": [1] } }));
    assert_eq!(unary_union["code"], "kernel/invalid-input");

    let toolless = run_err(json!({
        "op": "boolean.difference",
        "args": { "target": 1, "tools": [] },
    }));
    assert_eq!(toolless["code"], "kernel/invalid-input");

    // Every error response carries both fields, and nothing else leaks.
    for error in [malformed, unknown_op, bad_args, missing_args, bad_id, negative, zero_axis, bad_scale, unary_union, toolless] {
        assert!(error["code"].is_string(), "code is a string in {error}");
        assert!(error["message"].is_string(), "message is a string in {error}");
        assert_eq!(error.as_object().expect("error object").len(), 2);
    }
}

#[test]
fn execute_always_answers_valid_json() {
    let raw = execute("this is not json at all");
    let response: Value = serde_json::from_str(&raw).expect("valid JSON even for garbage input");
    assert_eq!(response["ok"], false);
    assert_eq!(response["error"]["code"], "kernel/invalid-request");
}
