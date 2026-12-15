//! The edit family: `edit.shell` (the contract's OPEN hollow),
//! `solid.thicken` (the contract's CLOSED hollow), `edit.moveFace` and
//! `edit.replaceFace` (the local face operations), and `edit.deleteFace`
//! (the contract's universal decline). Faces are addressed by
//! topology-snapshot ordinal, resolved over the same walk `solid.topology`
//! enumerates (see [`super::topology`]).
//!
//! ## Routes (why each op runs the SpringRep call it runs)
//!
//! - `edit.shell` runs SpringRep's own `edit::shell` with `Wall::Inward` —
//!   "inside the solid: its outside stays where it is" is exactly the
//!   contract's hollow (the OCCT probe's `MakeThickSolidByJoin` inward
//!   offset): every listed face is REMOVED (the opening), the walls grow
//!   inward to uniform thickness. `Wall::Outward` stays unused.
//! - `solid.thicken` (the closed hollow, no openings) runs the SAME
//!   `edit::shell` with an EMPTY open list: SpringRep follows every face
//!   inward and, with nothing shared between body and cavity, builds the
//!   hollow as `boolean::difference(s, cavity)` — the exact `V − V_inset`
//!   the contract pins. The contract's post-condition (zero-or-negative or
//!   unchanged-or-inverted volume refuses `kernel/thicken-failed`) runs
//!   wrapper-side as `kernel/invalid-result` (the adapter refines); a
//!   SpringRep failure on degenerate input maps verbatim.
//! - `edit.moveFace` and the parallel arm of `edit.replaceFace` compose the
//!   contract's face-sweep from SpringRep's own slab primitive:
//!   `edit::thicken(s, [face], d)` IS the prism the face sweeps along its
//!   outward normal (positive: `moved − s`, the material the fuse adds;
//!   negative: `s − moved`, the material the cut takes) — so an axial
//!   displacement `±|d|·n̂` builds as one `thicken` plus one
//!   `union`/`difference`. The contract's moveFace TRANSLATES the face
//!   rigidly, while `edit::thicken` OFFSETS each of the face's points
//!   along its own surface normal — the two coincide only for a planar
//!   face — so the sweep is gated on planarity: a face whose surface is
//!   not a plane declines `kernel/unsupported` before any geometry (offset
//!   ≠ rigid translation on a curved face; the planar box probes
//!   `A·d̂·n̂·distance` exactly). The OBLIQUE half of the contract's
//!   moveFace (a sheared prism along a direction with an in-plane
//!   component) has NO exact route in SpringRep's facade — its sweeps take
//!   2D profiles, not faces, and `move_faces_by` re-seats vertices on the
//!   moved surfaces rather than carrying the face rigidly — so an oblique
//!   displacement declines `kernel/unsupported` (the honesty boundary; OCCT
//!   carries the full op; the in-plane test is the exact norm equality, so
//!   even a hair-off-axial direction — `[0, 1e-17, 1]` on a z-facing face —
//!   declines rather than run).
//! - `edit.replaceFace`'s parallel arm is the station move: the datum
//!   plane's signed distance from the face's plane along the face's outward
//!   normal is the axial moveFace displacement (planar faces only — the
//!   same gate declines a curved face's station move). The oblique arm is
//!   the contract's shrink-only covering-box cut: SpringRep's
//!   `boolean::half_space` (a covering box whose near face lies in the
//!   datum plane) intersected with the target keeps the SOLID's bulk — the
//!   side its volume centroid leans to — so the half-space REMOVED is the
//!   one on the face's side of the plane and only material goes away. The
//!   contract bounds which face such a plane may re-close: the addressed
//!   face's area centroid must lie STRICTLY on the removed side (beyond the
//!   kernel's linear tolerance; an exact-zero lean refuses too) — a plane
//!   that fails that does not bound the face, and the op refuses
//!   `kernel/faceop-failed` rather than replace a different boundary.
//!   Growth across an oblique plane stays out of scope, exactly the
//!   contract's regime.

use serde::Deserialize;
use serde_json::Value;
use springrep::math::Vec3;
use springrep::topo::{Brep, FaceId};

use super::insert_solid;
use super::topology::resolved_faces;
use crate::arena::Arena;
use crate::error::{KernelError, codes};
use crate::protocol::parse_args;

/// Reads an ordinal-shaped single face address (the move/replace input): a
/// one-element address through the SHARED [`resolved_faces`] path — the
/// same ordinal battery and stale-reference failure the list resolution
/// answers, byte-identical to the private walk this used to duplicate.
/// `resolved_faces` yields exactly one id per requested ordinal (the
/// battery rejects a malformed one before any walk), so the `None` arm
/// below is statically unreachable; it keeps the function total without
/// unwrapping.
fn single_face(brep: &Brep, ordinal: i64) -> Result<FaceId, KernelError> {
    resolved_faces(brep, &[ordinal])?
        .into_iter()
        .next()
        .ok_or_else(|| {
            KernelError::invalid_input(format!(
                "face ordinal {ordinal} names nothing in the target's topology snapshot"
            ))
        })
}

/// The face's outward unit normal, taken where its area centroid's
/// projection lands on its surface — the face's own orientation rule
/// (`reversed` flips the surface's natural normal, exactly SpringRep's
/// samplers). Total and deterministic for every stored face.
fn outward_normal(brep: &Brep, f: FaceId) -> Result<Vec3, KernelError> {
    let face = brep.face(f);
    let centroid = springrep::measure::face_centroid(brep, f);
    let uv = face.surface.project(centroid);
    let natural = face.surface.normal(uv.x, uv.y);
    let outward = if face.reversed { -natural } else { natural };
    outward.unit().ok_or_else(|| {
        KernelError::invalid_input("the face's outward normal degenerated to zero length")
    })
}

/// The post-condition the contract's hole guard demands of a local face
/// operation: a result that collapsed to nothing, or that changed nothing
/// (volume unchanged), never settles as success.
fn faceop_post_condition(before: f64, after: f64, what: &str) -> Result<(), KernelError> {
    if !after.is_finite() || after <= 0.0 {
        return Err(KernelError::new(
            codes::FACEOP_FAILED,
            format!("{what} collapses the solid (result volume {after})"),
        ));
    }
    if (after - before).abs() <= 1e-12 * before.abs().max(1.0) {
        return Err(KernelError::new(
            codes::FACEOP_FAILED,
            format!("{what} changes nothing (volume {before} before and {after} after)"),
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// edit.shell
// ---------------------------------------------------------------------------

/// `edit.shell`'s input: the target solid, the faces to REMOVE as snapshot
/// ordinals (at least one, no duplicates — the empty list is the contract's
/// `kernel/invalid-operands`, the closed hollow lives on `solid.thicken`),
/// and the uniform wall thickness.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShellArgs {
    solid: u32,
    faces: Vec<i64>,
    thickness: f64,
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

pub fn shell(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: ShellArgs = parse_args(args)?;
    let thickness = positive_thickness("thickness", args.thickness)?;
    let feature = args.feature_id.unwrap_or_else(|| "shell".to_string());
    let brep = arena.get(args.solid)?;
    let open = resolved_faces(brep, &args.faces)?;
    let shelled = springrep::edit::shell(brep, &open, thickness, springrep::edit::Wall::Inward, &feature)?;
    insert_solid(arena, shelled)
}

/// A strictly positive, finite wall thickness (the contract rejects
/// non-positive sizes before the engine; SpringRep's own positivity check
/// — "thicker than the tolerance" — takes over from here, mapped verbatim).
fn positive_thickness(name: &str, value: f64) -> Result<f64, KernelError> {
    if !value.is_finite() || value <= 0.0 {
        return Err(KernelError::invalid_input(format!(
            "{name} must be a finite, strictly positive length, got {value}"
        )));
    }
    Ok(value)
}

// ---------------------------------------------------------------------------
// solid.thicken — the contract's closed hollow
// ---------------------------------------------------------------------------

/// `solid.thicken`'s input: the target solid and the uniform wall
/// thickness; no openings — the cavity is fully enclosed.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThickenArgs {
    solid: u32,
    thickness: f64,
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

pub fn thicken(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: ThickenArgs = parse_args(args)?;
    let thickness = positive_thickness("thickness", args.thickness)?;
    let feature = args.feature_id.unwrap_or_else(|| "thicken".to_string());
    let brep = arena.get(args.solid)?;
    let target_volume = springrep::measure::volume(brep);
    let hollowed = springrep::edit::shell(brep, &[], thickness, springrep::edit::Wall::Inward, &feature)?;
    let volume = springrep::measure::volume(&hollowed);
    // The contract's thicken post-condition, wrapper-side: a closed hollow
    // has strictly less material than its target; zero (the walls ate the
    // solid) or unchanged (no cavity was built) is the degenerate result
    // the contract refuses (the adapter refines to `kernel/thicken-failed`).
    if !volume.is_finite() || volume <= 0.0 {
        return Err(KernelError::new(
            codes::INVALID_RESULT,
            format!("the closed hollow degenerated: the result's volume is {volume} (the walls met or crossed)"),
        ));
    }
    if (volume - target_volume).abs() <= 1e-12 * target_volume.abs().max(1.0) {
        return Err(KernelError::new(
            codes::INVALID_RESULT,
            format!(
                "the closed hollow degenerated: the volume is unchanged at {volume} (no cavity was built; the walls met)"
            ),
        ));
    }
    insert_solid(arena, hollowed)
}

// ---------------------------------------------------------------------------
// edit.moveFace — the swept-prism composition
// ---------------------------------------------------------------------------

/// `edit.moveFace`'s input: the target solid, ONE face by snapshot
/// ordinal, the dimensionless direction (normalized here), the signed
/// distance along it, and the declined `featureId` (the swept-prism
/// composition names its result faces after the source's own names).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MoveFaceArgs {
    solid: u32,
    face: i64,
    direction: [f64; 3],
    distance: f64,
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

/// The displacement's axial component along the face's outward normal, or
/// the structured refusal: a zero distance is the no-op (`faceop-failed` —
/// the contract's RESULT refusal, its own code-table entry), a zero
/// axial component the perpendicular no-op, and an in-plane component an
/// oblique sheared prism SpringRep's facade cannot build exactly (see the
/// module doc). Returns the signed distance along the outward normal.
fn axial_displacement(
    normal: Vec3,
    direction: Vec3,
    distance: f64,
) -> Result<f64, KernelError> {
    if distance == 0.0 {
        return Err(KernelError::new(
            codes::FACEOP_FAILED,
            "the face move is a no-op: a zero distance moves nothing",
        ));
    }
    let axial = direction.dot(normal);
    if axial == 0.0 {
        return Err(KernelError::new(
            codes::FACEOP_FAILED,
            "the face move is a no-op: the displacement is perpendicular to the face (it sweeps no prism)",
        ));
    }
    let in_plane = direction - normal * axial;
    if in_plane.norm() != 0.0 {
        return Err(KernelError::new(
            codes::UNSUPPORTED,
            "an oblique face move needs the sheared prism of the face along the displacement's full vector; springrep's facade builds the prism along the face's normal only (edit::thicken), so an in-plane component declines rather than move a different solid",
        ));
    }
    Ok(distance * axial)
}

/// The contract's face-sweep composition, axial: `thicken` builds the prism
/// the face sweeps along its outward normal (positive outward, negative
/// inward), the fuse/cut of it with the target does the rest — exact for a
/// PLANAR face, the only surface the route may run on: `edit::thicken`
/// offsets each of the face's points along its own surface normal, which
/// equals the contract's rigid face translation only in the plane, so a
/// curved face declines `kernel/unsupported` before any geometry rather
/// than move a different solid (both callers of this composition —
/// moveFace and the replaceFace station move — live behind the gate).
fn swept_prism_move(brep: &Brep, f: FaceId, along_normal: f64) -> Result<Brep, KernelError> {
    if !matches!(&brep.face(f).surface, springrep::geom::Surface::Plane(_)) {
        return Err(KernelError::new(
            codes::UNSUPPORTED,
            "the face move offsets the face's points along their own surface normals (springrep's edit::thicken), which equals the contract's rigid face translation only for a planar face; on a curved face the offset is a different solid, so this declines rather than approximate",
        ));
    }
    let slab = springrep::edit::thicken(brep, &[f], along_normal)?;
    let moved = if along_normal > 0.0 {
        springrep::boolean::union(brep, &slab)?
    } else {
        springrep::boolean::difference(brep, &slab)?
    };
    Ok(moved)
}

pub fn move_face(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: MoveFaceArgs = parse_args(args)?;
    if let Some(feature) = &args.feature_id {
        return Err(decline_feature_id("edit.moveFace", feature));
    }
    if !args.distance.is_finite() {
        return Err(KernelError::invalid_input(format!(
            "distance must be finite, got {}",
            args.distance
        )));
    }
    let axis = super::normalized_direction("direction", &args.direction)?;
    let brep = arena.get(args.solid)?;
    let f = single_face(brep, args.face)?;
    let normal = outward_normal(brep, f)?;
    let along_normal = axial_displacement(normal, axis, args.distance)?;
    let before = springrep::measure::volume(brep);
    let moved = swept_prism_move(brep, f, along_normal)?;
    let after = springrep::measure::volume(&moved);
    faceop_post_condition(before, after, "the face move")?;
    insert_solid(arena, moved)
}

// ---------------------------------------------------------------------------
// edit.replaceFace — the station move / the shrink-only half-space cut
// ---------------------------------------------------------------------------

/// The contract's `ReplaceFacePlaneInput`: one point on the datum plane and
/// the plane's normal (dimensionless, normalized here).
#[derive(Deserialize)]
struct ReplacePlaneArgs {
    origin: [f64; 3],
    normal: [f64; 3],
}

/// `edit.replaceFace`'s input: the target solid, ONE face by snapshot
/// ordinal, the datum plane the face is replaced by, and the declined
/// `featureId` (both replacement routes keep the source's own face names).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReplaceFaceArgs {
    solid: u32,
    face: i64,
    plane: ReplacePlaneArgs,
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

/// The featureless ops' shared decline: a provided `featureId` is refused
/// with `kernel/unsupported`, `step.write`'s exact pattern — the routes
/// keep the names the faces already carry, so naming nothing is never
/// silently dropped.
fn decline_feature_id(op: &str, feature: &str) -> KernelError {
    KernelError::new(
        codes::UNSUPPORTED,
        format!(
            "{op} names no feature: the faces keep the names they carry and the route takes no feature parameter, not by featureId {feature:?}"
        ),
    )
}

pub fn replace_face(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: ReplaceFaceArgs = parse_args(args)?;
    if let Some(feature) = &args.feature_id {
        return Err(decline_feature_id("edit.replaceFace", feature));
    }
    let [x, y, z] = args.plane.origin;
    let origin = Vec3::new(
        super::finite("plane.origin[0]", x)?,
        super::finite("plane.origin[1]", y)?,
        super::finite("plane.origin[2]", z)?,
    );
    let plane_normal = super::normalized_direction("plane.normal", &args.plane.normal)?;
    let brep = arena.get(args.solid)?;
    let f = single_face(brep, args.face)?;
    let normal = outward_normal(brep, f)?;
    let before = springrep::measure::volume(brep);
    let replaced = if plane_normal.dot(normal).abs() == 1.0 {
        // PARALLEL: the station move. The signed distance from the face's
        // plane to the datum plane runs along the face's outward normal
        // (the datum plane is geometric — the plane normal's own sign
        // cannot flip the station). At the face's own station the replace
        // changes nothing: the contract's no-op refusal.
        let centroid = springrep::measure::face_centroid(brep, f);
        let station = (origin - centroid).dot(normal);
        if station == 0.0 {
            return Err(KernelError::new(
                codes::FACEOP_FAILED,
                "the replaceFace is a no-op: a parallel datum plane at the face's own station moves nothing",
            ));
        }
        swept_prism_move(brep, f, station)?
    } else {
        // OBLIQUE: the shrink-only covering-box cut. The kept side is the
        // SOLID's bulk — the side its volume centroid leans to (exactly on
        // the plane, the plane normal's side: the deterministic tie-break)
        // — so the half-space REMOVED is the one on the face's side of the
        // datum plane and only material goes away. The contract bounds
        // which face such a plane may re-close: the addressed face's area
        // centroid must lie STRICTLY on the removed side (beyond the
        // kernel's linear tolerance; an exact-zero lean is no silent
        // either-way and refuses too). A plane that fails that guard does
        // not bound the face — its cut would replace some other boundary —
        // so the honest answer is the structured refusal, before any
        // geometry.
        let face_centroid = springrep::measure::face_centroid(brep, f);
        let bulk_centroid = springrep::measure::mass_properties(brep).centre;
        let kept_normal = if (bulk_centroid - origin).dot(plane_normal) < 0.0 {
            -plane_normal
        } else {
            plane_normal
        };
        let removed_lean = (face_centroid - origin).dot(kept_normal);
        if !removed_lean.is_finite() || removed_lean >= -springrep::tol::LINEAR {
            return Err(KernelError::new(
                codes::FACEOP_FAILED,
                "the replaceFace refused an oblique plane that does not bound the replaced face's region: the face's area centroid must lie strictly beyond the plane on the removed side (it sits on the kept side, or within the linear tolerance of the plane), so the cut would replace a different boundary, not this face",
            ));
        }
        let kept = springrep::boolean::half_space(brep, origin, kept_normal)?;
        springrep::boolean::intersection(brep, &kept)?
    };
    let after = springrep::measure::volume(&replaced);
    faceop_post_condition(before, after, "the face replace")?;
    insert_solid(arena, replaced)
}

// ---------------------------------------------------------------------------
// edit.deleteFace — the contract's universal decline
// ---------------------------------------------------------------------------

/// `edit.deleteFace` declines universally, before any argument
/// interpretation, for both heal modes — exactly the contract's mandate.
/// (The wire carries the `DeleteFaceInput` shape; this wrapper never reads
/// it. The decline text states WHY, so the refusal surfaces honestly in the
/// workbench and the seam stays complete for a future contract change.)
pub fn delete_face(_arena: &mut Arena, _args: &Value) -> Result<Value, KernelError> {
    Err(KernelError::new(
        codes::UNSUPPORTED,
        "deleteFace is universally declined by the kernel contract (heal and raw modes); springrep's native edit::delete_faces remains unused pending a contract change",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The planarity gate behind the swept-prism composition, pinned at the
    /// unit level because the wire cannot reach it exactly: the contract's
    /// moveFace translates the face rigidly while `edit::thicken` offsets
    /// each of its points along its own surface normal, and the two
    /// coincide only for a plane. A cylinder's curved side declines
    /// `kernel/unsupported` before any geometry; the box's planar top
    /// passes and sweeps the exact prism.
    #[test]
    fn swept_prism_move_declines_curved_faces_and_passes_planes() {
        let cylinder = springrep::primitive::cylinder(
            &springrep::math::Frame::WORLD,
            5.0,
            12.0,
            "cylinder",
        )
        .expect("a canonical cylinder builds");
        let side = cylinder
            .face_ids()
            .find(|f| !matches!(&cylinder.face(*f).surface, springrep::geom::Surface::Plane(_)))
            .expect("the cylinder carries a curved side face");
        let error = swept_prism_move(&cylinder, side, 2.0).expect_err("a curved face declines");
        assert_eq!(error.code, codes::UNSUPPORTED);
        assert!(
            error.message.contains("only for a planar face"),
            "the decline names the offset-vs-translation boundary: {error:?}"
        );

        let block = springrep::primitive::block(
            &springrep::math::Frame::WORLD,
            Vec3::new(30.0, 20.0, 10.0),
            "box",
        )
        .expect("a canonical block builds");
        let top = block
            .face_ids()
            .find(|f| matches!(&block.face(*f).surface, springrep::geom::Surface::Plane(_)))
            .expect("the block carries a planar face");
        // The gate passes for the plane, and the sweep is the exact prism:
        // moving the 600 mm² top face outward by 2 fuses +1200 mm³.
        let moved = swept_prism_move(&block, top, 2.0).expect("a planar face sweeps");
        let grew = springrep::measure::volume(&moved);
        assert!(
            (grew - 7200.0).abs() <= 1e-9 * 7200.0,
            "the planar sweep is the exact prism, got {grew}"
        );
    }
}
