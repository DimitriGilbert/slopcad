//! The whole-solid modifiers: `solid.transform` and `solid.mirror`.
//! Both mint a NEW solid and leave the source untouched (the contract
//! returns a `KernelSolid` per call; the source handle stays alive — the
//! Manifold adapter's session-ownership precedent). The application order is
//! the contract's `TransformInput` order: `p ↦ s·R·p + t` — the rotation
//! about the world-origin axis first, the uniform scale about the world
//! origin composed with it, the translation last.

use serde::Deserialize;
use serde_json::Value;
use springrep::math::{Transform, Vec3};

use super::{RotationArgs, finite, insert_solid, normalized_axis};
use crate::arena::Arena;
use crate::error::KernelError;
use crate::protocol::parse_args;

/// `TransformInput` over the wire: the translation components plus the
/// optional rotation and the optional strictly-positive uniform scale.
#[derive(Deserialize)]
struct TransformArgs {
    solid: u32,
    x: f64,
    y: f64,
    z: f64,
    #[serde(default)]
    rotation: Option<RotationArgs>,
    #[serde(default)]
    scale: Option<f64>,
}

/// `MirrorInput` over the wire: the plane's normal axis and its signed
/// position along it (`c ↦ 2·offset − c` on that axis).
#[derive(Deserialize)]
struct MirrorArgs {
    solid: u32,
    axis: MirrorAxis,
    offset: f64,
}

/// The world axis a mirror plane stands perpendicular to.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum MirrorAxis {
    X,
    Y,
    Z,
}

pub fn transform(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: TransformArgs = parse_args(args)?;
    let translation = Vec3::new(
        finite("x", args.x)?,
        finite("y", args.y)?,
        finite("z", args.z)?,
    );
    let rotation = match &args.rotation {
        Some(rotation) => {
            let angle = finite("rotation.angle", rotation.angle)?;
            let axis = normalized_axis(&rotation.axis)?;
            Some(Transform::rotation(Vec3::ZERO, axis, angle))
        }
        None => None,
    };
    let scale = match args.scale {
        Some(scale) => {
            let scale = finite("scale", scale)?;
            // The contract: a non-positive or non-finite factor rejects
            // before any geometry runs; exactly 1 is the identity scale.
            if scale <= 0.0 {
                return Err(KernelError::invalid_input(
                    "scale must be a strictly positive number",
                ));
            }
            Some(scale)
        }
        None => None,
    };
    let mut moved = arena.get(args.solid)?.clone();
    match (rotation, scale) {
        // The identity scale: the rigid transform (rotation then translation).
        (Some(rotation), None | Some(1.0)) => {
            moved.transform(&Transform::rigid(rotation.r, translation)?);
        }
        (None, None | Some(1.0)) => {
            moved.transform(&Transform::translation(translation));
        }
        // The scale rides the similarity transform: `m = s·R` is exactly the
        // uniform-scale-times-rotation SpringRep's `transform_similar` takes
        // (det > 0, so the winding stands untouched).
        (rotation, Some(scale)) => {
            let r = match rotation {
                Some(rotation) => rotation.r,
                None => Transform::IDENTITY.r,
            };
            let m = r.map(|row| row.map(|cell| scale * cell));
            moved.transform_similar(m, translation)?;
        }
    }
    insert_solid(arena, moved)
}

pub fn mirror(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: MirrorArgs = parse_args(args)?;
    let offset = finite("offset", args.offset)?;
    let mut reflected = arena.get(args.solid)?.clone();
    // The reflection through the plane `{axis coordinate = offset}`:
    // `p ↦ m·p + t` with `m` the −1 diagonal on that axis and `t` the
    // doubled offset — a negative-determinant similarity, which
    // `transform_similar` applies with its own winding correction.
    let mut m = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let mut t = Vec3::ZERO;
    match args.axis {
        MirrorAxis::X => {
            m[0][0] = -1.0;
            t.x = 2.0 * offset;
        }
        MirrorAxis::Y => {
            m[1][1] = -1.0;
            t.y = 2.0 * offset;
        }
        MirrorAxis::Z => {
            m[2][2] = -1.0;
            t.z = 2.0 * offset;
        }
    }
    reflected.transform_similar(m, t)?;
    insert_solid(arena, reflected)
}
