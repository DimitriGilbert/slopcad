//! The blend family: `blend.fillet` and `blend.chamfer` — the contract's
//! Phase 26.5/26.6 operations, edges addressed by topology-snapshot
//! ordinal. Resolution runs over the same occurrence-collapsed walk
//! `solid.topology` enumerates (see [`super::topology`]); the geometry is
//! SpringRep's direct-EdgeId forms, `blend::fillet_edges`/`chamfer_edges`,
//! exactly (no name-pair re-derivation: the ordinals ARE the addressing).
//!
//! Size semantics follow the contract's probes: the radius/distance is one
//! strictly positive length shared by every selected edge, and a size that
//! outruns the adjacent faces' reach is SpringRep's own structured failure
//! (mapped verbatim — the adapter refines it to the operation's
//! `kernel/*-failed`), never a degenerate solid. The symmetric chamfer cuts
//! `distance` along BOTH adjacent faces (a 45° bevel at perpendicular
//! walls), the contract's shape.

use serde::Deserialize;
use serde_json::Value;

use super::insert_solid;
use super::topology::resolved_edges;
use crate::arena::Arena;
use crate::error::KernelError;
use crate::protocol::parse_args;

/// The fillet's radius and the chamfer's distance share one validation: a
/// finite, strictly positive length (the contract rejects non-positive
/// sizes before the engine).
fn positive_size(name: &str, value: f64) -> Result<f64, KernelError> {
    if !value.is_finite() || value <= 0.0 {
        return Err(KernelError::invalid_input(format!(
            "{name} must be a finite, strictly positive length, got {value}"
        )));
    }
    Ok(value)
}

pub fn fillet(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: FilletArgs = parse_args(args)?;
    let radius = positive_size("radius", args.radius)?;
    let feature = args.feature_id.unwrap_or_else(|| "fillet".to_string());
    let brep = arena.get(args.solid)?;
    let edge_ids = resolved_edges(brep, &args.edges)?;
    let blended = springrep::blend::fillet_edges(brep, &edge_ids, radius, &feature)?;
    insert_solid(arena, blended)
}

pub fn chamfer(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: ChamferArgs = parse_args(args)?;
    let distance = positive_size("distance", args.distance)?;
    let feature = args.feature_id.unwrap_or_else(|| "chamfer".to_string());
    let brep = arena.get(args.solid)?;
    let edge_ids = resolved_edges(brep, &args.edges)?;
    let beveled = springrep::blend::chamfer_edges(brep, &edge_ids, distance, &feature)?;
    insert_solid(arena, beveled)
}

/// `blend.fillet`'s input: the shared blend shape with the radius.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FilletArgs {
    solid: u32,
    edges: Vec<i64>,
    radius: f64,
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

/// `blend.chamfer`'s input: the shared blend shape with the symmetric
/// distance.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChamferArgs {
    solid: u32,
    edges: Vec<i64>,
    distance: f64,
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}
