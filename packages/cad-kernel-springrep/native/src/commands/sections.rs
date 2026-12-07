//! The section op: the contract's `SectionInput` — the plane cuts the
//! target into the kept solid and the removed half-space, and the answer
//! carries BOTH halves: the cut solid (renderable, chainable, its boundary
//! including the cut's cap faces lying IN the plane) and the cross-section
//! face's measurements (area, area-weighted centroid).
//!
//! ## Route (one engine boolean yields both halves)
//!
//! The kept solid is `boolean::intersection(target, boolean::half_space)`
//! — SpringRep's own covering box whose near face lies exactly in the
//! section plane, sized from the target's loose bounds (the split
//! composition's covering-box discipline; `keepSide: +1` keeps the
//! normal's side, `-1` the opposite). The cross-section face is then read
//! off the cut solid's own boundary: the planar faces lying in the plane
//! (SpringRep's cap classification — parallel within 1e-9, within ten
//! linear tolerances of the plane's station), their exact areas and area
//! centroids summed. A plane that misses or grazes (no cap face, zero
//! area) refuses `kernel/section-empty` — the contract's structured
//! verdict, never a zero-area face with a fabricated centroid.

use serde::Deserialize;
use serde_json::{Value, json};
use springrep::math::{Point3, Vec3};
use springrep::topo::Brep;

use super::insert_solid;
use crate::arena::Arena;
use crate::error::{KernelError, codes};
use crate::protocol::parse_args;

/// The contract's `SectionInput`: the target, the plane's origin (world
/// millimetres) and normal (dimensionless, normalized here), and the closed
/// `keepSide` (`1` keeps the normal's side, `-1` the opposite).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SectionArgs {
    target: u32,
    origin: [f64; 3],
    normal: [f64; 3],
    keep_side: i64,
}

pub fn section(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: SectionArgs = parse_args(args)?;
    let [x, y, z] = args.origin;
    let origin = Point3::new(
        super::finite("origin[0]", x)?,
        super::finite("origin[1]", y)?,
        super::finite("origin[2]", z)?,
    );
    let normal = super::normalized_direction("normal", &args.normal)?;
    if args.keep_side != 1 && args.keep_side != -1 {
        return Err(KernelError::invalid_input(format!(
            "keepSide must be 1 or -1, got {}",
            args.keep_side
        )));
    }
    let brep = arena.get(args.target)?;
    // The cut solid: the target ∩ the kept half-space's covering box.
    let half = springrep::boolean::half_space(brep, origin, normal * args.keep_side as f64)?;
    let cut = springrep::boolean::intersection(brep, &half)?;
    // A plane that misses (the kept side holds nothing) leaves no material
    // to section; one the kept side holds whole leaves no cut. Both are the
    // contract's structured miss, before the cap search even runs.
    let kept_volume = springrep::measure::volume(&cut);
    let target_volume = springrep::measure::volume(brep);
    // A non-finite kept volume is a degenerate cut, the same structured
    // miss — the faceop post-conditions' finite/epsilon discipline (never
    // let a NaN slip the `<= 0.0` comparison into the cap search).
    if !kept_volume.is_finite() || kept_volume <= 0.0 {
        return Err(KernelError::new(
            codes::SECTION_EMPTY,
            format!(
                "the section plane misses the target: the kept side holds nothing measurable (the cut's volume is {kept_volume})"
            ),
        ));
    }
    if (kept_volume - target_volume).abs() <= 1e-12 * target_volume.abs().max(1.0) {
        return Err(KernelError::new(
            codes::SECTION_EMPTY,
            "the section plane misses the target: the kept side holds everything, so there is no cut",
        ));
    }
    // The cross-section face, off the cut solid's own boundary: SpringRep's
    // cap classification (a plane parallel to the section plane within
    // 1e-9, standing within ten linear tolerances of its station).
    let mut area = 0.0;
    let mut moment = Vec3::ZERO;
    for f in cut.face_ids() {
        let Some(frame) = plane_frame(&cut, f) else {
            continue;
        };
        if frame.z.cross(normal).norm() > 1e-9
            || (frame.origin - origin).dot(normal).abs() > 10.0 * springrep::tol::LINEAR
        {
            continue;
        }
        let face_area = springrep::measure::face_area(&cut, f);
        let centroid = springrep::measure::face_centroid(&cut, f);
        area += face_area;
        moment += centroid * face_area;
    }
    // A miss or a graze has no cross-section face: the structured refusal,
    // never a zero-area face with a fabricated centroid. A non-finite
    // summed area is a degenerate measurement, the same refusal.
    if !area.is_finite() || area <= 0.0 {
        return Err(KernelError::new(
            codes::SECTION_EMPTY,
            format!(
                "the section plane misses or grazes the target: no cross-section face exists (the summed cap area is {area})"
            ),
        ));
    }
    let centroid = moment * (1.0 / area);
    let mut result = insert_solid(arena, cut)?;
    // The uniform solid-producing shape gains the contract's section
    // measurements (the wrapper's own additive extension of `insert_solid`).
    if let Some(object) = result.as_object_mut() {
        object.insert(
            "section".to_string(),
            json!({
                "areaMm2": area,
                "centroidMm": [centroid.x, centroid.y, centroid.z],
            }),
        );
    }
    Ok(result)
}

/// The plane frame of face `f` when it is planar (`None` otherwise) — the
/// cap classification's first gate. The frame's `z` is the plane's normal
/// and its `origin` a point on it.
fn plane_frame(brep: &Brep, f: springrep::topo::FaceId) -> Option<springrep::math::Frame> {
    match &brep.face(f).surface {
        springrep::geom::Surface::Plane(plane) => Some(plane.frame),
        _ => None,
    }
}
