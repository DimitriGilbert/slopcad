//! The primitive solids. Every placement mirrors the contract's canonical
//! millimetre space exactly (`contract.ts`, "Placement conventions"):
//! the frame is the world frame, the box's min corner and the swept
//! primitives' `z = 0` footing sit at the origin, the sphere and ellipsoid
//! are origin-centred, the torus rings the +z axis.

use serde::Deserialize;
use serde_json::Value;
use springrep::math::{Frame, Vec3};

use super::{finite, insert_solid};
use crate::arena::Arena;
use crate::error::KernelError;
use crate::protocol::parse_args;

/// `createBox`'s input: extents along x, y, z; min corner at the origin,
/// occupying `[0,width] × [0,depth] × [0,height]`.
#[derive(Deserialize)]
struct BoxArgs {
    width: f64,
    depth: f64,
    height: f64,
    /// The optional contract `featureId` (SpringRep names faces after their
    /// constructing feature); absent, the op's own name is used.
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

/// `createCylinder`'s input: on the +z axis from `z = 0` to `z = height`.
#[derive(Deserialize)]
struct CylinderArgs {
    radius: f64,
    height: f64,
    /// The optional contract `featureId`; absent, the op's own name is used.
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

/// `createCone`'s input: the frustum's radii at `z = 0` and `z = height`.
#[derive(Deserialize)]
struct ConeArgs {
    #[serde(rename = "bottomRadius")]
    bottom_radius: f64,
    #[serde(rename = "topRadius")]
    top_radius: f64,
    height: f64,
    /// The optional contract `featureId`; absent, the op's own name is used.
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

/// `createSphere`'s input: centred at the origin.
#[derive(Deserialize)]
struct SphereArgs {
    radius: f64,
    /// The optional contract `featureId`; absent, the op's own name is used.
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

/// The ellipsoid's semi-axes along x, y, z (origin-centred). The contract
/// has no solid-primitive ellipsoid input; the field names follow the
/// ellipse-segment convention (`radiusX`/`radiusY`) extended with `radiusZ`.
#[derive(Deserialize)]
struct EllipsoidArgs {
    #[serde(rename = "radiusX")]
    radius_x: f64,
    #[serde(rename = "radiusY")]
    radius_y: f64,
    #[serde(rename = "radiusZ")]
    radius_z: f64,
    /// The optional contract `featureId`; absent, the op's own name is used.
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

/// The ring torus about the +z axis: `majorRadius` the tube centre circle's
/// radius, `minorRadius` the tube's (SpringRep requires `minor < major`).
/// Field names follow the contract's sheet-torus convention.
#[derive(Deserialize)]
struct TorusArgs {
    #[serde(rename = "majorRadius")]
    major_radius: f64,
    #[serde(rename = "minorRadius")]
    minor_radius: f64,
    /// The optional contract `featureId`; absent, the op's own name is used.
    #[serde(default, rename = "featureId")]
    feature_id: Option<String>,
}

pub fn r#box(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: BoxArgs = parse_args(args)?;
    let feature = args.feature_id.unwrap_or_else(|| "box".to_string());
    let size = Vec3::new(
        finite("width", args.width)?,
        finite("depth", args.depth)?,
        finite("height", args.height)?,
    );
    let brep = springrep::primitive::block(&Frame::WORLD, size, &feature)?;
    insert_solid(arena, brep)
}

pub fn cylinder(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: CylinderArgs = parse_args(args)?;
    let feature = args.feature_id.unwrap_or_else(|| "cylinder".to_string());
    let radius = finite("radius", args.radius)?;
    let height = finite("height", args.height)?;
    let brep = springrep::primitive::cylinder(&Frame::WORLD, radius, height, &feature)?;
    insert_solid(arena, brep)
}

pub fn cone(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: ConeArgs = parse_args(args)?;
    let feature = args.feature_id.unwrap_or_else(|| "cone".to_string());
    let bottom = finite("bottomRadius", args.bottom_radius)?;
    let top = finite("topRadius", args.top_radius)?;
    let height = finite("height", args.height)?;
    let brep = springrep::primitive::cone(&Frame::WORLD, bottom, top, height, &feature)?;
    insert_solid(arena, brep)
}

pub fn sphere(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: SphereArgs = parse_args(args)?;
    let feature = args.feature_id.unwrap_or_else(|| "sphere".to_string());
    let radius = finite("radius", args.radius)?;
    let brep = springrep::primitive::sphere(&Frame::WORLD, radius, &feature)?;
    insert_solid(arena, brep)
}

pub fn ellipsoid(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: EllipsoidArgs = parse_args(args)?;
    let feature = args.feature_id.unwrap_or_else(|| "ellipsoid".to_string());
    let radii = Vec3::new(
        finite("radiusX", args.radius_x)?,
        finite("radiusY", args.radius_y)?,
        finite("radiusZ", args.radius_z)?,
    );
    let brep = springrep::primitive::ellipsoid(&Frame::WORLD, radii, &feature)?;
    insert_solid(arena, brep)
}

pub fn torus(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: TorusArgs = parse_args(args)?;
    let feature = args.feature_id.unwrap_or_else(|| "torus".to_string());
    let major = finite("majorRadius", args.major_radius)?;
    let minor = finite("minorRadius", args.minor_radius)?;
    let brep = springrep::primitive::torus(&Frame::WORLD, major, minor, &feature)?;
    insert_solid(arena, brep)
}
