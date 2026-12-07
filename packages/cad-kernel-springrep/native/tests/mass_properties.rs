//! End-to-end tests for `measure.massProperties` — SpringRep's exact
//! Green's-theorem moments at unit density, the inertia tensor carried
//! about the CENTRE as `∭ (|r|²·I − r rᵀ) dV` (row-major nested arrays).
//! The expectations are the closed-form bodies: a box's
//! `m(b² + c²)/12`-style diagonal, a sphere's `2/5·m·r²·I`, and the
//! rigid-translation invariance that pins the about-the-centre convention.
//! Each test runs on its own thread, so each owns a fresh thread-local
//! arena (ids start at 1).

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

/// Reads a solid's mass properties through the protocol as
/// `(volume, centre, inertia)` with the tensor as a 3×3 row-major matrix.
fn mass_of(solid: u32) -> (f64, [f64; 3], [[f64; 3]; 3]) {
    let result = run_ok(json!({
        "op": "measure.massProperties",
        "args": { "solid": solid },
    }));
    let volume = result["volume"].as_f64().expect("volume is a number");
    let centre_value = result["centre"].as_array().expect("centre array");
    assert_eq!(centre_value.len(), 3, "the centre is an [x, y, z] triple");
    let mut centre = [0.0; 3];
    for (index, cell) in centre_value.iter().enumerate() {
        centre[index] = cell.as_f64().expect("a centre component");
    }
    let mut inertia = [[0.0; 3]; 3];
    let rows = result["inertia"].as_array().expect("inertia rows");
    assert_eq!(rows.len(), 3, "the tensor is three rows");
    for (row_index, row) in rows.iter().enumerate() {
        let cells = row.as_array().expect("a tensor row");
        assert_eq!(cells.len(), 3, "a tensor row is three cells");
        for (column_index, cell) in cells.iter().enumerate() {
            inertia[row_index][column_index] = cell.as_f64().expect("a tensor cell");
        }
    }
    (volume, centre, inertia)
}

const EPSILON: f64 = 1e-9;

fn assert_close(actual: f64, expected: f64, what: &str) {
    let scale = expected.abs().max(1.0);
    assert!(
        (actual - expected).abs() <= EPSILON * scale,
        "{what}: expected {expected}, got {actual}"
    );
}

/// A 30×20×10 box at unit density: volume 6000, centre at its middle, and
/// the exact diagonal `Ixx = m(20² + 10²)/12 = 250000`,
/// `Iyy = m(30² + 10²)/12 = 500000`, `Izz = m(30² + 20²)/12 = 650000`,
/// with a zero off-diagonal (the integration's residue sits orders below
/// the pin).
#[test]
fn box_mass_properties_are_analytic() {
    let solid = make_box(30.0, 20.0, 10.0);
    let (volume, centre, inertia) = mass_of(solid);
    let mass = 6000.0; // unit density: the volume IS the mass

    assert_close(volume, 6000.0, "box volume");
    assert_close(centre[0], 15.0, "box centre x");
    assert_close(centre[1], 10.0, "box centre y");
    assert_close(centre[2], 5.0, "box centre z");

    assert_close(inertia[0][0], mass * (20.0 * 20.0 + 10.0 * 10.0) / 12.0, "Ixx");
    assert_close(inertia[1][1], mass * (30.0 * 30.0 + 10.0 * 10.0) / 12.0, "Iyy");
    assert_close(inertia[2][2], mass * (30.0 * 30.0 + 20.0 * 20.0) / 12.0, "Izz");
    for row in 0..3 {
        for column in 0..3 {
            if row != column {
                assert!(
                    inertia[row][column].abs() <= EPSILON * inertia[0][0].abs().max(1.0),
                    "the off-diagonal ({row}, {column}) is symmetry-zero, got {}",
                    inertia[row][column]
                );
            }
        }
    }
}

/// A sphere of radius 5 at unit density: volume 4/3·π·r³, centre at the
/// origin, and the isotropic tensor `2/5·m·r²·I`.
#[test]
fn sphere_mass_properties_are_analytic() {
    let result = run_ok(json!({
        "op": "primitive.sphere",
        "args": { "radius": 5 },
    }));
    let solid = result["solid"].as_u64().expect("solid id") as u32;
    let (volume, centre, inertia) = mass_of(solid);

    let expected_volume = 4.0 / 3.0 * std::f64::consts::PI * 125.0;
    assert_close(volume, expected_volume, "sphere volume");
    for (index, axis) in ["x", "y", "z"].iter().enumerate() {
        assert!(
            centre[index].abs() <= EPSILON,
            "the sphere centres at the origin ({axis} residue {})",
            centre[index]
        );
    }
    let expected_moment = 2.0 / 5.0 * expected_volume * 25.0;
    for (index, axis) in ["x", "y", "z"].iter().enumerate() {
        assert_close(inertia[index][index], expected_moment, &format!("sphere I{axis}{axis}"));
    }
    for row in 0..3 {
        for column in 0..3 {
            if row != column {
                assert!(
                    inertia[row][column].abs() <= EPSILON * expected_moment,
                    "the off-diagonal ({row}, {column}) is symmetry-zero, got {}",
                    inertia[row][column]
                );
            }
        }
    }
}

/// Rigid translation pins the about-the-centre convention: the volume and
/// the whole tensor stay put, the centre rides along.
#[test]
fn translation_keeps_mass_and_inertia_and_moves_the_centre() {
    let solid = make_box(30.0, 20.0, 10.0);
    let (volume, _, inertia) = mass_of(solid);

    let moved = run_ok(json!({
        "op": "solid.transform",
        "args": { "solid": solid, "x": 100, "y": 50, "z": 20 },
    }));
    let moved = moved["solid"].as_u64().unwrap() as u32;
    let (moved_volume, moved_centre, moved_inertia) = mass_of(moved);

    assert_close(moved_volume, volume, "translation keeps volume");
    assert_close(moved_centre[0], 115.0, "moved centre x");
    assert_close(moved_centre[1], 60.0, "moved centre y");
    assert_close(moved_centre[2], 25.0, "moved centre z");
    for row in 0..3 {
        for column in 0..3 {
            assert_close(
                moved_inertia[row][column],
                inertia[row][column],
                &format!("the centre-referred tensor is translation-invariant at ({row}, {column})"),
            );
        }
    }
}

/// The empty solid answers honest zeros: volume 0, centre at the origin, a
/// zero tensor — a real result, not a refusal.
#[test]
fn the_empty_solid_answers_honest_zeros() {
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
    let (volume, centre, inertia) = mass_of(empty);
    assert_eq!(volume, 0.0);
    assert_eq!(centre, [0.0, 0.0, 0.0]);
    assert_eq!(inertia, [[0.0; 3]; 3]);
}

/// The structured input battery: an unknown solid refuses
/// `kernel/invalid-input`; a malformed argument shape is the caller's
/// `kernel/invalid-request`.
#[test]
fn the_input_battery_refuses_structured() {
    let error = run_err(json!({
        "op": "measure.massProperties",
        "args": { "solid": 424242 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");

    let error = run_err(json!({
        "op": "measure.massProperties",
        "args": { "solid": "heavy" },
    }));
    assert_eq!(error["code"], "kernel/invalid-request");
}
