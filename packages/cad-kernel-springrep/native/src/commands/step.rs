//! The STEP exchange family: `step.write` and `step.read` — file exchange in
//! SpringRep's own AP214 writer and reader (millimetres and radians; the
//! units this wrapper speaks everywhere).
//!
//! ## `step.write` — solids to one AP214 part
//!
//! The named solids are gathered into the ONE body `springrep::step::write`
//! takes (one part, every solid of the body written once; a repeated id is a
//! caller's deliberate duplicate and becomes distinct solids of the file).
//! Faces are written "named by the names they carry", so names survive
//! round-trips through this kernel, and the reader of a file this kernel
//! wrote (`WRITER` marks the file header's originating system) restores them
//! verbatim. Writing a SHEET (a body with faces in no solid) is SpringRep's
//! own structured refusal, mapped verbatim.
//!
//! Naming: the part is named by `name`; there is NO `featureId` — the write
//! names no new feature (it renames nothing, drops nothing), so a non-null
//! `featureId` declines `kernel/unsupported` rather than being silently
//! ignored (the `sheet.fromFaces` discipline: naming nothing is never
//! silently dropped).
//!
//! ## `step.read` — one AP214 file to solids
//!
//! `springrep::step::read` builds every valid solid of the file into one
//! `Import`; the wrapper splits that body into one arena handle per imported
//! solid (`boolean::solids_of`, the same walk `read_part` uses for its
//! pieces) and surfaces ALL of the import honestly:
//!
//! - `solids` — one entry per valid solid, in the file's placement order:
//!   `{"solid": <id>, "faces": <count>, "healed": <bool>}`. `healed` is true
//!   exactly when healing MOVED that solid's geometry to close it (the
//!   `Import::healed` reports; a solid kept with local tolerances, or one
//!   that passes through itself, is reported as it stands and heals nothing).
//! - `rejected` — every rejection reason verbatim (`"#<step-id>: <error>"`),
//!   alongside the valid solids when the read was partial.
//! - `unioned` — `read_part`'s union of the valid pieces: the same single
//!   handle when one solid survived (the union IS that piece — no second,
//!   identical handle), otherwise a fresh handle holding the `union_all` of
//!   the pieces (which may still hold several solids when they are disjoint).
//!
//! A read with NO valid solid is the structured `kernel/step-empty` failure
//! — the rejection reasons (or SpringRep's own "the file holds no solids")
//! ride the message verbatim; a read that could not even be parsed maps
//! through the ordinary table (`kernel/invalid-input` for SpringRep's
//! `InvalidInput`, …). Faces of FOREIGN files (anything not written by this
//! kernel) are named `<featureId>.face_<i>`, numbered in placement order;
//! absent, the op's own name `step.read` is the feature. Faces of files this
//! kernel wrote keep their own names and ignore the feature.

use serde::Deserialize;
use serde_json::{Value, json};
use springrep::topo::Brep;

use crate::arena::Arena;
use crate::error::{KernelError, codes};
use crate::protocol::parse_args;

/// `step.write`'s input: the solids to write (at least one), the part's
/// product name, and the declined `featureId`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteArgs {
    solids: Vec<u32>,
    name: String,
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

/// `step.read`'s input: the STEP file text and the optional feature foreign
/// faces are named after.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadArgs {
    text: String,
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

/// `step.write`: gathers the named solids into one body and writes it as one
/// AP214 part. Result: `{"text": <the STEP file>}`.
pub fn write(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: WriteArgs = parse_args(args)?;
    if args.solids.is_empty() {
        return Err(KernelError::invalid_input(
            "solids must carry at least one solid id",
        ));
    }
    if args.name.is_empty() {
        return Err(KernelError::invalid_input(
            "name must be a non-empty product name",
        ));
    }
    if let Some(feature) = &args.feature_id {
        return Err(KernelError::new(
            codes::UNSUPPORTED,
            format!(
                "step.write names no feature: the written faces keep the names they carry and the part is named by `name`, not by featureId {feature:?}"
            ),
        ));
    }
    // The one body the writer takes: every named solid appended in the
    // caller's order (an unknown id fails before anything is gathered).
    let mut part = Brep::new();
    for &id in &args.solids {
        let brep = arena.get(id)?;
        part.append(brep);
    }
    let text = springrep::step::write(&part, &args.name)?;
    Ok(json!({ "text": text }))
}

/// `step.read`: splits an `Import` into per-solid arena handles with the
/// healing flags, the verbatim rejection reasons, and `read_part`'s union.
/// Result: `{"solids": [{"solid", "faces", "healed"}...], "rejected": [...],
/// "unioned": <id>}`.
pub fn read(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: ReadArgs = parse_args(args)?;
    if args.text.is_empty() {
        return Err(KernelError::invalid_input(
            "text must be a non-empty STEP file",
        ));
    }
    let feature = args.feature_id.unwrap_or_else(|| "step.read".to_string());
    let import = springrep::step::read(args.text.as_bytes(), &feature)?;
    let brep = &import.brep;
    let solid_ids: Vec<_> = brep.solid_ids().collect();
    if solid_ids.is_empty() {
        // Nothing valid came out: the honest structured verdict, with every
        // rejection reason (or SpringRep's own no-solids wording) verbatim.
        let detail = if import.rejected.is_empty() {
            "the STEP file holds no solids".to_string()
        } else {
            format!(
                "the STEP file holds no valid kernel solid: {}",
                import.rejected.join("; ")
            )
        };
        return Err(KernelError::new(codes::STEP_EMPTY, detail));
    }
    // One piece per imported solid — the exact split `read_part` feeds its
    // union (the same `solids_of` walk), so `unioned` is genuinely that
    // union, not a re-derivation.
    let pieces: Vec<Brep> = solid_ids
        .iter()
        .map(|&s| springrep::boolean::solids_of(brep, &[s]))
        .collect();
    // The multi-piece union computes BEFORE any handle is minted, so a
    // failed union leaves nothing behind. A single piece IS the union
    // (`read_part` clones it): no second, identical handle.
    let unioned_body = match pieces.len() {
        1 => None,
        _ => Some(springrep::boolean::union_all(
            &pieces.iter().collect::<Vec<_>>(),
        )?),
    };
    let mut entries = Vec::with_capacity(pieces.len());
    let mut ids = Vec::with_capacity(pieces.len());
    for (i, piece) in pieces.into_iter().enumerate() {
        let faces = piece.face_count();
        let id = arena.insert(piece)?;
        ids.push(id);
        let healed = import.healed.iter().any(|h| h.index == i);
        entries.push(json!({ "solid": id, "faces": faces, "healed": healed }));
    }
    let unioned = match unioned_body {
        Some(body) => arena.insert(body)?,
        None => ids[0],
    };
    Ok(json!({
        "solids": entries,
        "rejected": import.rejected,
        "unioned": unioned,
    }))
}
