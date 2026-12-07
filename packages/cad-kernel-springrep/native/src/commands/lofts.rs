//! The loft: `loft.solid` — the contract's `ProfileLoftInput`, an ORDERED
//! collection of at least two sections (each a closed profile loop at its
//! station `z` along the local z axis) lofted into one solid, then placed by
//! the shared placement. The contract's semantics are the RULED vertex morph
//! (index correspondence on the chord polygons), so `ruled` defaults to
//! `true`; `ruled: false` is the wrapper's documented extension exposing
//! SpringRep's smooth B-spline skinning across the sections (the adapter
//! never sends it for contract lofts).
//!
//! The collection battery runs BEFORE any geometry: at least two sections;
//! each member loop individually valid (the shared profile battery); the
//! stations strictly increasing along the list; and the sections'
//! chord-polygon vertex counts equal (the contract's vertex-count
//! correspondence rule — counted at the shared 0.1 rad deflection by the
//! parser's exact `tessellateProfileLoop` port). Incompatible collections
//! answer `kernel/invalid-input` (the adapter refines to the contract's
//! `loft-incompatible-profiles` / `loft-unordered-stations` classes);
//! SpringRep's own loft errors (degenerate spans, unordered parallel
//! planes) surface verbatim through the same code.

use serde::Deserialize;
use serde_json::Value;
use springrep::loft::Section;
use springrep::math::{Frame, Vec3};

use super::{PlacementArgs, finite, insert_solid};
use crate::arena::Arena;
use crate::error::KernelError;
use crate::profile::{SegmentArgs, chord_vertex_count, parse_single_loop};
use crate::protocol::parse_args;

/// One section of the loft over the wire: the contract's
/// `ProfileLoftSectionInput` — a closed profile loop lifted to station `z`
/// along the local z axis.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoftSectionArgs {
    #[serde(rename = "loop")]
    loop_: Vec<SegmentArgs>,
    z: f64,
}

/// `loft.solid`'s input: the contract's `ProfileLoftInput` — the ordered
/// sections, the placement, the optional sheet decline flag (the product
/// would be an open ruled wall — this wrapper builds closed solids only),
/// the optional `ruled` correspondence flag (default `true`, the contract's
/// ruled morph), the featureId.
#[derive(Deserialize)]
struct LoftArgs {
    sections: Vec<LoftSectionArgs>,
    #[serde(default)]
    ruled: Option<bool>,
    placement: PlacementArgs,
    #[serde(default)]
    sheet: Option<bool>,
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

pub fn loft(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: LoftArgs = parse_args(args)?;
    if args.sheet == Some(true) {
        return Err(KernelError::new(
            crate::error::codes::UNSUPPORTED,
            "the springrep wrapper builds closed solids only: a sheet extrude/revolve/sweep/loft declines (the sheets capability is false)",
        ));
    }
    if args.sections.len() < 2 {
        return Err(KernelError::invalid_input(
            "a loft needs at least two sections",
        ));
    }
    let feature = args.feature_id.unwrap_or_else(|| "loft".to_string());
    let mut counts = Vec::with_capacity(args.sections.len());
    let mut sections = Vec::with_capacity(args.sections.len());
    for (i, section) in args.sections.iter().enumerate() {
        let z = finite(&format!("sections[{i}].z"), section.z)?;
        let profile = parse_single_loop(&section.loop_).map_err(|error| {
            KernelError::invalid_input(format!("section {}: {}", i + 1, error.message))
        })?;
        // The loop already passed the battery above, so this cannot fail in
        // practice — the Result is threaded anyway so the tessellation port
        // never silently skips a segment.
        counts.push(chord_vertex_count(&section.loop_)?);
        // Each section's plane: the local XY frame lifted to its station z.
        sections.push(Section::new(profile, Frame::WORLD.translated(Vec3::new(0.0, 0.0, z))));
    }
    if let Some(pair) = counts.iter().enumerate().find(|(_, count)| **count != counts[0]) {
        let (index, count) = pair;
        return Err(KernelError::invalid_input(format!(
            "the sections' chord polygons cannot be put in vertex correspondence (section {} carries {count} vertices, section 1 carries {} at the shared angular deflection) — callers morph the loops to matching counts BEFORE the kernel",
            index + 1,
            counts[0]
        )));
    }
    let mut previous = sections[0].frame.origin.z;
    for section in &sections[1..] {
        let z = section.frame.origin.z;
        // The section order IS the loft direction: equal stations span zero
        // height, a list that folds back lofts a self-overlapping solid.
        if z <= previous {
            return Err(KernelError::invalid_input(format!(
                "the loft's stations must strictly increase along the ordered section list (station {z} does not rise past {previous})"
            )));
        }
        previous = z;
    }
    // The contract's loft IS the ruled vertex morph; `ruled: false` is the
    // wrapper's documented extension (SpringRep's smooth skinning).
    let ruled = args.ruled.unwrap_or(true);
    let placement = args.placement.transform()?;
    let brep = springrep::loft::loft(&sections, ruled, &feature)?;
    let mut placed = brep;
    placed.transform(&placement);
    insert_solid(arena, placed)
}
