//! End-to-end tests for the STEP exchange family — `step.write` and
//! `step.read` over the JSON protocol. Each test runs on its own thread, so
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

/// Measures a solid's volume through the protocol.
fn volume_of(solid: u32) -> f64 {
    let result = run_ok(json!({ "op": "measure.volume", "args": { "solid": solid } }));
    result["value"].as_f64().expect("volume is a number")
}

/// Measures a solid's area through the protocol.
fn area_of(solid: u32) -> f64 {
    let result = run_ok(json!({ "op": "measure.area", "args": { "solid": solid } }));
    result["value"].as_f64().expect("area is a number")
}

/// Reads the topology snapshot of a solid.
fn topology_of(solid: u32) -> Value {
    run_ok(json!({ "op": "solid.topology", "args": { "solid": solid } }))
}

/// The sorted set of `feature.face` names a topology snapshot's faces carry.
fn sorted_face_names(topology: &Value) -> Vec<String> {
    let mut names: Vec<String> = topology["faces"]
        .as_array()
        .expect("faces array")
        .iter()
        .flat_map(|f| f["names"].as_array().expect("names").iter())
        .map(|n| n.as_str().expect("name string").to_string())
        .collect();
    names.sort();
    names
}

const RELATIVE_EPSILON: f64 = 1e-9;

fn assert_close(actual: f64, expected: f64, what: &str) {
    let scale = expected.abs().max(1.0);
    assert!(
        (actual - expected).abs() <= RELATIVE_EPSILON * scale,
        "{what}: expected {expected}, got {actual}"
    );
}

/// Extrudes the upstream bracket's plate: the 60×40 rectangle centred on the
/// origin (spans [-30,30] × [-20,20]), 8 high, feature `plate`.
fn make_plate() -> u32 {
    let result = run_ok(json!({
        "op": "sweep.extrude",
        "args": {
            "loop": [
                { "kind": "line", "start": [-30.0, -20.0], "end": [30.0, -20.0] },
                { "kind": "line", "start": [30.0, -20.0], "end": [30.0, 20.0] },
                { "kind": "line", "start": [30.0, 20.0], "end": [-30.0, 20.0] },
                { "kind": "line", "start": [-30.0, 20.0], "end": [-30.0, -20.0] },
            ],
            "height": 8.0,
            "direction": 1,
            "featureId": "plate",
            "placement": {
                "rotation": { "axis": [0.0, 0.0, 1.0], "angle": 0.0 },
                "translation": { "x": 0.0, "y": 0.0, "z": 0.0 },
            },
        },
    }));
    assert_eq!(result["faces"], 6, "the plate has six faces");
    result["solid"].as_u64().expect("solid id") as u32
}

/// The edge whose exactly two faces carry `first` and `second` — the name
/// pair the upstream `blend::fillet` addresses, resolved through the
/// snapshot the wrapper serves.
fn edge_between_names(topology: &Value, first: &str, second: &str) -> usize {
    topology["edges"]
        .as_array()
        .expect("edges array")
        .iter()
        .find(|e| {
            let users = e["faces"].as_array().expect("edge faces");
            users.len() == 2
                && users.iter().any(|f| {
                    topology["faces"][f.as_u64().expect("face ordinal") as usize]["names"]
                        .as_array()
                        .expect("names")
                        .iter()
                        .any(|n| n.as_str() == Some(first))
                })
                && users.iter().any(|f| {
                    topology["faces"][f.as_u64().expect("face ordinal") as usize]["names"]
                        .as_array()
                        .expect("names")
                        .iter()
                        .any(|n| n.as_str() == Some(second))
                })
        })
        .unwrap_or_else(|| panic!("no edge between {first} and {second}"))
        ["ordinal"]
        .as_u64()
        .expect("ordinal") as usize
}

/// Replaces the written file's originating system, making it a FOREIGN file
/// to the reader (the springrep test suite's own idiom).
fn as_foreign(text: &str) -> String {
    assert!(text.contains("'springrep'"), "the writer marks its files");
    text.replace("'springrep'", "'other-cad'")
}

/// Grows every cylindrical surface's radius by `dr` in a written file — the
/// springrep suite's healing fixture: the rounds no longer meet their
/// neighbouring faces within tolerance and healing must move geometry.
fn with_rounds_grown(text: &str, dr: f64) -> String {
    text.lines()
        .map(|line| match line.find("=CYLINDRICAL_SURFACE(") {
            Some(_) => {
                let (head, radius) = line.rsplit_once(',').expect("radius argument");
                let radius: f64 = radius
                    .trim_end_matches(");")
                    .parse()
                    .expect("a parsed radius");
                format!("{head},{:?});", radius + dr)
            }
            None => line.to_string(),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The `#id` of a written file's vertex whose point carries `needle`, as a
/// self-reference mutant — one solid of the file then rejects with a
/// structured reason.
fn self_referencing_vertex(text: &str, needle: &str) -> String {
    let point_line = text
        .lines()
        .find(|l| l.contains("=CARTESIAN_POINT(") && l.contains(needle))
        .unwrap_or_else(|| panic!("no cartesian point at {needle}"))
        .to_string();
    let point_id = point_line.split('=').next().expect("the point's id");
    let vertex_line = text
        .lines()
        .find(|l| l.contains("=VERTEX_POINT(") && l.trim_end().ends_with(&format!("{point_id});")))
        .unwrap_or_else(|| panic!("no vertex at {point_id}"))
        .to_string();
    let vertex_id = vertex_line.split('=').next().expect("the vertex's id");
    let mutant = format!("{vertex_id}=VERTEX_POINT('',{vertex_id});");
    assert!(text.contains(&vertex_line), "the vertex line is in the file");
    text.replace(&vertex_line, &mutant)
}

/// One vertical rim edge of a box — the edge whose exactly two faces are
/// both side faces of `feature` (neither cap is a user).
fn vertical_edge(topology: &Value, feature: &str) -> usize {
    let (start, end) = (format!("{feature}.start"), format!("{feature}.end"));
    topology["edges"]
        .as_array()
        .expect("edges array")
        .iter()
        .find(|e| {
            let users = e["faces"].as_array().expect("edge faces");
            users.len() == 2
                && users.iter().all(|f| {
                    topology["faces"][f.as_u64().expect("face ordinal") as usize]["names"]
                        .as_array()
                        .expect("names")
                        .iter()
                        .all(|n| n.as_str() != Some(start.as_str()) && n.as_str() != Some(end.as_str()))
                })
        })
        .unwrap_or_else(|| panic!("no vertical edge in {}", topology["edges"]))
        ["ordinal"]
        .as_u64()
        .expect("ordinal") as usize
}

// ---------------------------------------------------------------------------
// step.write → step.read — the round trip
// ---------------------------------------------------------------------------

#[test]
fn a_filleted_body_round_trips_exactly_with_names() {
    // The plate with one vertical rim rounded: the upstream bracket's own
    // feature chain (plate extrude, round fillet).
    let plate = make_plate();
    let topology = topology_of(plate);
    let edge = edge_between_names(&topology, "plate.seg1", "plate.seg2");
    let result = run_ok(json!({
        "op": "blend.fillet",
        "args": { "solid": plate, "edges": [edge], "radius": 2.0, "featureId": "round" },
    }));
    let filleted = result["solid"].as_u64().expect("solid id") as u32;
    let volume = volume_of(filleted);
    let area = area_of(filleted);
    let before = sorted_face_names(&topology_of(filleted));
    assert!(
        before.contains(&"plate.end".to_string()) && before.contains(&"round.round_0".to_string()),
        "the fixture carries feature names: {before:?}"
    );

    // Write, then read back: one solid, no rejections, nothing healed.
    let written = run_ok(json!({
        "op": "step.write",
        "args": { "solids": [filleted], "name": "part" },
    }));
    let text = written["text"].as_str().expect("text");
    assert!(text.starts_with("ISO-10303-21;"), "a STEP file");
    assert!(
        text.contains("AUTOMOTIVE_DESIGN"),
        "AP214: {text}"
    );
    assert!(text.contains("plate.end"), "names are on the wire");

    let imported = run_ok(json!({ "op": "step.read", "args": { "text": text } }));
    let solids = imported["solids"].as_array().expect("solids array");
    assert_eq!(solids.len(), 1, "one imported solid");
    assert_eq!(imported["rejected"].as_array().expect("rejected").len(), 0);
    let imported_solid = solids[0]["solid"].as_u64().expect("solid id") as u32;
    assert_eq!(
        imported["unioned"].as_u64().expect("unioned id"),
        imported_solid as u64,
        "the union IS the single piece: no second, identical handle"
    );
    assert_eq!(solids[0]["healed"], false, "our own file needs no healing");
    assert_eq!(solids[0]["faces"].as_u64().expect("faces") as usize, before.len());

    // Volume and area survive to 1e-9 relative.
    assert_close(volume_of(imported_solid), volume, "round-trip volume");
    assert_close(area_of(imported_solid), area, "round-trip area");

    // The face NAMES survive: the same name set as the original.
    let after = sorted_face_names(&topology_of(imported_solid));
    assert_eq!(after, before, "the round-tripped body wears the same names");
}

#[test]
fn a_foreign_file_names_faces_with_the_feature() {
    let plate = make_plate();
    let written = run_ok(json!({
        "op": "step.write",
        "args": { "solids": [plate], "name": "blk" },
    }));
    let text = written["text"].as_str().expect("text");
    let foreign = as_foreign(text);

    // Foreign faces carry `<feature>.face_<i>`, numbered in placement order.
    let imported = run_ok(json!({
        "op": "step.read",
        "args": { "text": foreign, "featureId": "import" },
    }));
    let solids = imported["solids"].as_array().expect("solids array");
    assert_eq!(solids.len(), 1);
    let imported_solid = solids[0]["solid"].as_u64().expect("solid id") as u32;
    let names = sorted_face_names(&topology_of(imported_solid));
    let expected: Vec<String> = (0..6).map(|i| format!("import.face_{i}")).collect();
    assert_eq!(names, expected, "foreign faces are feature-numbered: {names:?}");

    // Absent, the op's own name is the feature.
    let imported = run_ok(json!({ "op": "step.read", "args": { "text": foreign } }));
    let imported_solid =
        imported["solids"][0]["solid"].as_u64().expect("solid id") as u32;
    let names = sorted_face_names(&topology_of(imported_solid));
    assert!(
        names.iter().all(|n| n.starts_with("step.read.face_")),
        "the default feature names the faces: {names:?}"
    );

    // A file this kernel wrote keeps its names whatever the feature says.
    let imported = run_ok(json!({
        "op": "step.read",
        "args": { "text": text, "featureId": "import" },
    }));
    let imported_solid =
        imported["solids"][0]["solid"].as_u64().expect("solid id") as u32;
    let names = sorted_face_names(&topology_of(imported_solid));
    assert!(
        names.contains(&"plate.end".to_string()),
        "own files keep their names: {names:?}"
    );
    assert!(
        !names.iter().any(|n| n.starts_with("import.")),
        "the feature never renames an own file: {names:?}"
    );
}

#[test]
fn healing_surfaces_as_true_when_healing_moved_geometry() {
    // A rounded block written as a FOREIGN file with every cylinder's radius
    // grown 3e-5 mm: the round no longer meets its neighbours within
    // tolerance, and the read heals it (the springrep suite's own fixture).
    let block = run_ok(json!({
        "op": "primitive.box",
        "args": { "width": 10.0, "depth": 6.0, "height": 3.0, "featureId": "rb" },
    }));
    let block = block["solid"].as_u64().expect("solid id") as u32;
    let topology = topology_of(block);
    let edge = vertical_edge(&topology, "rb");
    let result = run_ok(json!({
        "op": "blend.fillet",
        "args": { "solid": block, "edges": [edge], "radius": 1.0 },
    }));
    let rounded = result["solid"].as_u64().expect("solid id") as u32;
    let volume = volume_of(rounded);

    let written = run_ok(json!({
        "op": "step.write",
        "args": { "solids": [rounded], "name": "rb" },
    }));
    let text = written["text"].as_str().expect("text");
    let wounded = with_rounds_grown(&as_foreign(text), 3e-5);

    let imported = run_ok(json!({ "op": "step.read", "args": { "text": wounded } }));
    assert_eq!(
        imported["rejected"].as_array().expect("rejected").len(),
        0,
        "the wounded solid is healed, not rejected: {}",
        imported["rejected"]
    );
    let solids = imported["solids"].as_array().expect("solids array");
    assert_eq!(solids.len(), 1);
    assert_eq!(solids[0]["healed"], true, "healing moved geometry");
    let imported_solid = solids[0]["solid"].as_u64().expect("solid id") as u32;
    // Healing moved at most microns: the volume agrees far inside any
    // modelling tolerance (0.1% relative here).
    let healed_volume = volume_of(imported_solid);
    assert!(
        (healed_volume - volume).abs() <= 1e-3 * volume,
        "healing barely moves the volume: {healed_volume} vs {volume}"
    );

    // The same file read STRICTLY would reject — but the wire read is the
    // default read, so a healed solid is the honest surface.
    assert_eq!(imported["unioned"], solids[0]["solid"], "the union is the piece");
}

#[test]
fn rejections_surface_and_an_all_rejected_read_fails_step_empty() {
    // A file whose one solid carries a self-referencing vertex: read() gives
    // no valid solid and one rejection, and the wrapper's verdict is the
    // structured `kernel/step-empty` with the reason verbatim.
    let plate = make_plate();
    let written = run_ok(json!({
        "op": "step.write",
        "args": { "solids": [plate], "name": "blk" },
    }));
    let text = written["text"].as_str().expect("text");
    let mutant = self_referencing_vertex(text, "-30");
    let error = run_err(json!({ "op": "step.read", "args": { "text": mutant } }));
    assert_eq!(error["code"], "kernel/step-empty", "{error}");
    let message = error["message"].as_str().expect("message");
    assert!(
        message.contains("refers to itself"),
        "the rejection reason rides verbatim: {message}"
    );
    assert!(message.contains('#'), "the rejection names its step id: {message}");
}

#[test]
fn a_partial_rejection_surfaces_solids_and_reasons_together() {
    // Two solids in one file, one of them wounded: the read succeeds with
    // the valid solid AND the rejection reason side by side.
    let first = run_ok(json!({
        "op": "primitive.box",
        "args": { "width": 10.0, "depth": 10.0, "height": 10.0, "featureId": "healthy" },
    }));
    let first = first["solid"].as_u64().expect("solid id") as u32;
    let second_result = run_ok(json!({
        "op": "primitive.box",
        "args": { "width": 10.0, "depth": 10.0, "height": 10.0, "featureId": "wounded" },
    }));
    let second_box = second_result["solid"].as_u64().expect("solid id") as u32;
    let moved = run_ok(json!({
        "op": "solid.transform",
        "args": { "solid": second_box, "x": 100.0, "y": 0.0, "z": 0.0 },
    }));
    let second = moved["solid"].as_u64().expect("solid id") as u32;

    let written = run_ok(json!({
        "op": "step.write",
        "args": { "solids": [first, second], "name": "pair" },
    }));
    let text = written["text"].as_str().expect("text");
    let mutant = self_referencing_vertex(text, "100.");
    let imported = run_ok(json!({ "op": "step.read", "args": { "text": mutant } }));

    let rejected = imported["rejected"].as_array().expect("rejected");
    assert_eq!(rejected.len(), 1, "the wounded solid is rejected: {rejected:?}");
    assert!(
        rejected[0].as_str().expect("reason").contains("refers to itself"),
        "the reason is verbatim: {rejected:?}"
    );
    let solids = imported["solids"].as_array().expect("solids array");
    assert_eq!(solids.len(), 1, "the healthy solid survives");
    let survivor = solids[0]["solid"].as_u64().expect("solid id") as u32;
    assert_eq!(solids[0]["healed"], false);
    // One piece survived, so the union IS it.
    assert_eq!(imported["unioned"].as_u64().expect("unioned"), survivor as u64);
    assert_close(volume_of(survivor), 1000.0, "the survivor's volume");
}

#[test]
fn two_solids_write_read_and_union_exactly() {
    let first = run_ok(json!({
        "op": "primitive.box",
        "args": { "width": 10.0, "depth": 10.0, "height": 10.0, "featureId": "first" },
    }));
    let first = first["solid"].as_u64().expect("solid id") as u32;
    let second_result = run_ok(json!({
        "op": "primitive.box",
        "args": { "width": 10.0, "depth": 10.0, "height": 10.0, "featureId": "second" },
    }));
    let second_box = second_result["solid"].as_u64().expect("solid id") as u32;
    let moved = run_ok(json!({
        "op": "solid.transform",
        "args": { "solid": second_box, "x": 100.0, "y": 0.0, "z": 0.0 },
    }));
    let second = moved["solid"].as_u64().expect("solid id") as u32;

    let written = run_ok(json!({
        "op": "step.write",
        "args": { "solids": [first, second], "name": "pair" },
    }));
    let text = written["text"].as_str().expect("text");

    let imported = run_ok(json!({ "op": "step.read", "args": { "text": text } }));
    assert_eq!(
        imported["rejected"].as_array().expect("rejected").len(),
        0
    );
    let solids = imported["solids"].as_array().expect("solids array");
    assert_eq!(solids.len(), 2, "both solids import");
    let ids: Vec<u32> = solids
        .iter()
        .map(|s| s["solid"].as_u64().expect("solid id") as u32)
        .collect();
    let unioned = imported["unioned"].as_u64().expect("unioned id") as u32;
    assert_ne!(unioned, ids[0], "the union of two pieces is its own handle");
    assert_ne!(unioned, ids[1]);
    // The union of two disjoint blocks holds their exact total.
    assert_close(volume_of(unioned), 2000.0, "the union's volume");

    // Both solids' name families survived the file.
    let all_names: Vec<String> = ids
        .iter()
        .flat_map(|id| sorted_face_names(&topology_of(*id)))
        .collect();
    assert!(
        all_names.contains(&"first.start".to_string())
            && all_names.contains(&"second.start".to_string()),
        "both name families survive a multi-solid file: {all_names:?}"
    );
}

#[test]
fn step_read_maps_unusable_files_to_structured_errors() {
    // Empty text: the wrapper's own battery.
    let error = run_err(json!({ "op": "step.read", "args": { "text": "" } }));
    assert_eq!(error["code"], "kernel/invalid-input");
    assert!(
        error["message"]
            .as_str()
            .expect("message")
            .contains("non-empty"),
        "{error}"
    );

    // Garbage: SpringRep's parse refusal, verbatim.
    let error = run_err(json!({ "op": "step.read", "args": { "text": "total garbage" } }));
    assert_eq!(error["code"], "kernel/invalid-input");
    assert!(
        error["message"]
            .as_str()
            .expect("message")
            .contains("not an ISO-10303-21 file"),
        "{error}"
    );

    // A well-formed file that holds no solids: SpringRep's own verdict.
    let header_only = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('x'),'2;1');\nFILE_NAME('a','',(''),(''),'','springrep','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n";
    let error = run_err(json!({ "op": "step.read", "args": { "text": header_only } }));
    assert_eq!(error["code"], "kernel/invalid-input");
    assert!(
        error["message"]
            .as_str()
            .expect("message")
            .contains("the file holds no solids"),
        "{error}"
    );
}

#[test]
fn step_write_runs_its_battery() {
    let solid = run_ok(json!({
        "op": "primitive.box",
        "args": { "width": 5.0, "depth": 5.0, "height": 5.0 },
    }));
    let solid = solid["solid"].as_u64().expect("solid id") as u32;

    // An empty solids list, an unknown id, an empty name, a featureId.
    let error = run_err(json!({
        "op": "step.write",
        "args": { "solids": [], "name": "part" },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "the empty list");

    let error = run_err(json!({
        "op": "step.write",
        "args": { "solids": [4242], "name": "part" },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "unknown id");
    assert!(
        error["message"].as_str().expect("message").contains("4242"),
        "the message names the id"
    );

    let error = run_err(json!({
        "op": "step.write",
        "args": { "solids": [solid], "name": "" },
    }));
    assert_eq!(error["code"], "kernel/invalid-input", "the empty name");

    // A non-null featureId declines rather than being silently ignored.
    let error = run_err(json!({
        "op": "step.write",
        "args": { "solids": [solid], "name": "part", "featureId": "nope" },
    }));
    assert_eq!(error["code"], "kernel/unsupported", "{error}");
    // Absent AND null are both fine (the key carries no meaning here).
    run_ok(json!({
        "op": "step.write",
        "args": { "solids": [solid], "name": "part", "featureId": null },
    }));
}

#[test]
fn step_write_of_a_sheet_declines_verbatim() {
    let solid = run_ok(json!({
        "op": "primitive.box",
        "args": { "width": 30.0, "depth": 20.0, "height": 10.0 },
    }));
    let solid = solid["solid"].as_u64().expect("solid id") as u32;
    let topology = topology_of(solid);
    let top = topology["faces"]
        .as_array()
        .expect("faces")
        .iter()
        .find(|f| {
            f["names"].as_array().expect("names").iter().any(|n| n.as_str() == Some("box.end"))
        })
        .expect("the top face")["ordinal"]
        .as_u64()
        .expect("ordinal") as usize;
    let result = run_ok(json!({
        "op": "sheet.fromFaces",
        "args": { "solid": solid, "faces": [top] },
    }));
    let sheet = result["solid"].as_u64().expect("solid id") as u32;

    // SpringRep's own sheet refusal, mapped verbatim.
    let error = run_err(json!({
        "op": "step.write",
        "args": { "solids": [sheet], "name": "sheet" },
    }));
    assert_eq!(error["code"], "kernel/unsupported", "{error}");
    assert!(
        error["message"]
            .as_str()
            .expect("message")
            .contains("is a sheet"),
        "{error}"
    );
}
