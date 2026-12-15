//! The topology snapshot: the deterministic, occurrence-collapsed walk of a
//! stored body that BOTH enumerates the snapshot (`solid.topology`) AND
//! resolves `(kind, ordinal)` addresses in the blend/edit/sheet commands —
//! one walk, two uses, zero drift.
//!
//! ## Why the arena IS the snapshot walk
//!
//! The contract addresses edges and faces by `(kind, ordinal)` into a
//! per-regeneration TOPOLOGY SNAPSHOT whose ordinals come from an
//! occurrence-collapsed, deterministic walk of the body (`contract.ts`, the
//! "Edge addressing — snapshot ordinals" discipline under `FilletInput`;
//! OCCT's equivalent walk is `occt-topology.ts`'s `occtEntitiesAtOrdinals`,
//! which explores sub-shapes in engine order and deduplicates occurrences
//! by identity payload). SpringRep's `Brep` is arena-based: every face,
//! edge and vertex is stored EXACTLY ONCE in its own `Vec`, so
//! `face_ids()`/`edge_ids()`/`vertex_ids()` are already the collapsed walk —
//! each physical entity once, in a deterministic order fixed by the
//! regenerating op. The snapshot ordinal of an entity is its index into
//! that walk, which for an arena-based `Brep` is the entity's own
//! [`FaceId::index`](springrep::topo::FaceId)/[`EdgeId::index`]/
//! vertex index. Enumeration (`solid.topology` numbers every entity) and
//! resolution (a command maps an ordinal back to the entity) therefore run
//! over the same index space of the same stored body — the two uses cannot
//! drift, and ordinals are stable for as long as the handle lives (solid
//! handles name immutable `Brep`s: no op ever mutates a stored body).

use serde::Deserialize;
use serde_json::{Value, json};
use springrep::topo::{Brep, EdgeId, FaceId};

use crate::arena::Arena;
use crate::error::KernelError;
use crate::protocol::parse_args;

/// The single-solid reference of the snapshot readers.
#[derive(Deserialize)]
struct SolidArgs {
    solid: u32,
}

/// Runs the shared ordinal battery over one `(kind, ordinals)` address
/// list: at least one ordinal, every one a non-negative integer, no
/// duplicates. Violations answer `kernel/invalid-input` (the adapter
/// refines the contract's `kernel/invalid-operands`); the message names the
/// kind and the offending ordinal. The KIND checks run before any
/// resolution — the contract's "before any geometry runs" discipline.
pub(crate) fn ordinal_battery(kind: &str, ordinals: &[i64]) -> Result<(), KernelError> {
    if ordinals.is_empty() {
        return Err(KernelError::invalid_input(format!(
            "{kind} ordinals must carry at least one entry"
        )));
    }
    for &ordinal in ordinals {
        if ordinal < 0 {
            return Err(KernelError::invalid_input(format!(
                "{kind} ordinals must be non-negative integers, got {ordinal}"
            )));
        }
    }
    let mut seen = ordinals.to_vec();
    seen.sort_unstable();
    if seen.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(KernelError::invalid_input(format!(
            "{kind} ordinals must not repeat an entry"
        )));
    }
    Ok(())
}

/// Resolves face ordinals against the stored body's snapshot walk: the
/// walk's ids are collected once and ordinal `i` names its `i`th id — the
/// literal same enumeration `solid.topology` numbers, so resolution cannot
/// drift from it. A well-formed ordinal that names nothing fails
/// `kernel/invalid-input` with the ordinal in the message (the
/// stale-reference signature the adapter refines to the operation's
/// `kernel/*-face-unknown`). Returns the resolved ids in the REQUEST's
/// order (the caller's order is SpringRep's input order).
pub(crate) fn resolved_faces(brep: &Brep, ordinals: &[i64]) -> Result<Vec<FaceId>, KernelError> {
    ordinal_battery("face", ordinals)?;
    let walk: Vec<FaceId> = brep.face_ids().collect();
    ordinals
        .iter()
        .map(|&ordinal| resolve_ordinal("face", ordinal, walk.len(), || walk[ordinal as usize]))
        .collect()
}

/// Resolves edge ordinals against the same walk (the fillet/chamfer
/// addressing); the failure names the ordinal the same way.
pub(crate) fn resolved_edges(brep: &Brep, ordinals: &[i64]) -> Result<Vec<EdgeId>, KernelError> {
    ordinal_battery("edge", ordinals)?;
    let walk: Vec<EdgeId> = brep.edge_ids().collect();
    ordinals
        .iter()
        .map(|&ordinal| resolve_ordinal("edge", ordinal, walk.len(), || walk[ordinal as usize]))
        .collect()
}

/// Resolves one ordinal into one walked entity. The magnitude comparison
/// against the walk's length runs BEFORE the `as usize` cast: on
/// `wasm32-unknown-unknown` `usize` is 32-bit, so an ordinal at or beyond
/// 2^32 would truncate to a wrong-but-valid index instead of failing with
/// the stale-reference signature — the guard keeps the failure structural
/// on every target (the battery above has already proven the ordinal
/// non-negative, so a passing comparison bounds the cast losslessly).
fn resolve_ordinal<T>(
    kind: &str,
    ordinal: i64,
    walk_len: usize,
    resolve: impl FnOnce() -> T,
) -> Result<T, KernelError> {
    if ordinal >= walk_len as i64 {
        return Err(KernelError::invalid_input(format!(
            "{kind} ordinal {ordinal} names nothing in the target's topology snapshot ({walk_len} {kind}s)"
        )));
    }
    Ok(resolve())
}

/// `solid.topology`: the whole snapshot with per-entity geometry — the
/// persistent-identity layer's enumeration. Result:
/// `{"faces": [{"ordinal", "names": [..], "area", "centroid": [x,y,z]}],
/// "edges": [{"ordinal", "length", "faces": [face-ordinal, ...],
/// "vertices": [vertex-ordinal, ...]}],
/// "vertices": [{"ordinal", "position": [x,y,z]}]}` — occurrence-collapsed
/// (each face, edge and vertex once), ordinals numbered per kind in walk
/// order, names carried as the `feature.face` strings the stored faces
/// wear. An edge's `faces` lists every face using it in coedge order — two
/// for a solid's ordinary edge, the same face twice at a seam, one at a
/// pole (a degenerate edge, whose length is 0) — and its `vertices` the
/// sorted, deduplicated ordinals of its end vertices (one at a closed
/// circular edge), the adjacency the identity layer derives vertex names
/// and edge tie-break keys from.
pub fn topology(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: SolidArgs = parse_args(args)?;
    let brep = arena.get(args.solid)?;
    let faces: Vec<Value> = brep
        .face_ids()
        .map(|f| {
            let centroid = springrep::measure::face_centroid(brep, f);
            // `FaceName`'s Display is the `feature.face` string.
            let names: Vec<String> = brep.face(f).names.iter().map(|n| n.to_string()).collect();
            json!({
                "ordinal": f.index(),
                "names": names,
                "area": springrep::measure::face_area(brep, f),
                "centroid": [centroid.x, centroid.y, centroid.z],
            })
        })
        .collect();
    let edges: Vec<Value> = brep
        .edge_ids()
        .map(|e| {
            let mut users: Vec<usize> = Vec::new();
            let mut ends: Vec<usize> = Vec::new();
            for &c in brep.edge_uses(e).iter() {
                users.push(brep.coedge_face(c).index());
                ends.push(brep.coedge_start(c).index());
                ends.push(brep.coedge_end(c).index());
            }
            // `faces` keeps the coedge order (it carries the seam's
            // repetition); `vertices` is sorted + deduplicated — an
            // adjacency SET, the same order every rebuild discovers.
            ends.sort_unstable();
            ends.dedup();
            json!({
                "ordinal": e.index(),
                "length": springrep::measure::edge_length(brep, e),
                "faces": users,
                "vertices": ends,
            })
        })
        .collect();
    let vertices: Vec<Value> = brep
        .vertex_ids()
        .map(|v| {
            let point = brep.vertex(v).point;
            json!({
                "ordinal": v.index(),
                "position": [point.x, point.y, point.z],
            })
        })
        .collect();
    Ok(json!({ "faces": faces, "edges": edges, "vertices": vertices }))
}
