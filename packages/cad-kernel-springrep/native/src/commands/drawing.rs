//! The drawing family: `draw.hiddenLines` — the contract's base drawing
//! view (exact hidden-line removal) over SpringRep's own
//! `draw::hidden_lines`. One orthographic projection of one solid onto the
//! plane perpendicular to the eye, answered as visible and hidden edge
//! chains in VIEW-PLANE model millimetres plus the geometry's bounds — the
//! wire shape the TS adapter wraps in the `fidelity: "hlr-exact"` marker
//! (the marker is the adapter's contract-level job, not this op's).
//!
//! ## The direction mapping (why the call negates the eye)
//!
//! SpringRep's `draw::hidden_lines` takes the sight DIRECTION: its doc
//! reads "the drawing of `b` looking along `direction`", and its visibility
//! test casts the occlusion ray along `-direction`, commented "the ray
//! toward the viewer" — so the viewer sits on the NEGATIVE `direction`
//! side and the line of sight travels along `+direction`. The contract's
//! `eye` is the opposite vector: "the unit vector from the body toward the
//! viewer". The wrapper therefore calls the kernel with `-eye`.
//!
//! ## The sheet frame (the contract's `viewBasis`)
//!
//! The projected coordinates follow the contract's published derivation
//! (`cad-core`'s `viewBasis`): the eye is normalized; the up hint is
//! normalized, purified onto the view plane by one Gram-Schmidt step
//! (`up − (up·ê)ê`, renormalized), and the sheet-right axis is
//! `right = up × ê`. A chain point's sheet coordinates are
//! `(p·right, p·up)` in model millimetres — the same projection the OCCT
//! adapter's projector frame produces. An ABSENT up hint derives one
//! deterministically with SpringRep's own `any_perpendicular` convention
//! (cross the eye with the x axis, or the y axis when the eye's x
//! component is already large), which for the canonical axis-aligned eyes
//! reproduces the contract's canonical up hints exactly (top +z eye → +y,
//! front −y eye → +z, right +x eye → +z); the derived hint then runs the
//! same purification as a provided one.

use serde::Deserialize;
use serde_json::{Value, json};
use springrep::math::{Point3, Vec3};

use crate::arena::Arena;
use crate::error::KernelError;
use crate::protocol::parse_args;

/// The up-parallel rejection tolerance: an up hint whose dot with the unit
/// eye exceeds `1 − 1e-9` (normalized either way) is parallel to it and
/// carries no view plane — the OCCT adapter's documented threshold.
const UP_PARALLEL_EPSILON: f64 = 1e-9;

/// The default stroke-sampling deflection, in millimetres: SpringRep walks
/// every stroke (an exact edge or a curved face's silhouette outline) with
/// chords whose mid and quarter points stay within half of it of the exact
/// curve. Exact lines sample at their minimum station count regardless, so
/// a plain prism draws exact vertices either way; the tolerance only
/// tightens the walk of curved geometry.
const DEFAULT_TOLERANCE: f64 = 1e-3;

/// The smallest sampling tolerance (mm) the wrapper accepts: SpringRep's
/// stroke walk samples scale as 1/tolerance with no internal floor, so a
/// degenerate tolerance would spend unbounded work walking one stroke
/// (the same 1/deflection arithmetic the tessellate floors guard against).
const MIN_HIDDENLINE_TOLERANCE_MM: f64 = 1e-4;

/// One chain point's sheet coordinates: `(u, v) = (p·right, p·up)`, model
/// millimetres on the view plane.
type SheetPoint = [f64; 2];

/// `draw.hiddenLines`'s input: the target solid, the contract's eye
/// direction (body→viewer, any non-zero finite vector, normalized here),
/// the optional up hint (any non-zero finite vector, not parallel to the
/// eye; derived when absent), and the optional sampling tolerance in mm.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HiddenLinesArgs {
    solid: u32,
    eye: [f64; 3],
    up: Option<[f64; 3]>,
    tolerance: Option<f64>,
}

/// The contract's up purification: one Gram-Schmidt step of `up` against
/// the unit eye, renormalized — or the structured refusal when the hint is
/// parallel to the eye (no view plane exists).
fn purified_up(eye: Vec3, up: Vec3) -> Result<Vec3, KernelError> {
    let along = up.dot(eye);
    if along.abs() > 1.0 - UP_PARALLEL_EPSILON {
        return Err(KernelError::invalid_input(
            "draw.hiddenLines rejected an up hint parallel to the eye direction (no view plane)",
        ));
    }
    (up - eye * along)
        .unit()
        .ok_or_else(|| KernelError::invalid_input("the purified up hint degenerated to zero length"))
}

/// Projects SpringRep's in-space polylines onto the view plane. The
/// projection of an exact straight segment is the segment between the
/// projected endpoints, so keeping SpringRep's own vertices is exact — no
/// resampling, no merging, no smoothing.
fn project(polylines: &[Vec<Point3>], right: Vec3, up: Vec3) -> Vec<Vec<SheetPoint>> {
    polylines
        .iter()
        .map(|line| line.iter().map(|p| [p.dot(right), p.dot(up)]).collect())
        .collect()
}

/// The deterministic chain order: SpringRep's own output order is its
/// stroke walk (already deterministic per stored body), but the
/// serialization pins it the way the OCCT adapter does — sort by
/// first-point coordinates, then chain length, so the same solid and view
/// always serialize to identical bytes regardless of internal iteration
/// details. SpringRep's polylines are never empty (each carries its run's
/// two endpoints at least), so a chain without a first point sorts last by
/// construction.
fn sorted(chains: &mut [Vec<SheetPoint>]) {
    let compare_first = |a: &SheetPoint, b: &SheetPoint| {
        a[0]
            .total_cmp(&b[0])
            .then_with(|| a[1].total_cmp(&b[1]))
    };
    chains.sort_by(|a, b| match (a.first(), b.first()) {
        (Some(first_a), Some(first_b)) => {
            compare_first(first_a, first_b).then_with(|| a.len().cmp(&b.len()))
        }
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => std::cmp::Ordering::Equal,
    });
}

/// Serializes one chain set.
fn serialized(chains: &[Vec<SheetPoint>]) -> Vec<Value> {
    chains
        .iter()
        .map(|chain| json!(chain.iter().map(|point| [point[0], point[1]]).collect::<Vec<_>>()))
        .collect()
}

pub fn hidden_lines(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: HiddenLinesArgs = parse_args(args)?;
    let eye = super::normalized_direction("eye", &args.eye)?;
    let up = match args.up {
        Some(hint) => purified_up(eye, super::normalized_direction("up", &hint)?)?,
        // Absent: SpringRep's own deterministic perpendicular for the eye,
        // purified like a provided hint (the module doc's derivation).
        None => purified_up(eye, eye.any_perpendicular())?,
    };
    let tolerance = match args.tolerance {
        Some(value) => {
            let value = super::finite("tolerance", value)?;
            if value <= 0.0 {
                return Err(KernelError::invalid_input(format!(
                    "tolerance must be a strictly positive length, got {value}"
                )));
            }
            if value < MIN_HIDDENLINE_TOLERANCE_MM {
                return Err(KernelError::invalid_input(format!(
                    "tolerance {value} mm is below the floor MIN_HIDDENLINE_TOLERANCE_MM = {MIN_HIDDENLINE_TOLERANCE_MM} (stroke sampling grows as 1/tolerance with no internal floor)"
                )));
            }
            value
        }
        None => DEFAULT_TOLERANCE,
    };
    let brep = arena.get(args.solid)?;
    // A sheet (faces in no solid) has no hidden-line picture — SpringRep's
    // `hidden_lines` would silently answer an empty drawing for it. The
    // honest answer declines: the contract's drawingView projects a SOLID.
    if brep.face_count() > 0 && brep.solid_ids().next().is_none() {
        return Err(KernelError::invalid_input(
            "draw.hiddenLines needs a solid: the handle holds an open sheet (faces in no solid), which carries no hidden-line picture",
        ));
    }
    // The sight direction runs OPPOSITE the contract's eye (module doc):
    // SpringRep looks ALONG `direction`, the viewer standing on its
    // negative side, while `eye` points from the body toward the viewer.
    let drawing = springrep::draw::hidden_lines(brep, -eye, tolerance)?;
    // The contract's viewBasis: right = up × ê (both unit), so the sheet
    // coordinates (p·right, p·up) are the view-plane model millimetres the
    // OCCT adapter's projector frame answers.
    let right = up.cross(eye);
    let mut visible = project(&drawing.visible, right, up);
    let mut hidden = project(&drawing.hidden, right, up);
    // The bounds over every chain of both sets; a drawing with no strokes
    // (the empty solid) has none, and bounds are `null` rather than a
    // degenerate box of infinities crossing the wire.
    let mut bounds: Option<((f64, f64), (f64, f64))> = None;
    for set in [&visible, &hidden] {
        for chain in set.iter().flatten() {
            let (u, v) = (chain[0], chain[1]);
            bounds = Some(match bounds {
                None => ((u, v), (u, v)),
                Some(((min_u, min_v), (max_u, max_v))) => {
                    ((min_u.min(u), min_v.min(v)), (max_u.max(u), max_v.max(v)))
                }
            });
        }
    }
    sorted(&mut visible);
    sorted(&mut hidden);
    Ok(json!({
        "visible": serialized(&visible),
        "hidden": serialized(&hidden),
        "bounds": bounds.map(|((min_u, min_v), (max_u, max_v))| {
            json!({ "min2": [min_u, min_v], "max2": [max_u, max_v] })
        }),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::codes;

    /// The sheet-frame algebra behind the op: purify the hint, cross for
    /// right, and the projected axes are the contract's — pinned at the
    /// unit level because the wire answers chains, not axes.
    #[test]
    fn the_sheet_frame_purifies_up_and_crosses_right() {
        let eye = Vec3::X;
        // A 45° hint purifies to pure z against the +x eye.
        let hint = Vec3::new(1.0, 0.0, 1.0).unit().expect("a unit hint");
        let up = purified_up(eye, hint).expect("a non-parallel hint purifies");
        assert!(up.z > 0.0 && up.x.abs() <= 1e-12 && up.y.abs() <= 1e-12, "up purifies to +z, got {up:?}");
        let right = up.cross(eye);
        assert!((right.y - 1.0).abs() <= 1e-12, "right = up × eye = +y, got {right:?}");

        // Parallel and anti-parallel hints refuse; near-parallel within the
        // documented threshold refuses too.
        for parallel in [
            Vec3::X,
            -Vec3::X,
            Vec3::new(1.0, 0.0, 1e-10).unit().expect("a unit near-parallel hint"),
        ] {
            let error = purified_up(eye, parallel).expect_err("parallel refuses");
            assert_eq!(error.code, codes::INVALID_INPUT);
            assert!(error.message.contains("parallel to the eye"), "{error:?}");
        }
    }
}
