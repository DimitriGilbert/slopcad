//! The contract's profile vocabulary (`ProfileSegmentInput`, canonical mm and
//! radians over the wire) parsed into SpringRep's
//! [`springrep::profile::Profile`]: closed loops of named segments, the first
//! loop the outer boundary and the rest holes. The parser runs the shared
//! structural battery BEFORE any geometry — the same checks the contract
//! documents (closure, per-segment non-degeneracy) — and builds every
//! segment kind exactly: lines, arcs and circles as SpringRep conics with the
//! identical parameterization, ellipse-family segments as SpringRep's
//! `Segment::Ellipse` (same parametric form — the full `ellipse` as two
//! conic half-arcs, SpringRep's single-segment loops being closed curves
//! only), and spline segments as exact
//! rational Bézier chains (the `control` flavor's polybezier controls
//! verbatim; the `interpolated` flavor's uniform Catmull-Rom through its
//! exact per-span Bézier equivalent). Segments are named `seg<i>` — `i` the
//! segment's 0-based index in the WHOLE profile (its loop's index plus the
//! running segment count of the loops before it; the contract carries no
//! names of its own), so a hole's segments never reuse the outer loop's
//! names — a multi-span build (a spline's Bézier chain, an ellipse's two
//! halves) shares its one contract segment's name — and every swept side
//! face takes its profile segment's name while
//! the caps are SpringRep's `start`/`end`.
//!
//! The module also carries the shared chord tessellation
//! ([`chord_vertex_count`]): the exact port of the contract's
//! `tessellateProfileLoop` count rule (arcs chorded at the shared 0.1 rad
//! deflection, ellipse-family segments at the turning-bounded parametric
//! step, splines flattened by the convex-hull bound), which the loft's
//! vertex-count compatibility rule is judged on.

use std::f64::consts::TAU;

use serde::Deserialize;
use springrep::math::Vec2;
use springrep::profile::{NamedSegment, Profile, Segment};

use crate::error::KernelError;

/// Endpoint closure tolerance (mm) for validating a loop as closed. The
/// contract publishes this battery at 1e-6 mm, but the wrapper runs it at
/// SpringRep's own `tol::LINEAR = 1e-7` (10× stricter) so a loop that would
/// only fail INSIDE the kernel — with SpringRep's wrong-layer closure error
/// instead of the wrapper's precise junction-gap message — is refused by the
/// battery first: gaps in (1e-7, 1e-6] never reach the kernel.
pub(crate) const PROFILE_CLOSURE_TOLERANCE_MM: f64 = 1e-7;

/// The largest ellipse-family aspect ratio `max(radiusX/radiusY,
/// radiusY/radiusX)` the battery accepts. On `wasm32-unknown-unknown`
/// `usize` is 32-bit, and `chord_points`' `TAU / step` divisions saturate the
/// `as usize` cast at `u32::MAX` for any ratio ≥ ~6.8e7, demanding ~68 GB of
/// tessellation work and trapping the worker; ratios past ~1e6 are already
/// meaningless against SpringRep's `tol::MODEL_SIZE = 1000 mm` context, so
/// the battery refuses them by name before any geometry.
pub(crate) const PROFILE_MAX_ASPECT_RATIO: f64 = 1e6;

/// The belt-and-suspenders ceiling on one ellipse-family segment's chord
/// divisions in [`chord_points`] — bounds the worst-case tessellation work
/// to ~16 MB / sub-second even if a future path bypasses the
/// [`PROFILE_MAX_ASPECT_RATIO`] battery. This only changes tessellation
/// fidelity above aspect ratio ~15,900 (62,832 · ratio > 1e6), far beyond
/// geometric usefulness.
const MAX_PROFILE_CHORD_DIVISIONS: usize = 1_000_000;

/// The shared angular deflection (rad) arcs and ellipse-family segments are
/// chorded at — the contract's `PROFILE_MAX_SEGMENT_ANGLE_RAD`.
pub(crate) const PROFILE_MAX_SEGMENT_ANGLE_RAD: f64 = 0.1;

/// Maximum chord deviation (mm) of a flattened spline profile segment — the
/// contract's `PROFILE_SPLINE_DEFLECTION_MM`.
const PROFILE_SPLINE_DEFLECTION_MM: f64 = 0.01;

/// Maximum de Casteljau subdivision depth per spline Bézier segment — the
/// contract's `PROFILE_SPLINE_MAX_DEPTH`.
const PROFILE_SPLINE_MAX_DEPTH: usize = 10;

/// One boundary segment of a profile loop over the wire: the contract's
/// `ProfileSegmentInput` with canonical numbers (millimetres, radians). An
/// unrecognized `kind` fails at the argument-shape layer
/// (`kernel/invalid-request`), before any semantic battery runs.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum SegmentArgs {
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
    Circle {
        center: [f64; 2],
        radius: f64,
    },
    #[serde(rename_all = "camelCase")]
    Ellipse {
        center: [f64; 2],
        radius_x: f64,
        radius_y: f64,
        rotation: f64,
    },
    #[serde(rename_all = "camelCase")]
    EllipticalArc {
        center: [f64; 2],
        radius_x: f64,
        radius_y: f64,
        rotation: f64,
        start_angle: f64,
        end_angle: f64,
    },
    Spline {
        flavor: String,
        points: Vec<[f64; 2]>,
    },
}

/// The profile carrier of every profile op over the wire: `loop` (the
/// contract's singular closed loop) or `loops` (first loop outer, the rest
/// holes — SpringRep's profile model). Exactly one of the two must be
/// present.
#[derive(Deserialize)]
pub(crate) struct ProfileArgs {
    #[serde(default, rename = "loop")]
    r#loop: Option<Vec<SegmentArgs>>,
    #[serde(default)]
    loops: Option<Vec<Vec<SegmentArgs>>>,
}

impl ProfileArgs {
    /// Parses the profile: validates the carrier shape, runs the structural
    /// battery on every loop, and builds the SpringRep profile (first loop
    /// outer, the rest holes; segments named `seg<i>`).
    pub(crate) fn parse(self) -> Result<Profile, KernelError> {
        let loops = match (self.r#loop, self.loops) {
            (Some(loop_), None) => vec![loop_],
            (None, Some(loops)) if !loops.is_empty() => loops,
            (None, Some(_)) | (Some(_), Some(_)) => {
                return Err(KernelError::new(
                    crate::error::codes::INVALID_REQUEST,
                    "malformed arguments: provide exactly one of \"loop\" (one closed loop) or \"loops\" (first outer, the rest holes) with at least one loop",
                ));
            }
            (None, None) => {
                return Err(KernelError::new(
                    crate::error::codes::INVALID_REQUEST,
                    "malformed arguments: the profile is missing (provide \"loop\" or \"loops\")",
                ));
            }
        };
        let mut built: Vec<Vec<NamedSegment>> = Vec::with_capacity(loops.len());
        let mut name_offset = 0;
        for (i, loop_) in loops.iter().enumerate() {
            built.push(parse_loop(loop_, name_offset).map_err(|error| {
                KernelError::invalid_input(format!("loop {}: {}", i + 1, error.message))
            })?);
            name_offset += loop_.len();
        }
        let outer = built.remove(0);
        let holes = built.into_iter().map(|segments| {
            springrep::profile::ProfileLoop { segments }
        });
        Ok(Profile::outline(outer).with_holes(holes))
    }
}

/// The polar point of a circle.
fn polar(center: Vec2, radius: f64, angle: f64) -> Vec2 {
    Vec2::new(center.x + radius * angle.cos(), center.y + radius * angle.sin())
}

/// The parametric point of an ellipse-family segment: the contract's
/// parameterization (`profileEllipsePoint`) verbatim — `rx·cos t` along the
/// major axis at `rotation`, `ry·sin t` across it.
fn ellipse_point(center: Vec2, rx: f64, ry: f64, rotation: f64, t: f64) -> Vec2 {
    let (s, c) = rotation.sin_cos();
    let u = rx * t.cos();
    let v = ry * t.sin();
    Vec2::new(center.x + c * u - s * v, center.y + s * u + c * v)
}

/// The point a segment starts at (its first on-curve point).
fn segment_start(segment: &SegmentArgs) -> Vec2 {
    match segment {
        SegmentArgs::Line { start, .. } => Vec2::new(start[0], start[1]),
        SegmentArgs::Arc { center, radius, start_angle, .. } => {
            polar(Vec2::new(center[0], center[1]), *radius, *start_angle)
        }
        SegmentArgs::Circle { center, radius } => {
            polar(Vec2::new(center[0], center[1]), *radius, 0.0)
        }
        SegmentArgs::Ellipse { center, radius_x, radius_y, rotation } => {
            ellipse_point(Vec2::new(center[0], center[1]), *radius_x, *radius_y, *rotation, 0.0)
        }
        SegmentArgs::EllipticalArc { center, radius_x, radius_y, rotation, start_angle, .. } => {
            ellipse_point(
                Vec2::new(center[0], center[1]),
                *radius_x,
                *radius_y,
                *rotation,
                *start_angle,
            )
        }
        SegmentArgs::Spline { points, .. } => {
            let first = points.first().copied().unwrap_or([0.0, 0.0]);
            Vec2::new(first[0], first[1])
        }
    }
}

/// The point a segment ends at (its last on-curve point).
fn segment_end(segment: &SegmentArgs) -> Vec2 {
    match segment {
        SegmentArgs::Line { end, .. } => Vec2::new(end[0], end[1]),
        SegmentArgs::Arc { center, radius, end_angle, .. } => {
            polar(Vec2::new(center[0], center[1]), *radius, *end_angle)
        }
        SegmentArgs::Circle { center, radius } => {
            polar(Vec2::new(center[0], center[1]), *radius, 0.0)
        }
        SegmentArgs::Ellipse { center, radius_x, radius_y, rotation } => {
            ellipse_point(Vec2::new(center[0], center[1]), *radius_x, *radius_y, *rotation, 0.0)
        }
        SegmentArgs::EllipticalArc { center, radius_x, radius_y, rotation, start_angle, end_angle } => {
            ellipse_point(
                Vec2::new(center[0], center[1]),
                *radius_x,
                *radius_y,
                *rotation,
                *start_angle + elliptical_arc_sweep(*start_angle, *end_angle),
            )
        }
        SegmentArgs::Spline { points, .. } => {
            let last = points.last().copied().unwrap_or([0.0, 0.0]);
            Vec2::new(last[0], last[1])
        }
    }
}

/// The CCW parametric sweep of an arc in `(0, 2π]`: `(end − start) mod 2π`,
/// never zero (the contract's `profileSegmentSweepRad`; the zero-sweep case
/// is rejected by the battery before this is used).
fn arc_ccw_sweep(start: f64, end: f64) -> f64 {
    let sweep = (end - start) % TAU;
    if sweep <= 0.0 {
        sweep + TAU
    } else {
        sweep
    }
}

/// The CCW PARAMETRIC sweep of an elliptical arc in `(0, 2π)` — the
/// contract's `profileEllipticalSweepRad` (a full ellipse must use an
/// `ellipse` segment, so the battery rejects the zero-sweep case).
fn elliptical_arc_sweep(start: f64, end: f64) -> f64 {
    arc_ccw_sweep(start, end)
}

/// One spline segment's cubic Bézier chain: the `control` flavor's points
/// ARE the polybezier controls (counts 4, 7, 10, …); the `interpolated`
/// flavor's points are uniform Catmull-Rom fit points converted per-span
/// (`b1 = Pᵢ + (Pᵢ₊₁ − Pᵢ₋₁)/6`, `b2 = Pᵢ₊₁ − (Pᵢ₊₂ − Pᵢ)/6`, clamped ends)
/// — the contract's published conversion, exact in SpringRep's rational
/// Bézier segments (weights all 1).
fn spline_chain(
    flavor: &str,
    points: &[[f64; 2]],
) -> Result<Vec<[Vec2; 4]>, KernelError> {
    let at = |index: usize| -> Vec2 {
        let clamped = index.min(points.len().saturating_sub(1));
        let point = points[clamped];
        Vec2::new(point[0], point[1])
    };
    if flavor == "control" {
        if points.len() < 4 || (points.len() - 1) % 3 != 0 {
            return Err(KernelError::invalid_input(
                "a control spline's point count must be 4, 7, 10, … (three new points per extra Bézier segment)",
            ));
        }
        let mut chain = Vec::new();
        let mut k = 0;
        while 3 * k + 3 < points.len() {
            let a = at(3 * k);
            let b = at(3 * k + 3);
            if a.x == b.x && a.y == b.y {
                return Err(KernelError::invalid_input(format!(
                    "Bézier segment {} has coincident endpoints",
                    k + 1
                )));
            }
            chain.push([at(3 * k), at(3 * k + 1), at(3 * k + 2), at(3 * k + 3)]);
            k += 1;
        }
        return Ok(chain);
    }
    if flavor == "interpolated" {
        if points.len() < 2 {
            return Err(KernelError::invalid_input(
                "an interpolated spline needs at least two fit points",
            ));
        }
        for i in 0..points.len() - 1 {
            let a = points[i];
            let b = points[i + 1];
            if a[0] == b[0] && a[1] == b[1] {
                return Err(KernelError::invalid_input(
                    "consecutive spline fit points must be distinct",
                ));
            }
        }
        let mut chain = Vec::new();
        for i in 0..points.len() - 1 {
            let p0 = at(i.saturating_sub(1));
            let p1 = at(i);
            let p2 = at(i + 1);
            let p3 = at(i + 2);
            chain.push([
                p1,
                Vec2::new(p1.x + (p2.x - p0.x) / 6.0, p1.y + (p2.y - p0.y) / 6.0),
                Vec2::new(p2.x - (p3.x - p1.x) / 6.0, p2.y - (p3.y - p1.y) / 6.0),
                p2,
            ]);
        }
        return Ok(chain);
    }
    Err(KernelError::invalid_input(format!(
        "a spline's flavor must be \"control\" or \"interpolated\", got \"{flavor}\""
    )))
}

/// Parses ONE closed loop into a single-loop profile — the loft sections'
/// carrier (the contract's sections each carry one loop, no holes).
pub(crate) fn parse_single_loop(loop_: &[SegmentArgs]) -> Result<Profile, KernelError> {
    Ok(Profile::outline(parse_loop(loop_, 0)?))
}

/// Validates one loop against the shared structural battery (the contract's
/// `profileLoopProblem` scope: an empty loop, non-finite coordinates, a
/// zero-length line, a non-positive radius, a zero-sweep arc, degenerate
/// ellipse semi-axes, a malformed spline, and endpoint gaps beyond the
/// closure tolerance, last-to-first included) and builds its named
/// SpringRep segments. Segment names are `seg<i>` with `i` the segment's
/// 0-based index in the WHOLE profile (the loop's index plus `name_offset`),
/// so a hole's segments never reuse the outer loop's names.
fn parse_loop(loop_: &[SegmentArgs], name_offset: usize) -> Result<Vec<NamedSegment>, KernelError> {
    if loop_.is_empty() {
        return Err(KernelError::invalid_input("the loop is empty"));
    }
    for segment in loop_ {
        validate_segment(segment)?;
    }
    for i in 0..loop_.len() {
        let current = segment_end(&loop_[i]);
        let next = segment_start(&loop_[(i + 1) % loop_.len()]);
        let gap = (current - next).norm();
        if !gap.is_finite() || gap > PROFILE_CLOSURE_TOLERANCE_MM {
            return Err(KernelError::invalid_input(format!(
                "the loop does not close (gap {gap} mm between consecutive segment endpoints)"
            )));
        }
    }
    let mut segments = Vec::with_capacity(loop_.len());
    for (i, segment) in loop_.iter().enumerate() {
        let name = format!("seg{}", name_offset + i);
        match segment {
            SegmentArgs::Line { start, end } => segments.push(NamedSegment::new(
                Segment::Line {
                    a: Vec2::new(start[0], start[1]),
                    b: Vec2::new(end[0], end[1]),
                },
                name,
            )),
            SegmentArgs::Arc { center, radius, start_angle, end_angle } => {
                // The CCW canonical form: SpringRep's signed arc sweeps the
                // identical geometry forward from `start`.
                segments.push(NamedSegment::new(
                    Segment::Arc {
                        center: Vec2::new(center[0], center[1]),
                        radius: *radius,
                        start: *start_angle,
                        sweep: arc_ccw_sweep(*start_angle, *end_angle),
                    },
                    name,
                ))
            }
            SegmentArgs::Circle { center, radius } => segments.push(NamedSegment::new(
                Segment::Circle {
                    center: Vec2::new(center[0], center[1]),
                    radius: *radius,
                    ccw: true,
                },
                name,
            )),
            SegmentArgs::Ellipse { center, radius_x, radius_y, rotation } => {
                // SpringRep's structural rule demands a single-segment loop
                // be a CLOSED curve (`circle` or a periodic spline), so the
                // contract's full ellipse carries as two conic half-arcs
                // sharing the one segment's name — the identical parametric
                // curve, closing exactly at the shared π point.
                for (start, sweep) in
                    [(0.0, std::f64::consts::PI), (std::f64::consts::PI, std::f64::consts::PI)]
                {
                    segments.push(NamedSegment::new(
                        Segment::Ellipse {
                            center: Vec2::new(center[0], center[1]),
                            rotation: *rotation,
                            major: *radius_x,
                            minor: *radius_y,
                            start,
                            sweep,
                        },
                        name.clone(),
                    ));
                }
            }
            SegmentArgs::EllipticalArc { center, radius_x, radius_y, rotation, start_angle, end_angle } => {
                segments.push(NamedSegment::new(
                    Segment::Ellipse {
                        center: Vec2::new(center[0], center[1]),
                        rotation: *rotation,
                        major: *radius_x,
                        minor: *radius_y,
                        start: *start_angle,
                        sweep: elliptical_arc_sweep(*start_angle, *end_angle),
                    },
                    name,
                ))
            }
            SegmentArgs::Spline { flavor, points } => {
                for control in spline_chain(flavor, points)? {
                    segments.push(NamedSegment::new(
                        Segment::Bezier {
                            ctrl: control.to_vec(),
                            weights: vec![1.0; 4],
                        },
                        name.clone(),
                    ));
                }
            }
        }
    }
    Ok(segments)
}

/// One segment's share of the structural battery.
fn validate_segment(segment: &SegmentArgs) -> Result<(), KernelError> {
    match segment {
        SegmentArgs::Line { start, end } => {
            let length = ((end[0] - start[0]).powi(2) + (end[1] - start[1]).powi(2)).sqrt();
            if !length.is_finite() || length <= PROFILE_CLOSURE_TOLERANCE_MM {
                return Err(KernelError::invalid_input(
                    "a line segment has zero (or non-finite) length",
                ));
            }
            Ok(())
        }
        SegmentArgs::Arc { center, radius, start_angle, end_angle } => {
            if !radius.is_finite() || *radius <= 0.0 {
                return Err(KernelError::invalid_input(
                    "a circular segment has a non-positive (or non-finite) radius",
                ));
            }
            if !center[0].is_finite() || !center[1].is_finite() {
                return Err(KernelError::invalid_input(
                    "a circular segment has a non-finite center",
                ));
            }
            if !start_angle.is_finite() || !end_angle.is_finite() {
                return Err(KernelError::invalid_input("an arc has non-finite angles"));
            }
            // `(end − start) mod 2π` maps every value into (0, 2π] except
            // the exact whole turns (0, ±2π, …), which stay zero — the
            // contract rejects those (a full circle must use a `circle`
            // segment).
            if (end_angle - start_angle) % TAU == 0.0 {
                return Err(KernelError::invalid_input(
                    "an arc sweeps a zero angle (a full circle must use a circle segment)",
                ));
            }
            Ok(())
        }
        SegmentArgs::Circle { center, radius } => {
            if !radius.is_finite() || *radius <= 0.0 {
                return Err(KernelError::invalid_input(
                    "a circular segment has a non-positive (or non-finite) radius",
                ));
            }
            if !center[0].is_finite() || !center[1].is_finite() {
                return Err(KernelError::invalid_input(
                    "a circular segment has a non-finite center",
                ));
            }
            Ok(())
        }
        SegmentArgs::Ellipse { center, radius_x, radius_y, rotation }
        | SegmentArgs::EllipticalArc { center, radius_x, radius_y, rotation, .. } => {
            if !radius_x.is_finite() || !radius_y.is_finite() || *radius_x <= 0.0 || *radius_y <= 0.0 {
                return Err(KernelError::invalid_input(
                    "an ellipse-family segment has a non-positive (or non-finite) semi-axis",
                ));
            }
            // The aspect-ratio ceiling: both directions are computed and the
            // larger judged, so it does not matter which semi-axis is the
            // major one (an extreme ratio can also overflow the division to
            // a non-finite value — refused the same way).
            let ratio = (radius_x / radius_y).max(radius_y / radius_x);
            if !ratio.is_finite() || ratio > PROFILE_MAX_ASPECT_RATIO {
                return Err(KernelError::invalid_input(format!(
                    "an ellipse-family segment's aspect ratio {ratio} exceeds the ceiling PROFILE_MAX_ASPECT_RATIO = {PROFILE_MAX_ASPECT_RATIO} (max(radiusX/radiusY, radiusY/radiusX); on wasm32 the chord divisions of a larger ratio saturate the usize cast and demand ~68 GB)"
                )));
            }
            if !center[0].is_finite() || !center[1].is_finite() {
                return Err(KernelError::invalid_input(
                    "an ellipse-family segment has a non-finite center",
                ));
            }
            if !rotation.is_finite() {
                return Err(KernelError::invalid_input(
                    "an ellipse-family segment has a non-finite rotation",
                ));
            }
            if let SegmentArgs::EllipticalArc { start_angle, end_angle, .. } = segment {
                if !start_angle.is_finite() || !end_angle.is_finite() {
                    return Err(KernelError::invalid_input("an elliptical arc has non-finite angles"));
                }
                if (end_angle - start_angle) % TAU == 0.0 {
                    return Err(KernelError::invalid_input(
                        "an elliptical arc sweeps a zero parametric angle (a full ellipse must use an ellipse segment)",
                    ));
                }
            }
            Ok(())
        }
        SegmentArgs::Spline { flavor, points } => {
            for point in points {
                if !point[0].is_finite() || !point[1].is_finite() {
                    return Err(KernelError::invalid_input(
                        "a spline point has non-finite coordinates",
                    ));
                }
            }
            spline_chain(flavor, points).map(|_| ())
        }
    }
}

/// The loop's chord polygon at the shared deflection — the exact port of the
/// contract's `tessellateProfileLoop` (consecutive duplicates within 1e-12
/// collapse; the closure duplicate within 1e-9 drops). The loft's
/// vertex-count compatibility rule judges these counts. A malformed spline
/// is a structured error, never a silently skipped segment: the loft battery
/// validates every member loop first, so in practice the error is
/// unreachable-by-construction there, but the tessellation stays total.
pub(crate) fn chord_points(loop_: &[SegmentArgs]) -> Result<Vec<Vec2>, KernelError> {
    let mut points: Vec<Vec2> = Vec::new();
    let push = |point: Vec2, points: &mut Vec<Vec2>| {
        if let Some(last) = points.last() {
            if (last.x - point.x).hypot(last.y - point.y) <= 1e-12 {
                return;
            }
        }
        points.push(point);
    };
    for segment in loop_ {
        match segment {
            SegmentArgs::Line { start, end } => {
                push(Vec2::new(start[0], start[1]), &mut points);
                push(Vec2::new(end[0], end[1]), &mut points);
            }
            SegmentArgs::Spline { flavor, points: fit } => {
                let chain = spline_chain(flavor, fit)?;
                let mut flattened = Vec::new();
                for control in &chain {
                    flatten_bezier(control, 0, &mut flattened);
                }
                if let Some(last) = chain.last() {
                    flattened.push(last[3]);
                }
                for point in flattened {
                    push(point, &mut points);
                }
            }
            SegmentArgs::Ellipse { center, radius_x, radius_y, rotation } => {
                let ratio = (radius_x / radius_y).max(radius_y / radius_x);
                let step = PROFILE_MAX_SEGMENT_ANGLE_RAD / ratio;
                let divisions = (((TAU / step).ceil()).max(1.0) as usize)
                    .min(MAX_PROFILE_CHORD_DIVISIONS);
                for i in 0..=divisions {
                    let t = TAU * i as f64 / divisions as f64;
                    push(
                        ellipse_point(
                            Vec2::new(center[0], center[1]),
                            *radius_x,
                            *radius_y,
                            *rotation,
                            t,
                        ),
                        &mut points,
                    );
                }
            }
            SegmentArgs::EllipticalArc { center, radius_x, radius_y, rotation, start_angle, end_angle } => {
                let sweep = elliptical_arc_sweep(*start_angle, *end_angle);
                let ratio = (radius_x / radius_y).max(radius_y / radius_x);
                let step = PROFILE_MAX_SEGMENT_ANGLE_RAD / ratio;
                let divisions = (((sweep / step).ceil()).max(1.0) as usize)
                    .min(MAX_PROFILE_CHORD_DIVISIONS);
                for i in 0..=divisions {
                    let t = *start_angle + sweep * i as f64 / divisions as f64;
                    push(
                        ellipse_point(
                            Vec2::new(center[0], center[1]),
                            *radius_x,
                            *radius_y,
                            *rotation,
                            t,
                        ),
                        &mut points,
                    );
                }
            }
            SegmentArgs::Arc { center, radius, start_angle, end_angle } => {
                let sweep = arc_ccw_sweep(*start_angle, *end_angle);
                let divisions = ((sweep / PROFILE_MAX_SEGMENT_ANGLE_RAD).ceil()).max(1.0) as usize;
                for i in 0..divisions {
                    let angle = *start_angle + sweep * i as f64 / divisions as f64;
                    push(
                        polar(Vec2::new(center[0], center[1]), *radius, angle),
                        &mut points,
                    );
                }
                push(
                    polar(Vec2::new(center[0], center[1]), *radius, *start_angle + sweep),
                    &mut points,
                );
            }
            SegmentArgs::Circle { center, radius } => {
                let divisions = ((TAU / PROFILE_MAX_SEGMENT_ANGLE_RAD).ceil()).max(1.0) as usize;
                for i in 0..divisions {
                    let angle = TAU * i as f64 / divisions as f64;
                    push(
                        polar(Vec2::new(center[0], center[1]), *radius, angle),
                        &mut points,
                    );
                }
            }
        }
    }
    if points.len() > 1 {
        let first = points[0];
        if let Some(last) = points.last() {
            if (first.x - last.x).hypot(first.y - last.y) <= 1e-9 {
                points.pop();
            }
        }
    }
    Ok(points)
}

/// The loop's chord polygon vertex count — the loft's compatibility number.
pub(crate) fn chord_vertex_count(loop_: &[SegmentArgs]) -> Result<usize, KernelError> {
    Ok(chord_points(loop_)?.len())
}

/// De Casteljau subdivision until both interior controls sit within
/// [`PROFILE_SPLINE_DEFLECTION_MM`] of the chord (the convex-hull bound puts
/// the whole sub-curve within it) or the depth cap — the contract's
/// `tessellateSplineSegment` flattening, vertices on the true curve.
fn flatten_bezier(control: &[Vec2; 4], depth: usize, out: &mut Vec<Vec2>) {
    let distance_from_line = |point: Vec2, a: Vec2, b: Vec2| -> f64 {
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let length = dx.hypot(dy);
        if length == 0.0 {
            return (point.x - a.x).hypot(point.y - a.y);
        }
        ((point.x - a.x) * dy - (point.y - a.y) * dx).abs() / length
    };
    let flat = depth >= PROFILE_SPLINE_MAX_DEPTH
        || (distance_from_line(control[1], control[0], control[3]) <= PROFILE_SPLINE_DEFLECTION_MM
            && distance_from_line(control[2], control[0], control[3]) <= PROFILE_SPLINE_DEFLECTION_MM);
    if flat {
        out.push(control[0]);
        return;
    }
    let mid = |a: Vec2, b: Vec2| Vec2::new((a.x + b.x) / 2.0, (a.y + b.y) / 2.0);
    let p01 = mid(control[0], control[1]);
    let p12 = mid(control[1], control[2]);
    let p23 = mid(control[2], control[3]);
    let p012 = mid(p01, p12);
    let p123 = mid(p12, p23);
    let p0123 = mid(p012, p123);
    flatten_bezier(&[control[0], p01, p012, p0123], depth + 1, out);
    flatten_bezier(&[p0123, p123, p23, control[3]], depth + 1, out);
}

#[cfg(test)]
mod tests {
    //! The built shapes for the segment kinds the protocol tests only touch
    //! through volumes: the ellipse family, the elliptical arc, and both
    //! spline flavors — plus the chord tessellation counts the loft's
    //! compatibility rule judges, and the totality of the tessellation
    //! against a malformed spline.

    use serde_json::{Value, json};

    use super::*;

    /// Deserializes one loop's segment arguments over the wire.
    fn segments(value: Value) -> Vec<SegmentArgs> {
        serde_json::from_value(value).expect("segment arguments deserialize")
    }

    /// Parses one `loop`-carried profile argument shape.
    fn profile(value: Value) -> Profile {
        serde_json::from_value::<ProfileArgs>(value)
            .expect("profile arguments deserialize")
            .parse()
            .expect("the profile parses")
    }

    /// A loop's segment names in build order (a spline's Bézier chain
    /// repeats its one contract segment's name per span).
    fn names(profile: &Profile) -> Vec<String> {
        profile.loops[0]
            .segments
            .iter()
            .map(|segment| segment.label())
            .collect()
    }

    #[test]
    fn ellipse_loop_builds_two_conic_halves() {
        // SpringRep's single-segment loops must be closed curves (circle or
        // periodic spline), so the full ellipse carries as two half-arcs
        // sharing the one segment name, meeting exactly at the π point.
        let profile = profile(json!({
            "loop": [{ "kind": "ellipse", "center": [0, 0], "radiusX": 3, "radiusY": 2, "rotation": 0 }],
        }));
        assert_eq!(names(&profile), vec!["seg0", "seg0"]);
        let segments = &profile.loops[0].segments;
        assert_eq!(segments.len(), 2);
        let expected = [(0.0, std::f64::consts::PI), (std::f64::consts::PI, std::f64::consts::PI)];
        for (segment, (start, sweep)) in segments.iter().zip(expected.iter()) {
            match &segment.segment {
                Segment::Ellipse { center, rotation, major, minor, start: s, sweep: w } => {
                    assert_eq!((center.x, center.y), (0.0, 0.0));
                    assert_eq!(*rotation, 0.0);
                    assert_eq!(*major, 3.0);
                    assert_eq!(*minor, 2.0);
                    assert_eq!(s, start);
                    assert_eq!(w, sweep);
                }
                other => panic!("an ellipse builds conic arcs, got {other:?}"),
            }
        }
    }

    #[test]
    fn elliptical_arc_loop_carries_the_parametric_sweep() {
        // Half ellipse (parametric 0..π over the top) closed by the diameter
        // line: the SpringRep conic keeps the start and the CCW sweep.
        let profile = profile(json!({
            "loop": [
                { "kind": "ellipticalArc", "center": [0, 0], "radiusX": 4, "radiusY": 2, "rotation": 0, "startAngle": 0, "endAngle": std::f64::consts::PI },
                { "kind": "line", "start": [-4, 0], "end": [4, 0] },
            ],
        }));
        assert_eq!(names(&profile), vec!["seg0", "seg1"]);
        let segment = &profile.loops[0].segments[0].segment;
        match segment {
            Segment::Ellipse { major, minor, start, sweep, .. } => {
                assert_eq!(*major, 4.0);
                assert_eq!(*minor, 2.0);
                assert_eq!(*start, 0.0);
                assert_eq!(*sweep, std::f64::consts::PI);
            }
            other => panic!("an elliptical arc builds a conic arc, got {other:?}"),
        }
    }

    #[test]
    fn control_spline_becomes_verbatim_rational_beziers() {
        // The loop runs CCW: the bottom line first, then the bulge spline
        // traversed back. The polybezier controls go through verbatim.
        let profile = profile(json!({
            "loop": [
                { "kind": "line", "start": [0, 0], "end": [4, 0] },
                { "kind": "spline", "flavor": "control", "points": [[4, 0], [3, 6], [1, 6], [0, 0]] },
            ],
        }));
        assert_eq!(names(&profile), vec!["seg0", "seg1"]);
        let segments = &profile.loops[0].segments;
        assert_eq!(segments.len(), 2, "one cubic, not a chain");
        match &segments[1].segment {
            Segment::Bezier { ctrl, weights } => {
                let expected = [
                    Vec2::new(4.0, 0.0),
                    Vec2::new(3.0, 6.0),
                    Vec2::new(1.0, 6.0),
                    Vec2::new(0.0, 0.0),
                ];
                assert_eq!(ctrl, &expected);
                assert_eq!(weights, &vec![1.0; 4]);
            }
            other => panic!("a control spline builds rational Béziers, got {other:?}"),
        }
    }

    #[test]
    fn interpolated_spline_spans_get_the_catmull_rom_controls() {
        // Three fit points → two spans, both sharing the one segment name;
        // the controls are the published conversion, clamped ends included
        // (span 0's p0 clamps to the first fit point, span 1's p3 to the
        // last).
        let profile = profile(json!({
            "loop": [
                { "kind": "line", "start": [0, 0], "end": [4, 0] },
                { "kind": "spline", "flavor": "interpolated", "points": [[4, 0], [2, 3], [0, 0]] },
            ],
        }));
        assert_eq!(names(&profile), vec!["seg0", "seg1", "seg1"]);
        let segments = &profile.loops[0].segments;
        assert_eq!(segments.len(), 3, "two spans plus the line");
        let expected: Vec<[Vec2; 4]> = vec![
            [
                Vec2::new(4.0, 0.0),
                Vec2::new(4.0 + (2.0 - 4.0) / 6.0, 0.0 + (3.0 - 0.0) / 6.0),
                Vec2::new(2.0 - (0.0 - 4.0) / 6.0, 3.0 - (0.0 - 0.0) / 6.0),
                Vec2::new(2.0, 3.0),
            ],
            [
                Vec2::new(2.0, 3.0),
                Vec2::new(2.0 + (0.0 - 4.0) / 6.0, 3.0 + (0.0 - 0.0) / 6.0),
                Vec2::new(0.0 - (0.0 - 2.0) / 6.0, 0.0 - (0.0 - 3.0) / 6.0),
                Vec2::new(0.0, 0.0),
            ],
        ];
        for (i, segment) in segments[1..].iter().enumerate() {
            match &segment.segment {
                Segment::Bezier { ctrl, weights } => {
                    let span = &expected[i];
                    assert_eq!(weights, &vec![1.0; 4]);
                    for (point, want) in ctrl.iter().zip(span.iter()) {
                        assert_eq!((point.x, point.y), (want.x, want.y));
                    }
                }
                other => panic!("a span builds a Bézier, got {other:?}"),
            }
        }
    }

    #[test]
    fn spline_battery_rejects_malformed_shapes() {
        let short_control = segments(json!([
            { "kind": "spline", "flavor": "control", "points": [[0, 0], [1, 1], [2, 2]] },
        ]));
        assert!(chord_points(&short_control).is_err(), "a control count of 3 is malformed");

        let lone_fit = segments(json!([
            { "kind": "spline", "flavor": "interpolated", "points": [[0, 0]] },
        ]));
        assert!(chord_points(&lone_fit).is_err(), "one fit point is malformed");

        let unknown_flavor = segments(json!([
            { "kind": "spline", "flavor": "catmull", "points": [[0, 0], [1, 1]] },
        ]));
        assert!(chord_points(&unknown_flavor).is_err(), "an unknown flavor is malformed");

        let coincident = segments(json!([
            { "kind": "spline", "flavor": "interpolated", "points": [[0, 0], [0, 0]] },
        ]));
        assert!(chord_points(&coincident).is_err(), "coincident fit points are malformed");
    }

    #[test]
    fn chord_counts_follow_the_shared_deflection() {
        // Full ellipses chord at the turning-bounded parametric step
        // 0.1/max(rx/ry, ry/rx): ratio 2 → ceil(2π/0.05) = 126, ratio 1.5 →
        // 95, ratio 1 (the circle) → ceil(2π/0.1) = 63; a half arc carries
        // half the full-ellipse count.
        let wide = segments(json!([
            { "kind": "ellipse", "center": [0, 0], "radiusX": 4, "radiusY": 2, "rotation": 0 },
        ]));
        assert_eq!(chord_vertex_count(&wide).expect("tessellates"), 126);
        let round = segments(json!([
            { "kind": "circle", "center": [0, 0], "radius": 2 },
        ]));
        assert_eq!(chord_vertex_count(&round).expect("tessellates"), 63);
        let narrow = segments(json!([
            { "kind": "ellipse", "center": [0, 0], "radiusX": 3, "radiusY": 2, "rotation": 0 },
        ]));
        assert_eq!(chord_vertex_count(&narrow).expect("tessellates"), 95);
        let half = segments(json!([
            { "kind": "ellipticalArc", "center": [0, 0], "radiusX": 4, "radiusY": 2, "rotation": 0, "startAngle": 0, "endAngle": std::f64::consts::PI },
        ]));
        // An open arc keeps both of its 63-chord endpoints: 64 vertices, no
        // closure duplicate to drop.
        assert_eq!(chord_vertex_count(&half).expect("tessellates"), 64);
    }

    #[test]
    fn chord_points_propagates_the_spline_error() {
        // The tessellation port is total: a malformed spline is a structured
        // error, never a silently skipped segment.
        let malformed = segments(json!([
            { "kind": "line", "start": [0, 0], "end": [4, 0] },
            { "kind": "spline", "flavor": "control", "points": [[4, 0], [3, 6]] },
        ]));
        let error = chord_points(&malformed).expect_err("the malformed spline errors");
        assert_eq!(
            error.code,
            crate::error::codes::INVALID_INPUT,
            "structured, not skipped: {error:?}"
        );
    }

    #[test]
    fn extreme_ellipse_aspect_ratios_refuse_by_name() {
        // radiusX 100 over radiusY 1e-6 is a ratio of exactly 1e8: the
        // battery refuses it (and every ratio past the 1e6 ceiling) with the
        // ratio and the ceiling in the message, before any geometry.
        let extreme = segments(json!([
            { "kind": "ellipse", "center": [0, 0], "radiusX": 100, "radiusY": 1e-6, "rotation": 0 },
        ]));
        let error = validate_segment(&extreme[0]).expect_err("a ratio of 1e8 refuses");
        assert_eq!(error.code, crate::error::codes::INVALID_INPUT, "{error:?}");
        assert!(
            error.message.contains("aspect ratio") && error.message.contains("100000000"),
            "the message names the aspect ratio: {error:?}"
        );
        assert!(
            error.message.contains("1000000"),
            "the message names the ceiling: {error:?}"
        );
        let over = segments(json!([
            { "kind": "ellipticalArc", "center": [0, 0], "radiusX": 1.000001, "radiusY": 1e-6, "rotation": 0, "startAngle": 0, "endAngle": std::f64::consts::FRAC_PI_2 },
        ]));
        assert!(
            validate_segment(&over[0]).is_err(),
            "a ratio just above the ceiling refuses"
        );

        // A 1e2 ratio is ordinary geometry and passes the battery untouched.
        let ordinary = segments(json!([
            { "kind": "ellipse", "center": [0, 0], "radiusX": 100, "radiusY": 1, "rotation": 0 },
        ]));
        validate_segment(&ordinary[0]).expect("a ratio of 1e2 is accepted");

        // A ratio AT the ceiling is still accepted by the battery; the
        // tessellation's belt-and-suspenders bound then clamps its divisions.
        let at_ceiling = segments(json!([
            { "kind": "ellipse", "center": [0, 0], "radiusX": 1, "radiusY": 1e-6, "rotation": 0 },
        ]));
        validate_segment(&at_ceiling[0]).expect("a ratio of exactly 1e6 is accepted");
        let count = chord_vertex_count(&at_ceiling).expect("the loop tessellates");
        assert!(
            count <= MAX_PROFILE_CHORD_DIVISIONS,
            "divisions are clamped at the work bound: {count}"
        );
    }

    #[test]
    fn a_junction_gap_past_the_kernel_linear_tolerance_refuses_at_the_battery() {
        // A gap of 5e-7 mm sits between the contract's published 1e-6 battery
        // tolerance and SpringRep's own tol::LINEAR = 1e-7: the wrapper's
        // battery (aligned to the kernel tolerance) refuses it with the
        // precise gap in the message, where it previously slipped through
        // and died inside SpringRep with the wrong layer's closure error.
        let gapped: Result<Profile, KernelError> =
            serde_json::from_value::<ProfileArgs>(json!({
                "loop": [
                    { "kind": "line", "start": [0, 0], "end": [10, 0] },
                    { "kind": "line", "start": [10.0000005, 0], "end": [0, 0] },
                ],
            }))
            .expect("the arguments deserialize")
            .parse();
        let error = gapped.expect_err("the 5e-7 gap refuses");
        assert_eq!(error.code, crate::error::codes::INVALID_INPUT, "{error:?}");
        assert!(
            error.message.contains("does not close") && error.message.contains("0.0000005"),
            "the message quotes the gap: {error:?}"
        );
    }
}
