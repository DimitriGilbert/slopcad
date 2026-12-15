//! End-to-end tests for the Phase 1c command family — blend/edit/sheet/
//! section/topology — over the JSON protocol, porting the contract suite's
//! own analytic fixtures as gates (the volumes are exact to 1e-9 relative).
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

/// Creates the contract's canonical cylinder on the +z axis.
fn make_cylinder(radius: f64, height: f64) -> u32 {
    let result = run_ok(json!({
        "op": "primitive.cylinder",
        "args": { "radius": radius, "height": height },
    }));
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

/// Reads the topology snapshot of a solid.
fn topology_of(solid: u32) -> Value {
    run_ok(json!({ "op": "solid.topology", "args": { "solid": solid } }))
}

/// The face whose snapshot names carry `name` (a `feature.face` string).
fn face_with_name(topology: &Value, name: &str) -> usize {
    topology["faces"]
        .as_array()
        .expect("faces array")
        .iter()
        .find(|f| {
            f["names"]
                .as_array()
                .expect("names")
                .iter()
                .any(|n| n.as_str() == Some(name))
        })
        .unwrap_or_else(|| panic!("no face named {name} in {}", topology["faces"]))
        ["ordinal"]
        .as_u64()
        .expect("ordinal") as usize
}

/// The edge between exactly two faces, both named from `avoid` absent —
/// the box's vertical edges (neither cap is a side face).
fn vertical_edge(topology: &Value) -> usize {
    topology["edges"]
        .as_array()
        .expect("edges array")
        .iter()
        .find(|e| {
            let users = e["faces"].as_array().expect("edge faces");
            users.len() == 2
                && users.iter().all(|f| {
                    let face = &topology["faces"][f.as_u64().expect("face ordinal") as usize];
                    face["names"]
                        .as_array()
                        .expect("names")
                        .iter()
                        .all(|n| n.as_str() != Some("box.start") && n.as_str() != Some("box.end"))
                })
        })
        .unwrap_or_else(|| panic!("no vertical edge in {}", topology["edges"]))
        ["ordinal"]
        .as_u64()
        .expect("ordinal") as usize
}

/// A second vertical edge (length = the height) sharing NO face with the
/// first — the opposite corner's edge, for the exact-sum fixture. Adjacent
/// corners' rounds add their rolling-ball corner piece, so the exact
/// two-prism sum needs genuinely disjoint edges.
fn vertical_edge_disjoint_from(topology: &Value, first: usize) -> usize {
    let first_users = topology["edges"][first]["faces"].as_array().expect("edge faces");
    topology["edges"]
        .as_array()
        .expect("edges array")
        .iter()
        .find(|e| {
            let ordinal = e["ordinal"].as_u64().expect("ordinal") as usize;
            let users = e["faces"].as_array().expect("edge faces");
            ordinal != first
                && users.len() == 2
                && (e["length"].as_f64().expect("length") - 10.0).abs() <= 1e-9
                && users.iter().all(|f| !first_users.contains(f))
        })
        .unwrap_or_else(|| panic!("no disjoint vertical edge"))
        ["ordinal"]
        .as_u64()
        .expect("ordinal") as usize
}

// ---------------------------------------------------------------------------
// solid.topology — the snapshot walk
// ---------------------------------------------------------------------------

#[test]
fn box_topology_counts_and_places_every_entity() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let faces = topology["faces"].as_array().expect("faces");
    let edges = topology["edges"].as_array().expect("edges");
    let vertices = topology["vertices"].as_array().expect("vertices");
    assert_eq!(faces.len(), 6, "a box's snapshot carries six faces");
    assert_eq!(edges.len(), 12, "a box's snapshot carries twelve edges");
    assert_eq!(vertices.len(), 8, "a box's snapshot carries eight vertices");

    // Ordinals are the per-kind walk order, numbered from 0.
    for (kind, list) in [("face", faces), ("edge", edges), ("vertex", vertices)] {
        for (i, entry) in list.iter().enumerate() {
            assert_eq!(entry["ordinal"], i, "{kind} ordinals number in walk order");
        }
    }

    // The caps are named `box.start` (z = 0) and `box.end` (z = height);
    // their centroids sit at the caps' centres; their areas are W·D.
    let start = face_with_name(&topology, "box.start");
    let end = face_with_name(&topology, "box.end");
    for (ordinal, z) in [(start, 0.0), (end, 10.0)] {
        let face = &faces[ordinal];
        assert_close(face["area"].as_f64().expect("area"), 600.0, "cap area");
        let centroid: Vec<f64> = face["centroid"]
            .as_array()
            .expect("centroid")
            .iter()
            .map(|c| c.as_f64().expect("coordinate"))
            .collect();
        assert_close(centroid[0], 15.0, "cap centroid x");
        assert_close(centroid[1], 10.0, "cap centroid y");
        assert_close(centroid[2], z, "cap centroid z");
    }

    // Every edge carries exactly its two faces (a solid's ordinary edges),
    // the four verticals measure the height, and the rest measure W or D.
    let mut verticals = 0;
    for edge in edges {
        let users = edge["faces"].as_array().expect("edge faces");
        assert_eq!(users.len(), 2, "each edge of a box lies on two faces");
        for f in users {
            assert!(
                (f.as_u64().expect("face ordinal") as usize) < faces.len(),
                "edge adjacency names a real face ordinal"
            );
        }
        let length = edge["length"].as_f64().expect("length");
        if (length - 10.0).abs() <= 1e-9 {
            verticals += 1;
        } else {
            assert!(
                (length - 30.0).abs() <= 1e-9 || (length - 20.0).abs() <= 1e-9,
                "a box edge measures 10, 20 or 30, got {length}"
            );
        }
    }
    assert_eq!(verticals, 4, "a box has four vertical edges");

    // The vertices are the eight corners of [0,30]×[0,20]×[0,10], each
    // exactly once (occurrence-collapsed).
    let mut corners: Vec<[f64; 3]> = Vec::new();
    for vertex in vertices {
        let position: [f64; 3] = vertex["position"]
            .as_array()
            .expect("position")
            .iter()
            .map(|c| c.as_f64().expect("coordinate"))
            .collect::<Vec<f64>>()
            .try_into()
            .expect("a position is a triple");
        assert!(
            [0.0, 30.0].contains(&position[0])
                && [0.0, 20.0].contains(&position[1])
                && [0.0, 10.0].contains(&position[2]),
            "a box vertex sits at a corner, got {position:?}"
        );
        assert!(
            !corners.contains(&position),
            "each vertex is listed once, {position:?} repeated"
        );
        corners.push(position);
    }
    assert_eq!(corners.len(), 8, "the eight corners are distinct");
}

#[test]
fn cylinder_topology_carries_start_end_side() {
    let solid = make_cylinder(5.0, 12.0);
    let topology = topology_of(solid);
    let faces = topology["faces"].as_array().expect("faces");
    assert_eq!(faces.len(), 3, "a cylinder has start, end and side");
    let names: Vec<&str> = faces
        .iter()
        .flat_map(|f| f["names"].as_array().expect("names").iter())
        .map(|n| n.as_str().expect("name string"))
        .collect();
    assert!(names.contains(&"cylinder.start"), "{names:?}");
    assert!(names.contains(&"cylinder.end"), "{names:?}");
    assert!(names.contains(&"cylinder.side"), "{names:?}");

    // The rims are two whole circles (2πr each); the seam is the straight
    // stitched edge measuring the height.
    let edges = topology["edges"].as_array().expect("edges");
    let mut rim_lengths: Vec<f64> = Vec::new();
    let mut seam = 0.0;
    for edge in edges {
        let length = edge["length"].as_f64().expect("length");
        if (length - 12.0).abs() <= 1e-9 {
            seam = length;
        } else {
            rim_lengths.push(length);
        }
    }
    assert_close(seam, 12.0, "the cylinder seam measures the height");
    assert_eq!(rim_lengths.len(), 2, "two rim circles");
    for length in rim_lengths {
        assert_close(length, 10.0 * std::f64::consts::PI, "a rim circle's length");
    }
}

#[test]
fn topology_is_deterministic_across_calls() {
    let solid = make_box(30.0, 20.0, 10.0);
    let request = json!({ "op": "solid.topology", "args": { "solid": solid } });
    let first = execute(&request.to_string());
    let second = execute(&request.to_string());
    assert_eq!(first, second, "two snapshot reads are byte-identical");
}

#[test]
fn topology_of_the_empty_solid_is_empty() {
    let a = make_box(4.0, 4.0, 4.0);
    let b = make_box(4.0, 4.0, 4.0);
    let result = run_ok(json!({
        "op": "solid.transform",
        "args": { "solid": b, "x": 100.0, "y": 0.0, "z": 0.0 },
    }));
    let moved = result["solid"].as_u64().expect("solid") as u32;
    let result = run_ok(json!({
        "op": "boolean.intersection",
        "args": { "operands": [a, moved] },
    }));
    let empty = result["solid"].as_u64().expect("solid") as u32;
    let topology = topology_of(empty);
    assert_eq!(
        topology["faces"].as_array().expect("faces").len(),
        0,
        "the empty solid has no faces"
    );
    assert_eq!(
        topology["edges"].as_array().expect("edges").len(),
        0,
        "the empty solid has no edges"
    );
    assert_eq!(
        topology["vertices"].as_array().expect("vertices").len(),
        0,
        "the empty solid has no vertices"
    );
}

// ---------------------------------------------------------------------------
// blend.fillet — the contract's corner fixtures
// ---------------------------------------------------------------------------

#[test]
fn fillet_one_corner_is_the_exact_prism_quadrant_removal() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let edge = vertical_edge(&topology);
    let result = run_ok(json!({
        "op": "blend.fillet",
        "args": { "solid": solid, "edges": [edge], "radius": 3.0 },
    }));
    assert_eq!(result["solid"], 2, "the blend is a new solid");
    // V = W·D·H − r²(1 − π/4)·L at 0 relative error.
    let expected = 6000.0 - 9.0 * (1.0 - std::f64::consts::FRAC_PI_4) * 10.0;
    assert_close(volume_of(2), expected, "single corner fillet volume");

    // The round face carries the default feature name `fillet.round_<i>`;
    // every untouched face keeps its names.
    let topology = topology_of(2);
    let names: Vec<&str> = topology["faces"]
        .as_array()
        .expect("faces")
        .iter()
        .flat_map(|f| f["names"].as_array().expect("names").iter())
        .map(|n| n.as_str().expect("name"))
        .collect();
    assert!(
        names.iter().any(|n| n.starts_with("fillet.round_")),
        "the blend face carries the default feature name: {names:?}"
    );
    assert!(names.contains(&"box.start"), "untouched faces keep their names");
}

#[test]
fn fillet_custom_feature_id_names_the_round() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let edge = vertical_edge(&topology);
    run_ok(json!({
        "op": "blend.fillet",
        "args": { "solid": solid, "edges": [edge], "radius": 2.0, "featureId": "rim" },
    }));
    let topology = topology_of(2);
    let names: Vec<&str> = topology["faces"]
        .as_array()
        .expect("faces")
        .iter()
        .flat_map(|f| f["names"].as_array().expect("names").iter())
        .map(|n| n.as_str().expect("name"))
        .collect();
    assert!(
        names.iter().any(|n| n.starts_with("rim.round_")),
        "the featureId names the blend faces: {names:?}"
    );
    assert!(
        !names.iter().any(|n| n.starts_with("fillet.")),
        "the default name is gone: {names:?}"
    );
}

#[test]
fn fillet_opposite_pair_sums_exactly() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let first = vertical_edge(&topology);
    let second = vertical_edge_disjoint_from(&topology, first);
    run_ok(json!({
        "op": "blend.fillet",
        "args": { "solid": solid, "edges": [first, second], "radius": 2.0 },
    }));
    // Two disjoint removed prism-quadrants sum exactly.
    let one = 4.0 * (1.0 - std::f64::consts::FRAC_PI_4) * 10.0;
    assert_close(volume_of(2), 6000.0 - 2.0 * one, "opposite-pair fillet volume");
}

#[test]
fn fillet_rejects_bad_radii_and_unknown_ordinals() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let edge = vertical_edge(&topology);

    for radius in [0.0, -1.0] {
        let error = run_err(json!({
            "op": "blend.fillet",
            "args": { "solid": solid, "edges": [edge], "radius": radius },
        }));
        assert_eq!(error["code"], "kernel/invalid-input", "radius {radius}");
    }

    let error = run_err(json!({
        "op": "blend.fillet",
        "args": { "solid": solid, "edges": [999], "radius": 3.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
    let message = error["message"].as_str().expect("message");
    assert!(message.contains("999"), "the message names the ordinal: {message}");

    let error = run_err(json!({
        "op": "blend.fillet",
        "args": { "solid": solid, "edges": [], "radius": 3.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "an empty edge list");

    let error = run_err(json!({
        "op": "blend.fillet",
        "args": { "solid": solid, "edges": [edge, edge], "radius": 3.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "duplicate ordinals");

    let error = run_err(json!({
        "op": "blend.fillet",
        "args": { "solid": 4242, "edges": [edge], "radius": 3.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "unknown solid id");
}

#[test]
fn ordinals_at_or_beyond_the_wasm32_usize_width_fail_structurally() {
    // 2^32 truncates to 0 when cast to a 32-bit usize (the wasm32 target):
    // the magnitude check runs BEFORE the cast, so the ordinal fails with
    // the stale-reference signature on every target instead of resolving
    // whichever entity lands at index 0 on wasm32.
    let solid = make_box(30.0, 20.0, 10.0);

    let error = run_err(json!({
        "op": "blend.fillet",
        "args": { "solid": solid, "edges": [4_294_967_296i64], "radius": 3.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "{error}");
    let message = error["message"].as_str().expect("message");
    assert!(
        message.contains("4294967296") && message.contains("names nothing"),
        "the message names the ordinal with the stale-reference signature: {message}"
    );

    let error = run_err(json!({
        "op": "sheet.fromFaces",
        "args": { "solid": solid, "faces": [4_294_967_296i64] },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "{error}");
    assert!(
        error["message"].as_str().expect("message").contains("4294967296"),
        "the face arm of the same guard: {error}"
    );

    // Ordinal 0 (the first face of the walk) resolves as ever.
    let result = run_ok(json!({
        "op": "sheet.fromFaces",
        "args": { "solid": solid, "faces": [0] },
    }));
    assert_eq!(result["faces"], 1, "face ordinal 0 resolves to its one face");
}

#[test]
fn fillet_oversized_radius_fails_structured() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let edge = vertical_edge(&topology);
    // SpringRep's rolling blends BUILD ON past a radius that still fits
    // both adjacent faces (r = 16 rolls onto the neighbouring walls — a
    // valid solid, the kernel's own exactness); the structured failure
    // comes where the ball takes a WHOLE face: r = 21 outruns the 20-deep
    // adjacent wall, and the blend refuses rather than consume it.
    let error = run_err(json!({
        "op": "blend.fillet",
        "args": { "solid": solid, "edges": [edge], "radius": 21.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "{error}");
    assert!(
        error["message"]
            .as_str()
            .expect("message")
            .contains("a blend that takes a whole face"),
        "SpringRep's own refusal surfaces verbatim: {error}"
    );
}

// ---------------------------------------------------------------------------
// blend.chamfer — the symmetric prism fixture
// ---------------------------------------------------------------------------

#[test]
fn chamfer_one_corner_is_the_exact_prism_removal() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let edge = vertical_edge(&topology);
    run_ok(json!({
        "op": "blend.chamfer",
        "args": { "solid": solid, "edges": [edge], "distance": 1.0 },
    }));
    // V = W·D·H − d²/2·L at 0 relative error.
    assert_close(volume_of(2), 6000.0 - 0.5 * 1.0 * 10.0, "single chamfer volume");

    let topology = topology_of(2);
    let names: Vec<&str> = topology["faces"]
        .as_array()
        .expect("faces")
        .iter()
        .flat_map(|f| f["names"].as_array().expect("names").iter())
        .map(|n| n.as_str().expect("name"))
        .collect();
    assert!(
        names.iter().any(|n| n.starts_with("chamfer.bevel_")),
        "the bevel face carries the default feature name: {names:?}"
    );
}

#[test]
fn chamfer_rejects_bad_distances_and_unknown_ordinals() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let edge = vertical_edge(&topology);

    let error = run_err(json!({
        "op": "blend.chamfer",
        "args": { "solid": solid, "edges": [edge], "distance": 0.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");

    let error = run_err(json!({
        "op": "blend.chamfer",
        "args": { "solid": solid, "edges": [999], "distance": 1.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
    assert!(
        error["message"].as_str().expect("message").contains("999"),
        "the message names the ordinal"
    );

    // Past the edge's own length stays legal and exact (the corner prism
    // lives in the cross plane), but past the ADJACENT FACES' reach (20 is
    // the shallower wall) the bevel would take a whole face — the
    // structured failure, the contract's `chamfer-failed` discipline.
    let error = run_err(json!({
        "op": "blend.chamfer",
        "args": { "solid": solid, "edges": [edge], "distance": 25.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "{error}");
}

// ---------------------------------------------------------------------------
// edit.shell — the open hollow fixtures
// ---------------------------------------------------------------------------

#[test]
fn shell_open_top_is_the_exact_cavity_removal() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");
    let result = run_ok(json!({
        "op": "edit.shell",
        "args": { "solid": solid, "faces": [top], "thickness": 2.0 },
    }));
    assert_eq!(result["solid"], 2);
    // V = W·D·H − (W−2t)(D−2t)(H−t), the contract's one-face anchor.
    assert_close(volume_of(2), 6000.0 - 26.0 * 16.0 * 8.0, "open-top shell volume");
    // Full topology survives for chained features (the OCCT probe's
    // discipline): the shelled solid carries faces, edges and vertices.
    let topology = topology_of(2);
    assert!(
        topology["faces"].as_array().expect("faces").len() >= 10,
        "the shelled solid reports full topology"
    );
    // The cavity's faces carry the shell feature's `inner` name.
    let names: Vec<&str> = topology["faces"]
        .as_array()
        .expect("faces")
        .iter()
        .flat_map(|f| f["names"].as_array().expect("names").iter())
        .map(|n| n.as_str().expect("name"))
        .collect();
    assert!(names.contains(&"shell.inner"), "the cavity is named: {names:?}");
}

#[test]
fn shell_two_openings_remove_the_analogous_exact_cavity() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");
    let side = face_with_name(&topology, "box.u_max");
    run_ok(json!({
        "op": "edit.shell",
        "args": { "solid": solid, "faces": [top, side], "thickness": 2.0 },
    }));
    // The opening pair keeps the u_max wall in place: the cavity spans
    // x ∈ [0, 28] and the closed walls' (W−2t)(D−2t)(H−t) shrinks by W−t.
    assert_close(volume_of(2), 6000.0 - 28.0 * 16.0 * 8.0, "two-opening shell volume");
}

#[test]
fn shell_three_millimetre_walls_are_exact_too() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");
    run_ok(json!({
        "op": "edit.shell",
        "args": { "solid": solid, "faces": [top], "thickness": 3.0 },
    }));
    assert_close(volume_of(2), 6000.0 - 24.0 * 14.0 * 7.0, "t=3 shell volume");
}

#[test]
fn shell_rejects_bad_face_lists_and_unknown_ordinals() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");

    let error = run_err(json!({
        "op": "edit.shell",
        "args": { "solid": solid, "faces": [], "thickness": 2.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "the empty list");

    let error = run_err(json!({
        "op": "edit.shell",
        "args": { "solid": solid, "faces": [top, top], "thickness": 2.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "duplicates");

    let error = run_err(json!({
        "op": "edit.shell",
        "args": { "solid": solid, "faces": [999], "thickness": 2.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
    assert!(
        error["message"].as_str().expect("message").contains("999"),
        "the message names the ordinal"
    );

    let error = run_err(json!({
        "op": "edit.shell",
        "args": { "solid": solid, "faces": [top], "thickness": 0.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "non-positive thickness");
}

#[test]
fn shell_walls_meeting_fails_structured() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");
    // t = 10.5 crosses the 20-deep walls.
    let error = run_err(json!({
        "op": "edit.shell",
        "args": { "solid": solid, "faces": [top], "thickness": 10.5 },
    }));
    assert_ne!(error["code"], "kernel/invalid-request", "structured failure: {error}");
    // t = 12 swallows the whole 10-tall body: the suite's own walls-meet
    // case, pinned to the actual structured failure — SpringRep's
    // walls-crossed refusal mapped verbatim, the code and its message, not
    // just any failure.
    let error = run_err(json!({
        "op": "edit.shell",
        "args": { "solid": solid, "faces": [top], "thickness": 12.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "{error}");
    assert!(
        error["message"]
            .as_str()
            .expect("message")
            .contains("faces moved through each other"),
        "SpringRep's walls-crossed refusal surfaces verbatim: {error}"
    );
}

// ---------------------------------------------------------------------------
// solid.thicken — the contract's CLOSED hollow
// ---------------------------------------------------------------------------

#[test]
fn thicken_closed_hollow_is_the_exact_inset_removal() {
    let solid = make_box(30.0, 20.0, 10.0);
    let result = run_ok(json!({
        "op": "solid.thicken",
        "args": { "solid": solid, "thickness": 2.0 },
    }));
    assert_eq!(result["solid"], 2);
    // V = W·D·H − (W−2t)(D−2t)(H−2t), the contract's closed-hollow anchor.
    assert_close(volume_of(2), 6000.0 - 26.0 * 16.0 * 6.0, "closed hollow volume");
    // The hollow's bounds are the target's own (the outside stays put).
    let (min, max) = bounds_of(2);
    assert_eq!(min, [0.0, 0.0, 0.0]);
    assert_eq!(max, [30.0, 20.0, 10.0]);
}

#[test]
fn thicken_too_thick_fails_structured() {
    let solid = make_box(30.0, 20.0, 10.0);
    // t = 5 is half the smallest extent: the walls meet. The route is
    // `edit::shell` with an empty open list, so the documented legal
    // outcomes are SpringRep's own walls-through-each-other refusal
    // (`kernel/invalid-input`) or the wrapper's degenerate-result post
    // condition (`kernel/invalid-result`) — pinned to the actual failure,
    // not just any error code.
    let error = run_err(json!({
        "op": "solid.thicken",
        "args": { "solid": solid, "thickness": 5.0 },
    }));
    let code = error["code"].as_str().expect("code");
    assert!(
        code == "kernel/invalid-input" || code == "kernel/invalid-result",
        "the walls-meeting degeneracy fails with a documented code: {error}"
    );
    if code == "kernel/invalid-input" {
        let message = error["message"].as_str().expect("message");
        assert!(
            message.contains("faces moved through each other"),
            "SpringRep's own refusal surfaces verbatim: {message}"
        );
    }
}

#[test]
fn thicken_rejects_non_positive_thickness() {
    let solid = make_box(30.0, 20.0, 10.0);
    for thickness in [0.0, -1.0] {
        let error = run_err(json!({
            "op": "solid.thicken",
            "args": { "solid": solid, "thickness": thickness },
        }));
        assert_eq!(error["code"], "kernel/invalid-input", "thickness {thickness}");
    }
}

// ---------------------------------------------------------------------------
// edit.moveFace — the swept-prism fixtures
// ---------------------------------------------------------------------------

#[test]
fn move_face_up_and_down_are_the_exact_prism_volumes() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");

    run_ok(json!({
        "op": "edit.moveFace",
        "args": { "solid": solid, "face": top, "direction": [0.0, 0.0, 1.0], "distance": 2.0 },
    }));
    assert_close(volume_of(2), 7200.0, "top face moved +2");
    let (_, max) = bounds_of(2);
    assert_close(max[0], 30.0, "grown max x");
    assert_close(max[1], 20.0, "grown max y");
    assert_close(max[2], 12.0, "the grown solid reaches z = 12");

    run_ok(json!({
        "op": "edit.moveFace",
        "args": { "solid": solid, "face": top, "direction": [0.0, 0.0, -1.0], "distance": 2.0 },
    }));
    assert_close(volume_of(3), 4800.0, "top face moved −2");
    let (_, max) = bounds_of(3);
    assert_close(max[2], 8.0, "the cut solid's top stands at z = 8");
}

#[test]
fn move_face_refuses_no_ops_structured() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");

    // Zero distance: the identity move refuses.
    let error = run_err(json!({
        "op": "edit.moveFace",
        "args": { "solid": solid, "face": top, "direction": [0.0, 0.0, 1.0], "distance": 0.0 },
    }));
    assert_eq!(error["code"], "kernel/faceop-failed");

    // Perpendicular displacement: it sweeps no prism.
    let error = run_err(json!({
        "op": "edit.moveFace",
        "args": { "solid": solid, "face": top, "direction": [1.0, 0.0, 0.0], "distance": 2.0 },
    }));
    assert_eq!(error["code"], "kernel/faceop-failed");

    // Unknown face ordinal: the stale-reference signature names it.
    let error = run_err(json!({
        "op": "edit.moveFace",
        "args": { "solid": solid, "face": 999, "direction": [0.0, 0.0, 1.0], "distance": 2.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
    assert!(
        error["message"].as_str().expect("message").contains("999"),
        "the message names the ordinal"
    );

    // A zero direction is the axis discipline's refusal.
    let error = run_err(json!({
        "op": "edit.moveFace",
        "args": { "solid": solid, "face": top, "direction": [0.0, 0.0, 0.0], "distance": 2.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
}

#[test]
fn move_face_oblique_declines_instead_of_approximating() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");
    // A displacement with an in-plane component shears the prism; the
    // springrep facade has no exact sheared face-sweep, so it declines.
    let error = run_err(json!({
        "op": "edit.moveFace",
        "args": { "solid": solid, "face": top, "direction": [1.2, 0.0, 1.6], "distance": 2.0 },
    }));
    assert_eq!(error["code"], "kernel/unsupported", "{error}");
}

#[test]
fn move_face_on_a_curved_face_declines_as_an_approximation() {
    let solid = make_cylinder(5.0, 12.0);
    let topology = topology_of(solid);
    let side = face_with_name(&topology, "cylinder.side");

    // The contract's moveFace translates the face rigidly; the swept-prism
    // route offsets the face's points along their own surface normals —
    // equal to the translation only for a plane. A radial move of the
    // cylinder's curved side therefore never runs: the wire-level call
    // answers `kernel/unsupported` (the sampled side face's centroid sits
    // a hair off the axis, so its projected normal is not exactly +x and
    // the exact oblique boundary declines first; the planarity gate beneath
    // it — which declines exactly-axial displacements on any curved face —
    // is pinned at the unit level in `src/commands/edits.rs`).
    let error = run_err(json!({
        "op": "edit.moveFace",
        "args": { "solid": solid, "face": side, "direction": [1.0, 0.0, 0.0], "distance": 2.0 },
    }));
    assert_eq!(error["code"], "kernel/unsupported", "{error}");
}

// ---------------------------------------------------------------------------
// edit.replaceFace — the station move and the shrink-only cut
// ---------------------------------------------------------------------------

#[test]
fn replace_face_parallel_plane_moves_the_station() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");

    // z = 8 (inside the material): the shrink, 4800 exact.
    run_ok(json!({
        "op": "edit.replaceFace",
        "args": {
            "solid": solid,
            "face": top,
            "plane": { "origin": [0.0, 0.0, 8.0], "normal": [0.0, 0.0, 1.0] },
        },
    }));
    assert_close(volume_of(2), 4800.0, "parallel plane at z = 8");
    let (_, max) = bounds_of(2);
    assert_close(max[2], 8.0, "the shrunk solid's top stands at z = 8");

    // z = 12 (beyond the face): the grow, 7200 exact.
    run_ok(json!({
        "op": "edit.replaceFace",
        "args": {
            "solid": solid,
            "face": top,
            "plane": { "origin": [0.0, 0.0, 12.0], "normal": [0.0, 0.0, 1.0] },
        },
    }));
    assert_close(volume_of(3), 7200.0, "parallel plane at z = 12");

    // Anti-parallel plane normal: the plane is geometric, the station moves.
    run_ok(json!({
        "op": "edit.replaceFace",
        "args": {
            "solid": solid,
            "face": top,
            "plane": { "origin": [0.0, 0.0, 9.0], "normal": [0.0, 0.0, -1.0] },
        },
    }));
    assert_close(volume_of(4), 5400.0, "anti-parallel normal moves the station");

    // At the face's own station: the no-op refusal.
    let error = run_err(json!({
        "op": "edit.replaceFace",
        "args": {
            "solid": solid,
            "face": top,
            "plane": { "origin": [5.0, 5.0, 10.0], "normal": [0.0, 0.0, 1.0] },
        },
    }));
    assert_eq!(error["code"], "kernel/faceop-failed");

    // Unknown face ordinal.
    let error = run_err(json!({
        "op": "edit.replaceFace",
        "args": {
            "solid": solid,
            "face": 999,
            "plane": { "origin": [0.0, 0.0, 8.0], "normal": [0.0, 0.0, 1.0] },
        },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
    assert!(
        error["message"].as_str().expect("message").contains("999"),
        "the message names the ordinal"
    );
}

#[test]
fn replace_face_oblique_plane_shrinks_by_the_covering_box_cut() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");

    // The oblique plane x + z = 5 through (0, 0, 5) does NOT bound the top
    // face: the face's area centroid (15, 10, 10) and the solid's volume
    // centroid (15, 10, 5) lean to the SAME side of the plane, so the
    // removed half-space would take material the face does not bound —
    // the face-centre guard refuses instead (the contract's honest refusal,
    // never a reinterpreted cut).
    let error = run_err(json!({
        "op": "edit.replaceFace",
        "args": {
            "solid": solid,
            "face": top,
            "plane": { "origin": [0.0, 0.0, 5.0], "normal": [1.0, 0.0, 1.0] },
        },
    }));
    assert_eq!(error["code"], "kernel/faceop-failed", "{error}");
    assert!(
        error["message"]
            .as_str()
            .expect("message")
            .contains("does not bound the replaced face"),
        "the refusal names the guard: {error}"
    );

    // The OCCT probe's 45° fixture, exact here too: the plane through
    // (15, 10, 7) with normal (0, −√2/2, +√2/2) keeps the volume
    // centroid's side (y − 10 ≥ z − 7); the removed wedge above it
    // measures 30 · ∫₀¹⁰ (z + 3) dz = 2 400 of the 6 000 box, and the top
    // face's area centroid (15, 10, 10) lies strictly on the removed side
    // (its lean is −3/√2 beyond the linear tolerance) — the re-closed
    // solid is exactly 3 600.
    let s2 = std::f64::consts::FRAC_1_SQRT_2;
    run_ok(json!({
        "op": "edit.replaceFace",
        "args": {
            "solid": solid,
            "face": top,
            "plane": { "origin": [15.0, 10.0, 7.0], "normal": [0.0, -s2, s2] },
        },
    }));
    assert_close(volume_of(2), 3600.0, "the 45° oblique shrink keeps 3600");

    // An oblique plane through the face's own area centroid: the
    // exact-zero lean is no silent either-way — the same guard refusal.
    let error = run_err(json!({
        "op": "edit.replaceFace",
        "args": {
            "solid": solid,
            "face": top,
            "plane": { "origin": [15.0, 10.0, 10.0], "normal": [1.0, 0.0, 1.0] },
        },
    }));
    assert_eq!(error["code"], "kernel/faceop-failed", "{error}");

    // An oblique plane whose removed side misses the box entirely (the
    // face's centroid sits on the kept side): the same guard refusal.
    let error = run_err(json!({
        "op": "edit.replaceFace",
        "args": {
            "solid": solid,
            "face": top,
            "plane": { "origin": [-5.0, 0.0, -1.0], "normal": [0.6, 0.0, 0.8] },
        },
    }));
    assert_eq!(error["code"], "kernel/faceop-failed", "{error}");
}

// ---------------------------------------------------------------------------
// edit.deleteFace — the universal decline
// ---------------------------------------------------------------------------

#[test]
fn delete_face_declines_universally() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");

    // Both heal modes decline, with the contract's honest reasoning.
    for heal in [true, false] {
        let error = run_err(json!({
            "op": "edit.deleteFace",
            "args": { "solid": solid, "face": top, "heal": heal },
        }));
        assert_eq!(error["code"], "kernel/unsupported");
        assert_eq!(
            error["message"],
            "deleteFace is universally declined by the kernel contract (heal and raw modes); springrep's native edit::delete_faces remains unused pending a contract change"
        );
    }

    // The decline precedes argument interpretation entirely: even a
    // malformed body gets the same structured refusal.
    let error = run_err(json!({ "op": "edit.deleteFace", "args": { "nonsense": true } }));
    assert_eq!(error["code"], "kernel/unsupported");
    let error = run_err(json!({ "op": "edit.deleteFace" }));
    assert_eq!(error["code"], "kernel/unsupported");
}

// ---------------------------------------------------------------------------
// section — the cut solid and the cross-section face
// ---------------------------------------------------------------------------

#[test]
fn section_through_the_box_yields_the_cut_solid_and_the_face() {
    let solid = make_box(30.0, 20.0, 10.0);
    let result = run_ok(json!({
        "op": "section",
        "args": {
            "target": solid,
            "origin": [0.0, 0.0, 5.0],
            "normal": [0.0, 0.0, 1.0],
            "keepSide": 1,
        },
    }));
    assert_eq!(result["solid"], 2, "the cut solid is a new handle");
    // The kept half (z ∈ [5, 10]) is exactly half the 6000 mm³ box.
    assert_close(volume_of(2), 3000.0, "the kept half's volume");
    let (min, max) = bounds_of(2);
    assert_close(min[2], 5.0, "the cut solid spans z 5..10");
    assert_close(max[2], 10.0, "the cut solid's top");
    assert_close(result["faces"].as_f64().expect("faces"), 6.0, "the cut solid has its cap");
    assert_close(
        result["section"]["areaMm2"].as_f64().expect("area"),
        600.0,
        "the cross-section area",
    );
    let centroid: Vec<f64> = result["section"]["centroidMm"]
        .as_array()
        .expect("centroid")
        .iter()
        .map(|c| c.as_f64().expect("coordinate"))
        .collect();
    assert_close(centroid[0], 15.0, "section centroid x");
    assert_close(centroid[1], 10.0, "section centroid y");
    assert_close(centroid[2], 5.0, "section centroid z");

    // keepSide −1 keeps the other half, the same section face.
    let result = run_ok(json!({
        "op": "section",
        "args": {
            "target": solid,
            "origin": [0.0, 0.0, 5.0],
            "normal": [0.0, 0.0, 1.0],
            "keepSide": -1,
        },
    }));
    assert_close(volume_of(3), 3000.0, "the other half's volume");
    assert_close(
        result["section"]["areaMm2"].as_f64().expect("area"),
        600.0,
        "the section area is side-independent",
    );
}

#[test]
fn section_misses_refuse_structured() {
    let solid = make_box(30.0, 20.0, 10.0);

    // The kept side holds nothing.
    let error = run_err(json!({
        "op": "section",
        "args": {
            "target": solid,
            "origin": [0.0, 0.0, 15.0],
            "normal": [0.0, 0.0, 1.0],
            "keepSide": 1,
        },
    }));
    assert_eq!(error["code"], "kernel/section-empty");

    // The kept side holds everything: no cut exists.
    let error = run_err(json!({
        "op": "section",
        "args": {
            "target": solid,
            "origin": [0.0, 0.0, -1.0],
            "normal": [0.0, 0.0, 1.0],
            "keepSide": 1,
        },
    }));
    assert_eq!(error["code"], "kernel/section-empty");

    // The tangent plane grazes the boundary: the same verdict.
    let error = run_err(json!({
        "op": "section",
        "args": {
            "target": solid,
            "origin": [0.0, 0.0, 10.0],
            "normal": [0.0, 0.0, 1.0],
            "keepSide": 1,
        },
    }));
    assert_eq!(error["code"], "kernel/section-empty");

    // The battery: a zero normal and a bad keepSide refuse as inputs.
    let error = run_err(json!({
        "op": "section",
        "args": {
            "target": solid,
            "origin": [0.0, 0.0, 5.0],
            "normal": [0.0, 0.0, 0.0],
            "keepSide": 1,
        },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
    let error = run_err(json!({
        "op": "section",
        "args": {
            "target": solid,
            "origin": [0.0, 0.0, 5.0],
            "normal": [0.0, 0.0, 1.0],
            "keepSide": 2,
        },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
    let error = run_err(json!({
        "op": "section",
        "args": {
            "target": 4242,
            "origin": [0.0, 0.0, 5.0],
            "normal": [0.0, 0.0, 1.0],
            "keepSide": 1,
        },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "unknown solid id");
}

// ---------------------------------------------------------------------------
// sheet.fromFaces / sheet.thicken / sheet.flipped
// ---------------------------------------------------------------------------

#[test]
fn featureless_ops_decline_a_provided_feature_id() {
    // sheet.fromFaces, sheet.flipped, edit.moveFace and edit.replaceFace
    // name no feature: a provided featureId declines with the structured
    // `kernel/unsupported` (step.write's discipline — naming nothing is
    // never silently dropped), and the same request without one succeeds.
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");

    let error = run_err(json!({
        "op": "sheet.fromFaces",
        "args": { "solid": solid, "faces": [top], "featureId": "x" },
    }));
    assert_eq!(error["code"], "kernel/unsupported", "{error}");
    assert!(
        error["message"].as_str().expect("message").contains("featureId"),
        "the decline names the field: {error}"
    );
    let sheet = run_ok(json!({
        "op": "sheet.fromFaces",
        "args": { "solid": solid, "faces": [top] },
    }));
    let sheet = sheet["solid"].as_u64().expect("solid") as u32;

    let error = run_err(json!({
        "op": "sheet.flipped",
        "args": { "sheet": sheet, "featureId": "x" },
    }));
    assert_eq!(error["code"], "kernel/unsupported", "{error}");
    assert!(
        error["message"].as_str().expect("message").contains("featureId"),
        "the decline names the field: {error}"
    );
    run_ok(json!({ "op": "sheet.flipped", "args": { "sheet": sheet } }));

    let error = run_err(json!({
        "op": "edit.moveFace",
        "args": { "solid": solid, "face": top, "direction": [0.0, 0.0, 1.0], "distance": 2.0, "featureId": "x" },
    }));
    assert_eq!(error["code"], "kernel/unsupported", "{error}");
    assert!(
        error["message"].as_str().expect("message").contains("featureId"),
        "the decline names the field: {error}"
    );
    run_ok(json!({
        "op": "edit.moveFace",
        "args": { "solid": solid, "face": top, "direction": [0.0, 0.0, 1.0], "distance": 2.0 },
    }));

    let error = run_err(json!({
        "op": "edit.replaceFace",
        "args": { "solid": solid, "face": top, "plane": { "origin": [0.0, 0.0, 12.0], "normal": [0.0, 0.0, 1.0] }, "featureId": "x" },
    }));
    assert_eq!(error["code"], "kernel/unsupported", "{error}");
    assert!(
        error["message"].as_str().expect("message").contains("featureId"),
        "the decline names the field: {error}"
    );
    run_ok(json!({
        "op": "edit.replaceFace",
        "args": { "solid": solid, "face": top, "plane": { "origin": [0.0, 0.0, 12.0], "normal": [0.0, 0.0, 1.0] } },
    }));
}

#[test]
fn a_box_face_becomes_a_sheet_that_thickens_exactly() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");

    // fromFaces keeps the face's names and area.
    let result = run_ok(json!({
        "op": "sheet.fromFaces",
        "args": { "solid": solid, "faces": [top] },
    }));
    assert_eq!(result["solid"], 2, "the sheet takes a handle");
    assert_eq!(result["faces"], 1, "a one-face sheet");
    let sheet = 2;
    let sheet_topology = topology_of(sheet);
    let names: Vec<&str> = sheet_topology["faces"]
        .as_array()
        .expect("faces")
        .iter()
        .flat_map(|f| f["names"].as_array().expect("names").iter())
        .map(|n| n.as_str().expect("name"))
        .collect();
    assert!(names.contains(&"box.end"), "the sheet keeps its face's name: {names:?}");
    let area = run_ok(json!({ "op": "measure.area", "args": { "solid": sheet } }));
    assert_close(area["value"].as_f64().expect("area"), 600.0, "the sheet's area");

    // Thicken front = 2: the exact slab on top of the source face's plane.
    let result = run_ok(json!({
        "op": "sheet.thicken",
        "args": { "sheet": sheet, "front": 2.0, "back": 0.0, "corners": "sharp" },
    }));
    assert_eq!(result["solid"], 3);
    assert_close(volume_of(3), 600.0 * 2.0, "front-thickened volume");
    let (min, max) = bounds_of(3);
    assert_eq!(min, [0.0, 0.0, 10.0], "the slab grows from the sheet's plane");
    assert_eq!(max, [30.0, 20.0, 12.0]);

    // Both sides: front 1 + back 2 is the 3 mm slab.
    run_ok(json!({
        "op": "sheet.thicken",
        "args": { "sheet": sheet, "front": 1.0, "back": 2.0 },
    }));
    assert_close(volume_of(4), 600.0 * 3.0, "two-sided thickened volume");

    // The walls carry the feature's `side` name.
    let topology = topology_of(4);
    let names: Vec<&str> = topology["faces"]
        .as_array()
        .expect("faces")
        .iter()
        .flat_map(|f| f["names"].as_array().expect("names").iter())
        .map(|n| n.as_str().expect("name"))
        .collect();
    assert!(names.contains(&"sheet.thicken.side"), "walls are named: {names:?}");
}

#[test]
fn flipped_preserves_every_measure() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");
    let result = run_ok(json!({
        "op": "sheet.fromFaces",
        "args": { "solid": solid, "faces": [top] },
    }));
    let sheet = result["solid"].as_u64().expect("solid") as u32;

    let result = run_ok(json!({ "op": "sheet.flipped", "args": { "sheet": sheet } }));
    assert_eq!(result["solid"], 3, "the flipped sheet takes a handle");
    assert_eq!(result["faces"], 1, "one face, turned over");
    let area = run_ok(json!({ "op": "measure.area", "args": { "solid": 3 } }));
    assert_close(area["value"].as_f64().expect("area"), 600.0, "flipping preserves area");

    // The turned sheet's normals face DOWN, so its "back" side is the old
    // front side: back = 2 builds the slab ABOVE the sheet's plane.
    run_ok(json!({
        "op": "sheet.thicken",
        "args": { "sheet": 3, "front": 0.0, "back": 2.0 },
    }));
    assert_close(volume_of(4), 600.0 * 2.0, "the flipped sheet's back thickens");
    let (min, max) = bounds_of(4);
    assert_close(min[2], 10.0, "the slab grows from the sheet's plane");
    assert_close(max[2], 12.0, "the slab's top");
}

#[test]
fn sheet_ops_run_the_structured_batteries() {
    let solid = make_box(30.0, 20.0, 10.0);
    let topology = topology_of(solid);
    let top = face_with_name(&topology, "box.end");

    // fromFaces: the empty list, duplicates, and an unknown ordinal.
    let error = run_err(json!({
        "op": "sheet.fromFaces",
        "args": { "solid": solid, "faces": [] },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
    let error = run_err(json!({
        "op": "sheet.fromFaces",
        "args": { "solid": solid, "faces": [top, top] },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
    let error = run_err(json!({
        "op": "sheet.fromFaces",
        "args": { "solid": solid, "faces": [999] },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
    assert!(
        error["message"].as_str().expect("message").contains("999"),
        "the message names the ordinal"
    );

    // sheet.thicken on a SOLID: SpringRep's own refusal, verbatim.
    let error = run_err(json!({
        "op": "sheet.thicken",
        "args": { "sheet": solid, "front": 2.0, "back": 0.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
    let message = error["message"].as_str().expect("message");
    assert!(
        message.contains("only a sheet"),
        "the kernel's own sheet-ness refusal surfaces: {message}"
    );

    // Negative side thickness.
    let result = run_ok(json!({
        "op": "sheet.fromFaces",
        "args": { "solid": solid, "faces": [top] },
    }));
    let sheet = result["solid"].as_u64().expect("solid") as u32;
    let error = run_err(json!({
        "op": "sheet.thicken",
        "args": { "sheet": sheet, "front": -1.0, "back": 0.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");

    // An unknown corner style.
    let error = run_err(json!({
        "op": "sheet.thicken",
        "args": { "sheet": sheet, "front": 1.0, "back": 0.0, "corners": "beveled" },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");

    // A zero total (both sides zero) is SpringRep's structured refusal too.
    let error = run_err(json!({
        "op": "sheet.thicken",
        "args": { "sheet": sheet, "front": 0.0, "back": 0.0 },
    }));
    assert_eq!(error["code"], "kernel/invalid-input");
}
