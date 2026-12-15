//! The sweep family: `sweep.extrude`, `sweep.revolve`, `sweep.path`
//! (the contract's planar-XZ `sweep`), `sweep.helix` (the contract's
//! `helixSweep`), and `sweep.sweepWire`. Every op builds its solid in the
//! contract's LOCAL frame and then applies the placement (`p ↦ R·p + t`,
//! rotation first about the world origin) to the result — the placement
//! maps the solid, never the profile arguments. Units are millimetres and
//! radians over the wire (the adapter canonicalizes the contract's
//! dimensional values).
//!
//! ## Honesty boundaries (documented, not approximated away)
//!
//! - `sweep.helix` carries no taper: SpringRep's screw sweep is a pure
//!   screw motion (`Helix` has rise and handedness, no radius growth), so a
//!   non-zero taper answers `kernel/unsupported` rather than a wrong solid.
//! - `sweep.sweepWire` sweeps exactly what SpringRep can build exactly:
//!   COLLINEAR spines (the Cavalieri prism `V = A·L`). A curved station
//!   polyline would have to enter SpringRep as an interpolated spline — a
//!   different spine, not the contract's parallel transport — so curved
//!   spines answer `kernel/unsupported` and the adapter declines them.
//! - The planar path battery runs the contract's structural checks and its
//!   chord-polyline self-intersection test before any geometry; a profile
//!   crossing an arc leg's centre axis (the tight-radius bend) is caught by
//!   SpringRep's own revolve crossing rule when the leg builds, surfacing
//!   `kernel/invalid-input` with SpringRep's verbatim message (the adapter
//!   refines it to the contract's `sweep-self-intersecting` class).

use std::f64::consts::TAU;

use serde::Deserialize;
use serde_json::Value;
use springrep::math::{Frame, Point3, Vec2, Vec3};
use springrep::sweep::Leg;

use super::{PlacementArgs, finite, insert_solid};
use crate::arena::Arena;
use crate::error::{KernelError, codes};
use crate::profile::{
    PROFILE_CLOSURE_TOLERANCE_MM, PROFILE_MAX_SEGMENT_ANGLE_RAD, ProfileArgs,
};
use crate::protocol::parse_args;

/// The optional contract `featureId` shared by every op here: SpringRep
/// names faces after their constructing feature; absent, the op's own name
/// (the contract operation's name) is used.
#[derive(Deserialize)]
struct FeatureArgs {
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

/// The contract's optional `sheet` flag (present and `true` exactly when the
/// product would be an open shell). This wrapper builds closed solids only —
/// SpringRep's currency carries a volume and an inside — so a sheet request
/// declines with `kernel/unsupported` (the capability-flag discipline).
#[derive(Deserialize)]
struct SheetArgs {
    #[serde(default)]
    sheet: Option<bool>,
}

/// Reads a featureId with its op's own name as the default.
fn feature_of(args: &FeatureArgs, default: &str) -> String {
    args.feature_id.clone().unwrap_or_else(|| default.to_string())
}

/// The largest `spine.turns` the helix battery accepts: node and column
/// allocation grows linearly in turns (1e6 turns ≈ 4 GB per column,
/// saturating to a ~34 GB collect on wasm32), and a five-digit screw is
/// already far past every real part, so a larger count is refused by name.
const MAX_HELIX_TURNS: f64 = 10_000.0;

/// The largest `sweep.path` segment count the battery accepts: the chord
/// self-intersection test tries every non-adjacent chord pair, so its work
/// grows quadratically (50k segments ≈ 1.25e9 pair tests ≈ minutes of a
/// blocked worker); 10k segments stay in the sub-second regime.
const MAX_PATH_SEGMENTS: usize = 10_000;

/// The largest wire station count `sweep.sweepWire` accepts — the same
/// quadratic chord-pair battery as [`MAX_PATH_SEGMENTS`], judged on the
/// stored spine's station polyline.
const MAX_WIRE_STATIONS: usize = 10_000;

/// Declines a sheet request (the `sheets: false` capability answer).
fn decline_sheet() -> KernelError {
    KernelError::new(
        codes::UNSUPPORTED,
        "the springrep wrapper builds closed solids only: a sheet extrude/revolve/sweep/loft declines (the sheets capability is false)",
    )
}

/// The profile op's common argument shape: the profile, the placement, the
/// optional sheet decline flag, and the featureId.
#[derive(Deserialize)]
struct ProfileOpArgs {
    #[serde(flatten)]
    profile: ProfileArgs,
    placement: PlacementArgs,
    #[serde(flatten)]
    sheet: SheetArgs,
    #[serde(flatten)]
    feature: FeatureArgs,
}

/// Finishes the shared profile-op parse: the sheet decline and the feature
/// default (the profile battery itself runs in `ProfileArgs::parse`).
fn parse_profile_op(
    args: ProfileOpArgs,
    default_feature: &str,
) -> Result<(ProfileArgs, PlacementArgs, String), KernelError> {
    if args.sheet.sheet == Some(true) {
        return Err(decline_sheet());
    }
    Ok((args.profile, args.placement, feature_of(&args.feature, default_feature)))
}

// ---------------------------------------------------------------------------
// sweep.extrude
// ---------------------------------------------------------------------------

/// `sweep.extrude`'s input: the contract's `ProfileExtrudeInput` — profile,
/// strictly positive height, extrusion direction `1` (local +z) or `-1`
/// (local −z), placement. The contract's optional draft `taper` (Phase 41)
/// is NOT carried: the wrapper builds the untapered prism only, so a
/// non-zero taper declines rather than silently answer with the wrong
/// solid (a zero taper IS the plain prism, the contract's own default).
#[derive(Deserialize)]
struct ExtrudeArgs {
    height: f64,
    direction: f64,
    #[serde(default)]
    taper: Option<f64>,
    #[serde(flatten)]
    profile_op: ProfileOpArgs,
}

pub fn extrude(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: ExtrudeArgs = parse_args(args)?;
    if args.direction != 1.0 && args.direction != -1.0 {
        return Err(KernelError::invalid_input(
            "direction must be 1 (local +z) or -1 (local -z)",
        ));
    }
    let height = finite("height", args.height)?;
    if height <= 0.0 {
        return Err(KernelError::invalid_input(
            "height must be a strictly positive number",
        ));
    }
    if let Some(taper) = args.taper {
        if finite("taper", taper)? != 0.0 {
            return Err(KernelError::new(
                codes::UNSUPPORTED,
                "the springrep wrapper builds the untapered prism only: a non-zero extrude draft declines (the draft composes adapter-side in a later phase, never as a silent plain prism)",
            ));
        }
    }
    let (profile_args, placement, feature) = parse_profile_op(args.profile_op, "extrude")?;
    let profile = profile_args.parse()?;
    let placement = placement.transform()?;
    let distance = height * args.direction;
    let brep = springrep::sweep::extrude(&profile, &Frame::WORLD, distance, &feature)?;
    let mut placed = brep;
    placed.transform(&placement);
    insert_solid(arena, placed)
}

// ---------------------------------------------------------------------------
// sweep.revolve
// ---------------------------------------------------------------------------

/// The contract's `ProfileRevolveAxisInput`: a line IN the profile's local
/// plane — a local point and a dimensionless direction (any non-zero finite
/// vector; normalized here).
#[derive(Deserialize)]
struct RevolveAxisArgs {
    point: [f64; 2],
    direction: [f64; 2],
}

/// `sweep.revolve`'s input: the contract's `ProfileRevolveInput` — profile,
/// in-plane axis, sweep angle in `(0, 2π]`, placement.
#[derive(Deserialize)]
struct RevolveArgs {
    axis: RevolveAxisArgs,
    angle: f64,
    #[serde(flatten)]
    profile_op: ProfileOpArgs,
}

/// Normalizes a 2D dimensionless direction the finite-safe way (the
/// largest-component scaling of [`super::normalized_axis`], in the plane).
fn normalized_direction_2d(name: &str, direction: &[f64; 2]) -> Result<Vec2, KernelError> {
    let [x, y] = *direction;
    finite(&format!("{name}[0]"), x)?;
    finite(&format!("{name}[1]"), y)?;
    let largest = x.abs().max(y.abs());
    if largest == 0.0 {
        return Err(KernelError::invalid_input(format!(
            "{name} must be a non-zero vector"
        )));
    }
    // After the largest-component scaling one component is ±1, so the norm
    // is in [1, √2] and the division below cannot degenerate.
    let scaled = Vec2::new(x / largest, y / largest);
    let norm = scaled.norm();
    Ok(Vec2::new(scaled.x / norm, scaled.y / norm))
}

pub fn revolve(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: RevolveArgs = parse_args(args)?;
    let angle = finite("angle", args.angle)?;
    // The contract's domain is exactly (0, 2π]: zero sweeps no material,
    // beyond a full turn double-covers it.
    if !(angle > 0.0 && angle <= TAU) {
        return Err(KernelError::invalid_input(format!(
            "angle must be in (0, 2π] radians, got {angle}"
        )));
    }
    let point = args.axis.point;
    finite("axis.point[0]", point[0])?;
    finite("axis.point[1]", point[1])?;
    let direction = normalized_direction_2d("axis.direction", &args.axis.direction)?;
    let (profile_args, placement, feature) = parse_profile_op(args.profile_op, "revolve")?;
    let profile = profile_args.parse()?;
    let placement = placement.transform()?;
    // The in-plane axis lifted into the local frame: the origin sits on the
    // sketch plane (z = 0), the direction along it.
    let origin = Point3::new(point[0], point[1], 0.0);
    let axis = Vec3::new(direction.x, direction.y, 0.0);
    let brep = springrep::sweep::revolve(&profile, &Frame::WORLD, origin, axis, angle, &feature)?;
    let mut placed = brep;
    placed.transform(&placement);
    insert_solid(arena, placed)
}

// ---------------------------------------------------------------------------
// sweep.path — the contract's planar-XZ sweep
// ---------------------------------------------------------------------------

/// One segment of the contract's `SweepPathSegmentInput`: an open chain in
/// the LOCAL XZ plane as 2D `(x, z)` millimetre coordinates; arcs run about
/// `center` with the SIGNED sweep `endAngle − startAngle` (positive CCW in
/// the (x, z) plane — the tube bends toward −x — negative CW; magnitude in
/// `(0, 2π]`).
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum PathSegmentArgs {
    Line {
        start: [f64; 2],
        end: [f64; 2],
    },
    #[serde(rename_all = "camelCase")]
    Arc {
        center: [f64; 2],
        radius: f64,
        start_angle: f64,
        end_angle: f64,
    },
}

/// `sweep.path`'s input: the contract's `ProfileSweepInput` — profile, path
/// chain, placement.
#[derive(Deserialize)]
struct PathArgs {
    path: Vec<PathSegmentArgs>,
    #[serde(flatten)]
    profile_op: ProfileOpArgs,
}

/// One validated chain step: endpoints and their unit travel tangents.
struct PathStep {
    start: Vec2,
    end: Vec2,
    start_tangent: Vec2,
    end_tangent: Vec2,
}

/// The path arc's point at a plane angle (CCW about the plane's origin).
fn arc_point(center: Vec2, radius: f64, angle: f64) -> Vec2 {
    Vec2::new(center.x + radius * angle.cos(), center.y + radius * angle.sin())
}

/// A unit path tangent at a plane angle, following the direction of travel.
fn arc_tangent(angle: f64, sweep: f64) -> Vec2 {
    let sign = if sweep > 0.0 { 1.0 } else { -1.0 };
    Vec2::new(-sign * angle.sin(), sign * angle.cos())
}

/// Whether two unit tangents agree within the G1 tolerance — the contract's
/// `SWEEP_TANGENT_TOLERANCE_RAD`.
fn tangents_agree(a: Vec2, b: Vec2) -> bool {
    let cross = a.x * b.y - a.y * b.x;
    (cross.abs() <= 1e-6) && a.dot(b) > 0.0
}

/// The per-segment chain data, or the structured per-segment degeneracy the
/// contract rejects: a zero-length line, a non-positive radius, a zero or
/// over-full arc sweep, a non-finite field.
fn path_chain_steps(path: &[PathSegmentArgs]) -> Result<Vec<PathStep>, KernelError> {
    let mut steps = Vec::with_capacity(path.len());
    for segment in path {
        match segment {
            PathSegmentArgs::Line { start, end } => {
                let from = Vec2::new(start[0], start[1]);
                let to = Vec2::new(end[0], end[1]);
                let length = (to - from).norm();
                if !length.is_finite() || length <= PROFILE_CLOSURE_TOLERANCE_MM {
                    return Err(KernelError::invalid_input(
                        "a path line segment has zero (or non-finite) length",
                    ));
                }
                let tangent = Vec2::new((to.x - from.x) / length, (to.y - from.y) / length);
                steps.push(PathStep {
                    start: from,
                    end: to,
                    start_tangent: tangent,
                    end_tangent: tangent,
                });
            }
            PathSegmentArgs::Arc { center, radius, start_angle, end_angle } => {
                if !radius.is_finite() || *radius <= 0.0 {
                    return Err(KernelError::invalid_input(
                        "a path arc has a non-positive (or non-finite) radius",
                    ));
                }
                if !center[0].is_finite() || !center[1].is_finite() {
                    return Err(KernelError::invalid_input(
                        "a path arc has a non-finite center",
                    ));
                }
                if !start_angle.is_finite() || !end_angle.is_finite() {
                    return Err(KernelError::invalid_input("a path arc has non-finite angles"));
                }
                let sweep = end_angle - start_angle;
                if !sweep.is_finite() || sweep == 0.0 || sweep.abs() > TAU + 1e-9 {
                    return Err(KernelError::invalid_input(
                        "a path arc's signed sweep must be non-zero with magnitude in (0, 2π]",
                    ));
                }
                let center = Vec2::new(center[0], center[1]);
                steps.push(PathStep {
                    start: arc_point(center, *radius, *start_angle),
                    end: arc_point(center, *radius, *end_angle),
                    start_tangent: arc_tangent(*start_angle, sweep),
                    end_tangent: arc_tangent(*end_angle, sweep),
                });
            }
        }
    }
    Ok(steps)
}

/// Whether the chain closes on itself: the final endpoint returns to the
/// local origin (the profile's attachment point).
fn path_is_closed(steps: &[PathStep]) -> bool {
    match steps.last() {
        Some(last) => last.end.norm() <= PROFILE_CLOSURE_TOLERANCE_MM,
        None => false,
    }
}

/// The structural path battery (the contract's `sweepPathProblem`): empty
/// path; start at the local origin; initial tangent +z (the perpendicular-
/// attachment rule); endpoint gaps; tangent discontinuities (kinks) at
/// joints — including a closed ring's wrap joint.
fn sweep_path_problem(steps: &[PathStep]) -> Result<(), KernelError> {
    let first = &steps[0];
    if first.start.norm() > PROFILE_CLOSURE_TOLERANCE_MM {
        return Err(KernelError::invalid_input(format!(
            "the path must start at the local origin (the profile's attachment point); it starts at ({}, {})",
            first.start.x, first.start.y
        )));
    }
    let up = Vec2::new(0.0, 1.0);
    if !tangents_agree(first.start_tangent, up) {
        return Err(KernelError::invalid_input(format!(
            "the path's initial tangent must be the profile plane's normal +z (the perpendicular-attachment rule); it is ({}, {})",
            first.start_tangent.x, first.start_tangent.y
        )));
    }
    for i in 0..steps.len() - 1 {
        let current = &steps[i];
        let next = &steps[i + 1];
        let gap = (current.end - next.start).norm();
        if gap > PROFILE_CLOSURE_TOLERANCE_MM {
            return Err(KernelError::invalid_input(format!(
                "the path does not continue (gap {gap} mm between segment {} and segment {})",
                i + 1,
                i + 2
            )));
        }
        if !tangents_agree(current.end_tangent, next.start_tangent) {
            return Err(KernelError::invalid_input(format!(
                "the path has a tangent discontinuity (kink) between segment {} and segment {} — sweeps require a G1 path",
                i + 1,
                i + 2
            )));
        }
    }
    if steps.len() > 1 && path_is_closed(steps) {
        let last = &steps[steps.len() - 1];
        if !tangents_agree(last.end_tangent, first.start_tangent) {
            return Err(KernelError::invalid_input(
                "the path closes on itself with a tangent discontinuity (kink) at the closure joint — a closed sweep path must be G1 through the wrap",
            ));
        }
    }
    Ok(())
}

/// The 2D cross product of `(b − a)` and `(c − a)` in the (x, z) plane.
fn cross_xz(a: Vec2, b: Vec2, c: Vec2) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/// Orientation robustness epsilon for the chord crossing test.
const SWEEP_CROSS_EPSILON: f64 = 1e-9;

/// Whether two chord segments overlap away from a shared endpoint: a proper
/// crossing (strictly opposite orientations on both sides) or a collinear
/// overlap extending beyond a common endpoint. Segments that merely touch
/// at one endpoint do not overlap.
fn chords_overlap(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2) -> bool {
    let d1 = cross_xz(b1, b2, a1);
    let d2 = cross_xz(b1, b2, a2);
    let d3 = cross_xz(a1, a2, b1);
    let d4 = cross_xz(a1, a2, b2);
    let properly_cross = ((d1 > SWEEP_CROSS_EPSILON && d2 < -SWEEP_CROSS_EPSILON)
        || (d1 < -SWEEP_CROSS_EPSILON && d2 > SWEEP_CROSS_EPSILON))
        && ((d3 > SWEEP_CROSS_EPSILON && d4 < -SWEEP_CROSS_EPSILON)
            || (d3 < -SWEEP_CROSS_EPSILON && d4 > SWEEP_CROSS_EPSILON));
    if properly_cross {
        return true;
    }
    let collinear = d1.abs() <= SWEEP_CROSS_EPSILON
        && d2.abs() <= SWEEP_CROSS_EPSILON
        && d3.abs() <= SWEEP_CROSS_EPSILON
        && d4.abs() <= SWEEP_CROSS_EPSILON;
    if !collinear {
        return false;
    }
    // Collinear: overlap iff their 1D extents overlap beyond a shared point.
    let dx = a2.x - a1.x;
    let dy = a2.y - a1.y;
    let along = dx * dx >= dy * dy;
    let (a_lo, a_hi) = if along {
        (a1.x.min(a2.x), a1.x.max(a2.x))
    } else {
        (a1.y.min(a2.y), a1.y.max(a2.y))
    };
    let (b_lo, b_hi) = if along {
        (b1.x.min(b2.x), b1.x.max(b2.x))
    } else {
        (b1.y.min(b2.y), b1.y.max(b2.y))
    };
    a_hi.min(b_hi) - a_lo.max(b_lo) > SWEEP_CROSS_EPSILON
}

/// The path's chord polyline: lines contribute their endpoints, arcs their
/// chords at the shared angular deflection; consecutive duplicates collapse.
fn sweep_path_chord_points(path: &[PathSegmentArgs]) -> Vec<Vec2> {
    let mut points: Vec<Vec2> = Vec::new();
    let mut push = |point: Vec2| {
        if let Some(last) = points.last() {
            if (last.x - point.x).hypot(last.y - point.y) <= 1e-12 {
                return;
            }
        }
        points.push(point);
    };
    for segment in path {
        match segment {
            PathSegmentArgs::Line { start, end } => {
                push(Vec2::new(start[0], start[1]));
                push(Vec2::new(end[0], end[1]));
            }
            PathSegmentArgs::Arc { center, radius, start_angle, end_angle } => {
                let sweep = end_angle - start_angle;
                let center = Vec2::new(center[0], center[1]);
                let divisions = ((sweep.abs() / PROFILE_MAX_SEGMENT_ANGLE_RAD).ceil()) as usize;
                let divisions = divisions.max(1);
                for i in 0..=divisions {
                    let angle = start_angle + sweep * i as f64 / divisions as f64;
                    push(arc_point(center, *radius, angle));
                }
            }
        }
    }
    points
}

/// Whether the path SELF-INTERSECTS: the chord polyline crosses itself or
/// overlaps collinearly away from shared joint endpoints. Adjacent chords
/// are exempt (they meet at exactly one point by construction); every
/// non-adjacent pair is checked — a closed ring's wrap pair included, its
/// single shared point not an overlap.
fn sweep_path_self_intersects(path: &[PathSegmentArgs]) -> bool {
    let points = sweep_path_chord_points(path);
    let count = points.len();
    if count < 2 {
        return false;
    }
    // Chord k runs (points[k], points[k + 1]); `last_chord` is the last
    // chord's start index.
    let last_chord = count - 2;
    for i in 0..last_chord {
        let a1 = points[i];
        let a2 = points[i + 1];
        for j in i + 2..=last_chord {
            let b1 = points[j];
            let b2 = points[j + 1];
            if chords_overlap(a1, a2, b1, b2) {
                return true;
            }
        }
    }
    false
}

pub fn path(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: PathArgs = parse_args(args)?;
    if args.path.is_empty() {
        return Err(KernelError::invalid_input("the path is empty"));
    }
    // The quadratic chord battery below judges every non-adjacent pair, so
    // the segment count is capped first (see MAX_PATH_SEGMENTS).
    if args.path.len() > MAX_PATH_SEGMENTS {
        return Err(KernelError::invalid_input(format!(
            "a sweep path of {} segments exceeds the cap MAX_PATH_SEGMENTS = {MAX_PATH_SEGMENTS} (the self-intersection battery tests every non-adjacent chord pair, and the pair count grows quadratically)",
            args.path.len()
        )));
    }
    let steps = path_chain_steps(&args.path)?;
    sweep_path_problem(&steps)?;
    if sweep_path_self_intersects(&args.path) {
        return Err(KernelError::invalid_input(
            "the path crosses itself (detected on the path's chord polyline) — a self-crossing spine sweeps an undefined solid",
        ));
    }
    let (profile_args, placement, feature) = parse_profile_op(args.profile_op, "sweep")?;
    let profile = profile_args.parse()?;
    let placement = placement.transform()?;
    let legs: Vec<Leg> = args
        .path
        .iter()
        .map(|segment| match segment {
            PathSegmentArgs::Line { start, end } => {
                let from = Vec2::new(start[0], start[1]);
                let to = Vec2::new(end[0], end[1]);
                Leg::Line {
                    length: (to - from).norm(),
                }
            }
            PathSegmentArgs::Arc { radius, start_angle, end_angle, .. } => {
                let sweep = end_angle - start_angle;
                // A positive (CCW in (x, z)) sweep bends toward −x, so its
                // right-handed bend axis is −y; a negative sweep mirrors
                // both. The angle magnitude is the arc's own signed sweep.
                let axis = if sweep > 0.0 {
                    Vec3::new(0.0, -1.0, 0.0)
                } else {
                    Vec3::new(0.0, 1.0, 0.0)
                };
                Leg::Arc {
                    radius: *radius,
                    angle: sweep.abs(),
                    axis,
                }
            }
        })
        .collect();
    let brep = springrep::sweep::along(&profile, &Frame::WORLD, &legs, &feature)?;
    let mut placed = brep;
    placed.transform(&placement);
    insert_solid(arena, placed)
}

// ---------------------------------------------------------------------------
// sweep.helix — the contract's helixSweep
// ---------------------------------------------------------------------------

/// The contract's `HelixSpineInput`: the analytic helix in the op's LOCAL
/// frame (axis = local +z, base centre at the local origin). `pitch` is the
/// axial advance per full turn (non-negative; handedness carries the
/// direction); `taper` would be the total signed radius change — SpringRep's
/// screw sweep carries no taper, so a non-zero one declines (see the module
/// doc).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HelixSpineArgs {
    radius: f64,
    pitch: f64,
    turns: f64,
    handedness: f64,
    start_angle: f64,
    #[serde(default)]
    taper: Option<f64>,
}

/// `sweep.helix`'s input: the contract's `HelixSweepInput` — profile drawn
/// in the start meridian, spine parameters, placement.
#[derive(Deserialize)]
struct HelixArgs {
    spine: HelixSpineArgs,
    #[serde(flatten)]
    profile_op: ProfileOpArgs,
}

pub fn helix(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: HelixArgs = parse_args(args)?;
    let spine = &args.spine;
    let radius = finite("spine.radius", spine.radius)?;
    if radius <= 0.0 {
        return Err(KernelError::invalid_input(format!(
            "the helix radius must be strictly positive (got {radius} mm)"
        )));
    }
    let pitch = finite("spine.pitch", spine.pitch)?;
    if pitch < 0.0 {
        return Err(KernelError::invalid_input(format!(
            "the helix pitch must be non-negative — handedness carries the direction (got {pitch} mm)"
        )));
    }
    let turns = finite("spine.turns", spine.turns)?;
    if turns <= 0.0 {
        return Err(KernelError::invalid_input(format!(
            "the helix needs a strictly positive number of turns (got {turns})"
        )));
    }
    if turns > MAX_HELIX_TURNS {
        return Err(KernelError::invalid_input(format!(
            "spine.turns = {turns} exceeds the cap MAX_HELIX_TURNS = {MAX_HELIX_TURNS} (allocation grows linearly in turns; 1e6 turns saturate to a ~34 GB collect on wasm32)"
        )));
    }
    if spine.handedness != 1.0 && spine.handedness != -1.0 {
        return Err(KernelError::invalid_input(
            "spine.handedness must be 1 (right-handed) or -1 (left-handed)",
        ));
    }
    let start_angle = finite("spine.startAngle", spine.start_angle)?;
    let taper = match spine.taper {
        Some(taper) => {
            let taper = finite("spine.taper", taper)?;
            if taper != 0.0 {
                return Err(KernelError::new(
                    codes::UNSUPPORTED,
                    "the springrep screw sweep carries no taper: a tapered spine declines rather than sweep a different solid",
                ));
            }
            taper
        }
        None => 0.0,
    };
    if pitch == 0.0 && taper == 0.0 {
        return Err(KernelError::invalid_input(
            "a zero-pitch, zero-taper spine is a circle, not a helix — revolve or sweep it instead",
        ));
    }
    let (profile_args, placement, feature) =
        parse_profile_op(args.profile_op, "helixSweep")?;
    let profile = profile_args.parse()?;
    let placement = placement.transform()?;
    // The start meridian frame, in LOCAL coordinates: origin at the spine's
    // start point `p(0) = R·(cos θ₀, sin θ₀, 0)`, x the radial direction
    // `r̂(θ₀)` (the loop's u axis), y the axis ẑ (the loop's v axis), z their
    // cross — the meridian plane through the start point, which contains the
    // axis. SpringRep screws this plane about the axis, exactly the
    // contract's meridian transport.
    let (sin, cos) = start_angle.sin_cos();
    let radial = Vec3::new(cos, sin, 0.0);
    let meridian_normal = Vec3::new(sin, -cos, 0.0);
    let start = Point3::new(radius * cos, radius * sin, 0.0);
    let sketch = Frame::new(start, meridian_normal, radial)?;
    let screw = springrep::sweep::Helix {
        origin: Point3::ZERO,
        axis: Vec3::new(0.0, 0.0, 1.0),
        // Rise per radian of turn: `pitch` per full turn.
        rise: pitch / TAU,
        sign: spine.handedness,
    };
    let angle = TAU * turns;
    let brep = springrep::sweep::helix(&profile, &sketch, &screw, angle, &feature)?;
    let mut placed = brep;
    placed.transform(&placement);
    insert_solid(arena, placed)
}

// ---------------------------------------------------------------------------
// sweep.sweepWire — profile along a stored 3D wire spine
// ---------------------------------------------------------------------------

/// `sweep.sweepWire`'s input: the contract's `ProfileSweepWireInput` with the
/// spine referenced by its `wire.create` handle (the station polyline the
/// adapter canonicalized from the curve payload).
#[derive(Deserialize)]
struct SweepWireArgs {
    wire: u32,
    #[serde(flatten)]
    profile_op: ProfileOpArgs,
}

/// The maximum chord-direction change tolerated at a station joint (rad) —
/// the contract's `CURVE_G1_TOLERANCE_RAD`.
const CURVE_G1_TOLERANCE_RAD: f64 = 0.25;

/// Chord pairs closer than this (mm) count as crossing — the contract's
/// wire self-intersection tolerance.
const WIRE_CROSS_TOLERANCE_MM: f64 = 1e-9;

/// A point of the spine polyline as a `Vec3`.
fn wire_vec(point: [f64; 3]) -> Vec3 {
    Vec3::new(point[0], point[1], point[2])
}

/// The chord direction from one polyline station to the next, or `None` for
/// a zero chord (impossible through `wire.create`'s battery, guarded here
/// because the transport must stay total).
fn chord_direction(from: Vec3, to: Vec3) -> Option<Vec3> {
    (to - from).unit()
}

/// The index of the first station whose incoming and outgoing chord
/// directions disagree by more than [`CURVE_G1_TOLERANCE_RAD`] — the
/// contract's `wireG1FailureIndex` (a kinked spine sweeps a different solid
/// in every engine).
fn wire_g1_failure_index(polyline: &[Vec3]) -> Option<usize> {
    for i in 1..polyline.len().saturating_sub(1) {
        let incoming = chord_direction(polyline[i - 1], polyline[i]);
        let outgoing = chord_direction(polyline[i], polyline[i + 1]);
        if let (Some(incoming), Some(outgoing)) = (incoming, outgoing) {
            if incoming.dot(outgoing) < CURVE_G1_TOLERANCE_RAD.cos() {
                return Some(i);
            }
        }
    }
    None
}

/// The closest distance between two 3D segments (clamped projections) — the
/// contract's `segmentDistance`, branch for branch: when the clamped-`s`
/// projection of segment 1 falls outside segment 2, `t` is clamped AND `s`
/// is recomputed as the clamped projection of the relevant segment-2
/// endpoint (`p2` for `t < 0`, `q2` for `t > 1`), so grazing endpoint-touch
/// configurations get the same verdicts as the TS battery.
fn segment_distance(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3) -> f64 {
    let d1 = q1 - p1;
    let d2 = q2 - p2;
    let r = p1 - p2;
    let a = d1.dot(d1);
    let e = d2.dot(d2);
    let f = d2.dot(r);
    let c = d1.dot(r);
    let b = d1.dot(d2);
    let denominator = a * e - b * b;
    let mut s = if denominator != 0.0 {
        ((b * f - c * e) / denominator).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let mut t = (b * s + f) / e;
    if t < 0.0 {
        t = 0.0;
        s = (-c / a).clamp(0.0, 1.0);
    } else if t > 1.0 {
        t = 1.0;
        s = ((b - c) / a).clamp(0.0, 1.0);
    }
    let closest1 = p1 + d1 * s;
    let closest2 = p2 + d2 * t;
    (closest1 - closest2).norm()
}

/// Whether the spine's chord polyline crosses itself (non-adjacent chords
/// touching within the shared tolerance) — the contract's
/// `wireChordsSelfIntersect`.
fn wire_chords_self_intersect(polyline: &[Vec3]) -> bool {
    for i in 0..polyline.len().saturating_sub(1) {
        for j in i + 2..polyline.len().saturating_sub(1) {
            if segment_distance(polyline[i], polyline[i + 1], polyline[j], polyline[j + 1])
                < WIRE_CROSS_TOLERANCE_MM
            {
                return true;
            }
        }
    }
    false
}

/// Whether every chord direction agrees with `first` within the planar G1
/// tolerance: the wrapper's COLLINEAR spine rule — the exactness boundary
/// (`V = A·L` by Cavalieri holds only on a straight spine).
fn spine_is_collinear(first: Vec3, polyline: &[Vec3]) -> bool {
    polyline.windows(2).all(|chord| match chord_direction(chord[0], chord[1]) {
        Some(direction) => {
            let cross = first.cross(direction).norm();
            cross.abs() <= 1e-6 && first.dot(direction) > 0.0
        }
        None => true,
    })
}

/// The deterministic initial transport normal of a spine: the normalized
/// rejection of the world axis least aligned with the first tangent
/// (candidates tried in x, y, z order; the strict comparison keeps the
/// earliest on ties) — the contract's `helixAxisFrame` rule, so a +z spine
/// keeps the identity frame and the planar-compatible subset seats exactly
/// like the planar sweep. The least aligned candidate's |dot| is at most
/// 1/√2, so the rejection never degenerates.
fn initial_transport_normal(tangent: Vec3) -> Vec3 {
    let candidates = [Vec3::new(1.0, 0.0, 0.0), Vec3::new(0.0, 1.0, 0.0), Vec3::new(0.0, 0.0, 1.0)];
    let mut best = candidates[0];
    let mut best_abs_dot = f64::INFINITY;
    for candidate in candidates {
        let dot = candidate.dot(tangent);
        if dot.abs() < best_abs_dot {
            best_abs_dot = dot.abs();
            best = candidate;
        }
    }
    let rejection = best - tangent * best.dot(tangent);
    rejection.unit().unwrap_or(best)
}

pub fn sweep_wire(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: SweepWireArgs = parse_args(args)?;
    let (profile_args, placement, feature) = parse_profile_op(args.profile_op, "sweepWire")?;
    let profile = profile_args.parse()?;
    let placement = placement.transform()?;
    let spine = crate::arena::with_wires(|wires| {
        let points = wires.get(args.wire)?.clone();
        Ok(points.into_iter().map(wire_vec).collect::<Vec<Vec3>>())
    })?;
    // The quadratic chord battery below judges every non-adjacent pair, so
    // the station count is capped first (see MAX_WIRE_STATIONS).
    if spine.len() > MAX_WIRE_STATIONS {
        return Err(KernelError::invalid_input(format!(
            "a sweep wire spine of {} stations exceeds the cap MAX_WIRE_STATIONS = {MAX_WIRE_STATIONS} (the self-intersection battery tests every non-adjacent chord pair, and the pair count grows quadratically)",
            spine.len()
        )));
    }
    // The contract's generalized battery: G1 through every station joint,
    // then the chord self-intersection, then the exactness boundary.
    if let Some(station) = wire_g1_failure_index(&spine) {
        return Err(KernelError::invalid_input(format!(
            "the spine's station {station} is a tangent-continuity violation (a kinked spine sweeps a different solid in every engine)"
        )));
    }
    if wire_chords_self_intersect(&spine) {
        return Err(KernelError::invalid_input(
            "the spine's chord polyline crosses itself (non-adjacent chords touch within the shared tolerance)",
        ));
    }
    // `wire.create` guarantees at least two stations, but the extraction
    // stays structured rather than indexing bare.
    let Some((first, rest)) = spine.split_first() else {
        return Err(KernelError::invalid_input(
            "the stored spine polyline is degenerate (it has no stations)",
        ));
    };
    let Some(second) = rest.first() else {
        return Err(KernelError::invalid_input(
            "the stored spine polyline is degenerate (it has fewer than two stations)",
        ));
    };
    let Some(tangent) = chord_direction(*first, *second) else {
        return Err(KernelError::invalid_input(
            "the spine's chord polyline is degenerate (a zero-length chord)",
        ));
    };
    if !spine_is_collinear(tangent, &spine) {
        return Err(KernelError::new(
            codes::UNSUPPORTED,
            "the springrep wrapper sweeps only COLLINEAR spines exactly (the Cavalieri prism A·L): a curved station polyline would enter SpringRep as an interpolated spline — a different spine, not the contract's parallel transport — so it declines",
        ));
    }
    let length: f64 = spine
        .windows(2)
        .map(|chord| (chord[1] - chord[0]).norm())
        .sum();
    // The extrusion frame: at the spine's start, square to it, with the
    // contract's deterministic initial normal carrying the profile's u (the
    // frame's y is the tangent × normal — the contract's binormal, the
    // profile's v) — the perpendicular-attachment seating.
    let normal = initial_transport_normal(tangent);
    let sketch = Frame::new(*first, tangent, normal)?;
    let brep = springrep::sweep::extrude(&profile, &sketch, length, &feature)?;
    let mut placed = brep;
    placed.transform(&placement);
    insert_solid(arena, placed)
}

#[cfg(test)]
mod tests {
    //! Behavior the JSON protocol does not surface directly: the
    //! segment-distance clamp order the wire battery's grazing verdicts
    //! depend on, and the face-naming side effects (the contract's caps
    //! (`start` on the sketch plane, `end` at the far station) and the
    //! per-segment side names), observed on the arena's B-rep directly.

    use std::collections::BTreeSet;

    use serde_json::json;

    use super::*;

    /// Runs `op` against the thread arena and returns the face names of the
    /// solid it produced (as `feature.face` strings).
    fn face_names(op: fn(&mut Arena, &Value) -> Result<Value, KernelError>, args: Value) -> BTreeSet<String> {
        crate::arena::with_arena(|arena| {
            let result = op(arena, &args).expect("the op succeeds");
            let id = result["solid"].as_u64().expect("solid id") as u32;
            let brep = arena.get(id).expect("the handle names the built solid");
            let mut names = BTreeSet::new();
            for face in brep.face_ids() {
                for name in &brep.face(face).names {
                    names.insert(format!("{}.{}", name.feature, name.face));
                }
            }
            Ok(names)
        })
        .expect("the arena answers")
    }

    fn rect_args() -> Value {
        json!({
            "loop": [
                { "kind": "line", "start": [0, 0], "end": [10, 0] },
                { "kind": "line", "start": [10, 0], "end": [10, 4] },
                { "kind": "line", "start": [10, 4], "end": [0, 4] },
                { "kind": "line", "start": [0, 4], "end": [0, 0] },
            ],
            "height": 5,
            "direction": 1,
            "placement": {
                "rotation": { "axis": [0, 0, 1], "angle": 0 },
                "translation": { "x": 0, "y": 0, "z": 0 },
            },
        })
    }

    #[test]
    fn extrude_names_caps_and_segment_sides() {
        let names = face_names(extrude, rect_args());
        // The caps: `start` on the sketch plane, `end` at the far station.
        assert!(names.contains("extrude.start"), "caps: {names:?}");
        assert!(names.contains("extrude.end"), "caps: {names:?}");
        // Every side face takes its profile segment's name.
        for segment in ["seg0", "seg1", "seg2", "seg3"] {
            assert!(names.contains(&format!("extrude.{segment}")), "sides: {names:?}");
        }
        // A custom featureId renames every face.
        let mut named = rect_args();
        named["featureId"] = json!("bracket");
        let names = face_names(extrude, named);
        assert!(names.contains("bracket.start") && names.contains("bracket.end"), "{names:?}");
        assert!(names.contains("bracket.seg0"), "{names:?}");
        assert!(!names.iter().any(|name| name.starts_with("extrude.")), "{names:?}");
    }

    #[test]
    fn holed_extrude_names_the_hole_loop_segments_too() {
        let mut args = rect_args();
        args.as_object_mut().expect("object").remove("loop");
        args["loops"] = json!([
            [
                { "kind": "line", "start": [0, 0], "end": [20, 0] },
                { "kind": "line", "start": [20, 0], "end": [20, 10] },
                { "kind": "line", "start": [20, 10], "end": [0, 10] },
                { "kind": "line", "start": [0, 10], "end": [0, 0] },
            ],
            [{ "kind": "circle", "center": [10, 5], "radius": 2 }],
        ]);
        args["height"] = json!(4);
        let names = face_names(extrude, args);
        assert!(names.contains("extrude.seg4"), "the hole's one segment names its wall: {names:?}");
    }

    #[test]
    fn revolve_partial_names_start_and_end_caps() {
        let args = json!({
            "loop": [
                { "kind": "line", "start": [10, 0], "end": [14, 0] },
                { "kind": "line", "start": [14, 0], "end": [14, 6] },
                { "kind": "line", "start": [14, 6], "end": [10, 6] },
                { "kind": "line", "start": [10, 6], "end": [10, 0] },
            ],
            "axis": { "point": [0, 0], "direction": [0, 1] },
            "angle": std::f64::consts::FRAC_PI_2,
            "placement": {
                "rotation": { "axis": [0, 0, 1], "angle": 0 },
                "translation": { "x": 0, "y": 0, "z": 0 },
            },
        });
        let names = face_names(revolve, args);
        assert!(names.contains("revolve.start"), "partial-turn caps: {names:?}");
        assert!(names.contains("revolve.end"), "partial-turn caps: {names:?}");
        for segment in ["seg0", "seg1", "seg2", "seg3"] {
            assert!(names.contains(&format!("revolve.{segment}")), "sides: {names:?}");
        }
    }

    #[test]
    fn sweep_wire_names_caps_like_a_sweep() {
        crate::arena::with_wires(|wires| {
            wires.insert(vec![[0.0, 0.0, 0.0], [0.0, 0.0, 50.0]]).expect("the wire stores");
            Ok(())
        })
        .expect("the wire arena answers");
        let args = json!({
            "wire": 1,
            "loop": [
                { "kind": "line", "start": [0, 0], "end": [10, 0] },
                { "kind": "line", "start": [10, 0], "end": [10, 4] },
                { "kind": "line", "start": [10, 4], "end": [0, 4] },
                { "kind": "line", "start": [0, 4], "end": [0, 0] },
            ],
            "placement": {
                "rotation": { "axis": [0, 0, 1], "angle": 0 },
                "translation": { "x": 0, "y": 0, "z": 0 },
            },
        });
        let names = face_names(sweep_wire, args);
        assert!(names.contains("sweepWire.start"), "caps: {names:?}");
        assert!(names.contains("sweepWire.end"), "caps: {names:?}");
    }

    // -------------------------------------------------------------------------
    // segment_distance — the wire battery's grazing verdicts
    // -------------------------------------------------------------------------

    /// First segment shared by the clamp fixtures: `(0,0,0) → (10,0,0)`.
    const SEG1: (Vec3, Vec3) = (Vec3::new(0.0, 0.0, 0.0), Vec3::new(10.0, 0.0, 0.0));

    /// The grazing offset the clamp fixtures use: 2e-10 mm is below the
    /// crossing tolerance yet far above double rounding, so the expected
    /// 2e-10 verdict is exact arithmetic, not luck.
    const GRAZE: f64 = 2e-10;

    #[test]
    fn segment_distance_recomputes_s_when_t_clamps_below_zero() {
        // Exactly parallel (denominator 0) chords offset by GRAZE, with the
        // second chord's start at x = 5 — inside the first chord's span but
        // "ahead" of p1 along the direction, so t computes to -0.5. The TS
        // battery clamps t to 0 and RECOMPUTES s as p2's projection (-c/a =
        // 0.5), finding the GRAZE separation; keeping the stale s = 0 finds
        // ~5 and misses the crossing.
        let distance = segment_distance(
            SEG1.0,
            SEG1.1,
            Vec3::new(5.0, GRAZE, 0.0),
            Vec3::new(15.0, GRAZE, 0.0),
        );
        assert!(
            distance < WIRE_CROSS_TOLERANCE_MM,
            "a grazing parallel overlap IS detected: {distance}"
        );
    }

    #[test]
    fn segment_distance_recomputes_s_when_t_clamps_above_one() {
        // The antiparallel mirror: the second chord runs back from (11, GRAZE)
        // to (1, GRAZE), overlapping the first chord's span; t computes to
        // 1.1, so the TS battery clamps t to 1 and recomputes s as q2's
        // projection ((b - c)/a = 0.1), finding the GRAZE separation; the
        // stale s = 0 finds ~1 and misses it.
        let distance = segment_distance(
            SEG1.0,
            SEG1.1,
            Vec3::new(11.0, GRAZE, 0.0),
            Vec3::new(1.0, GRAZE, 0.0),
        );
        assert!(
            distance < WIRE_CROSS_TOLERANCE_MM,
            "a grazing antiparallel overlap IS detected: {distance}"
        );
    }

    #[test]
    fn segment_distance_keeps_transversal_and_apart_verdicts() {
        // A transversal crossing is detected with its unconstrained feet
        // interior (no clamp involved).
        let crossing = segment_distance(
            SEG1.0,
            SEG1.1,
            Vec3::new(5.0, 1.0, 0.0),
            Vec3::new(5.0, -1.0, 0.0),
        );
        assert!(crossing < WIRE_CROSS_TOLERANCE_MM, "a crossing IS detected: {crossing}");
        // An apart pair beyond the second chord's far end takes the same
        // t-above-one clamp WITHOUT becoming a crossing: the recomputed s is
        // 0 (q2 projects before the segment) and the distance stays ~5.
        let apart = segment_distance(
            SEG1.0,
            SEG1.1,
            Vec3::new(-15.0, GRAZE, 0.0),
            Vec3::new(-5.0, GRAZE, 0.0),
        );
        assert!(
            apart >= WIRE_CROSS_TOLERANCE_MM,
            "an apart pair is NOT a crossing: {apart}"
        );
    }
}
