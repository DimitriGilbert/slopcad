//! The sheet family: `sheet.fromFaces`, `sheet.thicken`, `sheet.flipped` —
//! the sheets-capability building blocks this wrapper serves. The contract's
//! `surfaceOps` family (untrimmed base sheets of the five analytic
//! surfaces) is declined elsewhere; these three ops are the compositions
//! the sheets capability can build exactly: a sheet COPIED from faces of a
//! solid (SpringRep keeps each face's surface, outward normal and names,
//! faces sharing an edge in the solid sharing it in the sheet), a sheet
//! THICKENED into a solid (to its front, its back, or both, with sharp or
//! rounded corners — SpringRep's own enum, exposed faithfully), and a sheet
//! TURNED OVER (front becomes back; every measure survives).
//!
//! ## Handles and sheet-ness
//!
//! Sheets live in the SAME solid arena (one monotonic `u32` handle space):
//! `sheet::from_faces` returns an open-shell `Brep` — faces in NO solid —
//! and it is stored as-is; sheet-ness is a property of the stored body
//! (SpringRep's own ops check `solid_ids()`), so the arena needs no separate
//! marking. Every op referencing a handle validates it against the arena
//! exactly like the solids do, and `solid.dispose` releases a sheet handle
//! like any other.
//!
//! ## Honesty boundary
//!
//! `sheet.thicken` on a body that is NOT a sheet (faces in a solid) fails
//! with SpringRep's own `kernel/invalid-input` — "only a sheet, faces in no
//! solid, is thickened" — verbatim. `sheet.fromFaces` and `sheet.flipped`
//! name no feature: SpringRep's routes keep the source faces' names and take
//! no feature parameter, so a provided `featureId` is DECLINED with
//! `kernel/unsupported` (exactly `step.write`'s discipline: naming nothing
//! is never silently dropped).

use serde::Deserialize;
use serde_json::Value;
use springrep::sheet::Corners;

use super::insert_solid;
use super::topology::resolved_faces;
use crate::arena::Arena;
use crate::error::{KernelError, codes};
use crate::protocol::parse_args;

/// `sheet.fromFaces`'s input: the source solid and the faces to copy as
/// topology-snapshot ordinals (at least one, no duplicates — SpringRep's
/// own battery answers the same refusals), plus the declined `featureId`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FromFacesArgs {
    solid: u32,
    faces: Vec<i64>,
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

/// The featureless ops' shared decline: a provided `featureId` is refused
/// with `kernel/unsupported`, `step.write`'s exact pattern — the op's
/// routes keep the names the faces already carry, so naming nothing is
/// never silently dropped.
fn decline_feature_id(op: &str, feature: &str) -> KernelError {
    KernelError::new(
        codes::UNSUPPORTED,
        format!(
            "{op} names no feature: the faces keep the names they carry and the route takes no feature parameter, not by featureId {feature:?}"
        ),
    )
}

pub fn from_faces(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: FromFacesArgs = parse_args(args)?;
    if let Some(feature) = &args.feature_id {
        return Err(decline_feature_id("sheet.fromFaces", feature));
    }
    let brep = arena.get(args.solid)?;
    let face_ids = resolved_faces(brep, &args.faces)?;
    let sheet = springrep::sheet::from_faces(brep, &face_ids)?;
    insert_solid(arena, sheet)
}

/// `sheet.thicken`'s input: the sheet handle, the front and back thickness
/// (each at least zero, mm, along the sheet faces' normals; their sum must
/// be positive — SpringRep refuses a total within its tolerance), the
/// corner style (`"sharp"` — moved faces extended until they meet — or
/// `"rounded"` — the points within the thickness of the sheet), and the
/// optional contract `featureId` naming the walls (`<feature>.side`) and
/// rounds (`<feature>.round`); absent, `sheet.thicken` is used.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThickenArgs {
    sheet: u32,
    front: f64,
    back: f64,
    #[serde(default)]
    corners: Option<String>,
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

pub fn thicken(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: ThickenArgs = parse_args(args)?;
    let front = side_thickness("front", args.front)?;
    let back = side_thickness("back", args.back)?;
    let corners = match args.corners.as_deref() {
        None | Some("sharp") => Corners::Sharp,
        Some("rounded") => Corners::Rounded,
        Some(other) => {
            return Err(KernelError::invalid_input(format!(
                "corners must be \"sharp\" or \"rounded\", got \"{other}\""
            )));
        }
    };
    let feature = args.feature_id.unwrap_or_else(|| "sheet.thicken".to_string());
    let sheet = arena.get(args.sheet)?;
    let solid = springrep::sheet::thicken(sheet, front, back, corners, &feature)?;
    insert_solid(arena, solid)
}

/// A finite, non-negative side thickness (each side of a sheet thickening
/// is at least zero; their sum's positivity is SpringRep's own check,
/// mapped verbatim).
fn side_thickness(name: &str, value: f64) -> Result<f64, KernelError> {
    if !value.is_finite() || value < 0.0 {
        return Err(KernelError::invalid_input(format!(
            "{name} must be a finite, non-negative thickness, got {value}"
        )));
    }
    Ok(value)
}

/// `sheet.flipped`'s input: the sheet handle, plus the declined
/// `featureId`.
#[derive(Deserialize)]
struct FlippedArgs {
    sheet: u32,
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

pub fn flipped(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: FlippedArgs = parse_args(args)?;
    if let Some(feature) = &args.feature_id {
        return Err(decline_feature_id("sheet.flipped", feature));
    }
    let sheet = arena.get(args.sheet)?;
    let turned = springrep::sheet::flipped(sheet)?;
    insert_solid(arena, turned)
}
