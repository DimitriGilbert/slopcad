//! The measurements, the tessellation, the face count, and disposal —
//! everything that reads a stored solid rather than producing one. Units
//! are millimetres everywhere; no conversion happens in this wrapper.

use serde::Deserialize;
use serde_json::{Value, json};
use springrep::mesh::{MeshOptions, tessellate as springrep_tessellate};

use super::finite;
use crate::arena::Arena;
use crate::error::{KernelError, codes};
use crate::protocol::parse_args;

/// The smallest `solid.tessellate` linear deflection (mm) the wrapper
/// accepts: upstream `MeshOptions` samples scale as 1/deflection with no
/// internal step floor on degenerate pole edges, so a 1e-9 mm deflection
/// demands ~6.3e10 samples — tens of GB on the wasm32 target. 1e-4 mm is a
/// hundred-thousandth of SpringRep's `tol::MODEL_SIZE = 1000 mm`, already
/// beyond display usefulness.
const MIN_TESSELLATE_LINEAR_MM: f64 = 1e-4;

/// The smallest `solid.tessellate` angular deflection (rad) the wrapper
/// accepts — the same 1/deflection sampling arithmetic as the linear floor:
/// 1e-9 rad ≈ 6.3e9 samples ≈ ~34 GB on wasm32.
const MIN_TESSELLATE_ANGULAR_RAD: f64 = 1e-3;

/// The single-solid reference every reader takes.
#[derive(Deserialize)]
struct SolidArgs {
    solid: u32,
}

/// `solid.tessellate`'s deflection: `linear` the largest distance from a
/// triangle to the exact geometry (mm), `angular` the largest normal turn
/// across one triangle (radians) — the contract's tessellate sense.
#[derive(Deserialize)]
struct TessellateArgs {
    solid: u32,
    linear: f64,
    angular: f64,
}

pub fn volume(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: SolidArgs = parse_args(args)?;
    let brep = arena.get(args.solid)?;
    // The empty solid is real: volume 0 exactly (the contract's convention).
    Ok(json!({ "value": springrep::measure::volume(brep) }))
}

pub fn area(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: SolidArgs = parse_args(args)?;
    let brep = arena.get(args.solid)?;
    Ok(json!({ "value": springrep::measure::area(brep) }))
}

pub fn bounds(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: SolidArgs = parse_args(args)?;
    let brep = arena.get(args.solid)?;
    let bbox = springrep::measure::bbox(brep);
    // The empty solid has no bounding box (its degenerate box carries
    // infinities that must never cross the JSON boundary).
    if bbox.is_empty() {
        return Err(KernelError::new(
            codes::BOUNDS_EMPTY,
            "bounds were requested of an empty solid",
        ));
    }
    Ok(json!({
        "min": [bbox.min.x, bbox.min.y, bbox.min.z],
        "max": [bbox.max.x, bbox.max.y, bbox.max.z],
    }))
}

/// `measure.massProperties`: volume, centre and inertia of every solid in
/// the target at UNIT density — SpringRep's exact Green's-theorem moments,
/// the inertia carried as the tensor `∭ (|r|²·I − r rᵀ) dV` ABOUT THE
/// CENTRE (its diagonal the moments about axes through the centre, its
/// off-diagonal the negated products), serialized row-major as three rows
/// of three. The empty solid answers honest zeros (volume 0, centre at the
/// origin, a zero tensor) — a real result, not a refusal.
pub fn mass_properties(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: SolidArgs = parse_args(args)?;
    let brep = arena.get(args.solid)?;
    let mass = springrep::measure::mass_properties(brep);
    Ok(json!({
        "volume": mass.volume,
        "centre": [mass.centre.x, mass.centre.y, mass.centre.z],
        "inertia": mass.inertia,
    }))
}

pub fn tessellate(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: TessellateArgs = parse_args(args)?;
    let linear = finite("linear", args.linear)?;
    let angular = finite("angular", args.angular)?;
    if linear <= 0.0 {
        return Err(KernelError::invalid_input("linear must be positive"));
    }
    if linear < MIN_TESSELLATE_LINEAR_MM {
        return Err(KernelError::invalid_input(format!(
            "linear deflection {linear} mm is below the floor MIN_TESSELLATE_LINEAR_MM = {MIN_TESSELLATE_LINEAR_MM} (sampling grows as 1/deflection with no internal floor)"
        )));
    }
    if angular <= 0.0 {
        return Err(KernelError::invalid_input("angular must be positive"));
    }
    if angular < MIN_TESSELLATE_ANGULAR_RAD {
        return Err(KernelError::invalid_input(format!(
            "angular deflection {angular} rad is below the floor MIN_TESSELLATE_ANGULAR_RAD = {MIN_TESSELLATE_ANGULAR_RAD} (sampling grows as 1/deflection with no internal floor)"
        )));
    }
    let brep = arena.get(args.solid)?;
    let mesh = springrep_tessellate(brep, &MeshOptions::new(linear, angular))?;
    let mut positions = Vec::with_capacity(mesh.positions.len() * 3);
    for point in &mesh.positions {
        positions.extend_from_slice(&[point.x, point.y, point.z]);
    }
    let mut indices = Vec::with_capacity(mesh.triangles.len() * 3);
    for triangle in &mesh.triangles {
        indices.extend_from_slice(triangle);
    }
    Ok(json!({ "positions": positions, "indices": indices }))
}

pub fn face_count(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: SolidArgs = parse_args(args)?;
    let brep = arena.get(args.solid)?;
    Ok(json!({ "faces": brep.face_count() }))
}

/// Releases a handle's kernel-side resources. Never fails: an unknown
/// handle is already as good as disposed (the contract's convention).
pub fn dispose(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: SolidArgs = parse_args(args)?;
    arena.remove(args.solid);
    Ok(json!({}))
}
