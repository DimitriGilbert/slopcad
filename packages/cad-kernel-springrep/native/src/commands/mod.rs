//! Command dispatch: the op-name table and the helpers every command family
//! shares. Each command takes the arena plus its already-envelope-parsed
//! arguments and returns the `result` JSON value.

pub mod blends;
pub mod booleans;
pub mod drawing;
pub mod edits;
pub mod lofts;
pub mod measures;
pub mod modifiers;
pub mod primitives;
pub mod sections;
pub mod sheets;
pub mod step;
pub mod sweeps;
pub mod topology;
pub mod wires;

use serde::Deserialize;
use serde_json::{Value, json};
use springrep::math::{Transform, Vec3};
use springrep::topo::Brep;

use crate::arena::Arena;
use crate::error::{KernelError, codes};
use crate::protocol::Request;

/// Dispatches one command from its JSON wire form to the op table.
/// Malformed envelopes and unknown op names are the caller's failure
/// (`kernel/invalid-request`); everything downstream maps onto the
/// `kernel/*` family in [`crate::error`].
pub fn dispatch(request: &str) -> Result<Value, KernelError> {
    let request: Request = serde_json::from_str(request).map_err(|error| {
        KernelError::new(codes::INVALID_REQUEST, format!("malformed request: {error}"))
    })?;
    crate::arena::with_arena(|arena| match request.op.as_str() {
        "primitive.box" => primitives::r#box(arena, &request.args),
        "primitive.cylinder" => primitives::cylinder(arena, &request.args),
        "primitive.cone" => primitives::cone(arena, &request.args),
        "primitive.sphere" => primitives::sphere(arena, &request.args),
        "primitive.ellipsoid" => primitives::ellipsoid(arena, &request.args),
        "primitive.torus" => primitives::torus(arena, &request.args),
        "solid.transform" => modifiers::transform(arena, &request.args),
        "solid.mirror" => modifiers::mirror(arena, &request.args),
        "boolean.union" => booleans::union(arena, &request.args),
        "boolean.difference" => booleans::difference(arena, &request.args),
        "boolean.intersection" => booleans::intersection(arena, &request.args),
        "measure.volume" => measures::volume(arena, &request.args),
        "measure.area" => measures::area(arena, &request.args),
        "measure.bounds" => measures::bounds(arena, &request.args),
        "measure.massProperties" => measures::mass_properties(arena, &request.args),
        "draw.hiddenLines" => drawing::hidden_lines(arena, &request.args),
        "solid.tessellate" => measures::tessellate(arena, &request.args),
        "solid.faceCount" => measures::face_count(arena, &request.args),
        "solid.dispose" => measures::dispose(arena, &request.args),
        "sweep.extrude" => sweeps::extrude(arena, &request.args),
        "sweep.revolve" => sweeps::revolve(arena, &request.args),
        "sweep.path" => sweeps::path(arena, &request.args),
        "sweep.helix" => sweeps::helix(arena, &request.args),
        "sweep.sweepWire" => sweeps::sweep_wire(arena, &request.args),
        "loft.solid" => lofts::loft(arena, &request.args),
        "solid.topology" => topology::topology(arena, &request.args),
        "blend.fillet" => blends::fillet(arena, &request.args),
        "blend.chamfer" => blends::chamfer(arena, &request.args),
        "edit.shell" => edits::shell(arena, &request.args),
        "solid.thicken" => edits::thicken(arena, &request.args),
        "edit.moveFace" => edits::move_face(arena, &request.args),
        "edit.replaceFace" => edits::replace_face(arena, &request.args),
        "edit.deleteFace" => edits::delete_face(arena, &request.args),
        "section" => sections::section(arena, &request.args),
        "sheet.fromFaces" => sheets::from_faces(arena, &request.args),
        "sheet.thicken" => sheets::thicken(arena, &request.args),
        "sheet.flipped" => sheets::flipped(arena, &request.args),
        "wire.create" => wires::create(arena, &request.args),
        "wire.dispose" => wires::dispose(arena, &request.args),
        "step.write" => step::write(arena, &request.args),
        "step.read" => step::read(arena, &request.args),
        other => Err(KernelError::new(
            codes::INVALID_REQUEST,
            format!("unknown op: {other}"),
        )),
    })
}

/// Guards a wire number against the non-finite values a JSON decoder with
/// extended number handling could deliver; SpringRep's own positivity checks
/// take over from here (`inf > 0` passes them but builds nothing honest).
pub(crate) fn finite(name: &str, value: f64) -> Result<f64, KernelError> {
    if value.is_finite() {
        Ok(value)
    } else {
        Err(KernelError::invalid_input(format!("{name} must be finite, got {value}")))
    }
}

/// Normalizes a dimensionless direction the finite-safe way: scaling by the
/// largest component's magnitude first keeps tiny-but-legal axes (whose
/// squared norm would underflow) and huge ones (whose squares would
/// overflow) exact. The failure messages carry `name` so each op's axis or
/// direction field is named in its own refusal.
pub(crate) fn normalized_direction(name: &str, vector: &[f64; 3]) -> Result<Vec3, KernelError> {
    let [x, y, z] = *vector;
    finite(&format!("{name}[0]"), x)?;
    finite(&format!("{name}[1]"), y)?;
    finite(&format!("{name}[2]"), z)?;
    let largest = x.abs().max(y.abs()).max(z.abs());
    if largest == 0.0 {
        return Err(KernelError::invalid_input(format!(
            "{name} must be a non-zero vector"
        )));
    }
    let scaled = Vec3::new(x / largest, y / largest, z / largest);
    scaled
        .unit()
        .ok_or_else(|| KernelError::invalid_input(format!("{name} must be a non-zero vector")))
}

/// Normalizes a dimensionless direction the finite-safe way: scaling by the
/// largest component's magnitude first keeps tiny-but-legal axes (whose
/// squared norm would underflow) and huge ones (whose squares would
/// overflow) exact.
pub(crate) fn normalized_axis(axis: &[f64; 3]) -> Result<Vec3, KernelError> {
    normalized_direction("rotation.axis", axis)
}

/// The contract's `RotationInput`: a dimensionless direction (normalized
/// here, so callers never pre-normalize) and the right-handed angle in
/// radians about it.
#[derive(Deserialize)]
pub(crate) struct RotationArgs {
    pub axis: [f64; 3],
    pub angle: f64,
}

/// The contract's `TranslationInput`: a translation vector (any finite
/// lengths, millimetres over the wire).
#[derive(Deserialize)]
pub(crate) struct TranslationArgs {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

/// The contract's `ProfilePlacementInput`: a rotation about the world origin
/// applied FIRST, then the translation — the same composition order
/// `TransformInput` pins.
#[derive(Deserialize)]
pub(crate) struct PlacementArgs {
    pub rotation: RotationArgs,
    pub translation: TranslationArgs,
}

impl PlacementArgs {
    /// Validates the placement (finite angle, a non-zero finite axis,
    /// finite translation components) and builds its rigid transform
    /// `p ↦ R·p + t` — the transform every profile op applies to its swept
    /// solid after building it in the local frame.
    pub(crate) fn transform(&self) -> Result<Transform, KernelError> {
        let angle = finite("placement.rotation.angle", self.rotation.angle)?;
        let axis = normalized_axis(&self.rotation.axis)?;
        let translation = Vec3::new(
            finite("placement.translation.x", self.translation.x)?,
            finite("placement.translation.y", self.translation.y)?,
            finite("placement.translation.z", self.translation.z)?,
        );
        let rotation = Transform::rotation(Vec3::ZERO, axis, angle);
        Transform::rigid(rotation.r, translation).map_err(KernelError::from)
    }
}

/// Stores a freshly built solid and answers the op with the new handle and
/// its face count — the uniform result shape of every solid-producing op.
pub(crate) fn insert_solid(arena: &mut Arena, brep: Brep) -> Result<Value, KernelError> {
    let faces = brep.face_count();
    let id = arena.insert(brep)?;
    Ok(json!({ "solid": id, "faces": faces }))
}
