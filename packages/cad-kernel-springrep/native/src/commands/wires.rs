//! The wire ops: `wire.create` and `wire.dispose`, over the wrapper's own
//! wire arena (a SEPARATE handle space from the solids' — a wire id names a
//! wire and a solid id names a solid, never each other).
//!
//! ## The wire vocabulary (an honest subset, stated up front)
//!
//! The contract's `wire` op consumes the shared `SerializedCurve` payload
//! and answers its DETERMINISTIC station polyline — pure float64 math that
//! "no engine participates" in (the contract's own words: the shared
//! `curve-geometry.ts` derivation is byte-identical across kernels BY
//! CONSTRUCTION). This wrapper therefore does not re-derive spline knots,
//! helix stations, or equation ASTs: `wire.create` consumes the already
//! canonicalized STATION POLYLINE (the contract's `KernelWire.polyline`
//! form) and is where the adapter lands after running the shared payload
//! battery and the deterministic station walk itself. `wire.create` answers
//! the full `KernelWire` shape — the polyline (echo), one chain, the chord-
//! sum length, and the bounds — plus the wire handle `sweep.sweepWire`
//! consumes. For curve payloads whose length has a closed form (the
//! untapered helix), the adapter substitutes that value; the wrapper's
//! `length` stays what it honestly is: the stored polyline's own chord sum.
//!
//! Battery: at least two stations, every component finite, consecutive
//! stations distinct (a zero-length chord carries no geometry and would
//! degenerate the sweep transport). `wire.dispose` mirrors
//! `solid.dispose`: it never fails, and disposed handles are never reused.

use serde::Deserialize;
use serde_json::{Value, json};

use crate::arena::{Arena, WirePoint};
use crate::error::KernelError;
use crate::protocol::parse_args;

/// `wire.create`'s input: the wire's station polyline (mm), the canonical
/// `KernelWire.polyline` form.
#[derive(Deserialize)]
struct WireCreateArgs {
    points: Vec<WirePoint>,
}

/// `wire.dispose`'s input: the wire handle to release.
#[derive(Deserialize)]
struct WireDisposeArgs {
    wire: u32,
}

/// Mints a wire: validates the polyline, stores it in the wire arena, and
/// answers the `KernelWire` shape plus the new handle. (The solid arena is
/// in the signature for dispatch uniformity; wire creation touches only the
/// wire arena.)
pub fn create(_arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: WireCreateArgs = parse_args(args)?;
    if args.points.len() < 2 {
        return Err(KernelError::invalid_input(
            "a wire needs at least two stations",
        ));
    }
    for (i, point) in args.points.iter().enumerate() {
        for (axis, value) in point.iter().enumerate() {
            if !value.is_finite() {
                return Err(KernelError::invalid_input(format!(
                    "points[{i}][{axis}] must be finite, got {value}"
                )));
            }
        }
        if i > 0 {
            let previous = args.points[i - 1];
            let zero = previous[0] == point[0]
                && previous[1] == point[1]
                && previous[2] == point[2];
            if zero {
                return Err(KernelError::invalid_input(format!(
                    "points[{i}] repeats the previous station — consecutive stations must be distinct"
                )));
            }
        }
    }
    let mut length = 0.0;
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for point in &args.points {
        for axis in 0..3 {
            min[axis] = min[axis].min(point[axis]);
            max[axis] = max[axis].max(point[axis]);
        }
    }
    for chord in args.points.windows(2) {
        length += ((chord[1][0] - chord[0][0]).powi(2)
            + (chord[1][1] - chord[0][1]).powi(2)
            + (chord[1][2] - chord[0][2]).powi(2))
        .sqrt();
    }
    let polyline: Vec<Value> = args
        .points
        .iter()
        .map(|point| json!([point[0], point[1], point[2]]))
        .collect();
    let chains = vec![Value::Array(polyline.clone())];
    let id = crate::arena::with_wires(|wires| wires.insert(args.points.clone()))?;
    Ok(json!({
        "wire": id,
        "polyline": polyline,
        "chains": chains,
        "length": length,
        "bounds": { "min": min, "max": max },
    }))
}

/// Releases a wire handle's stored polyline. Never fails: an unknown (or
/// already disposed) handle answers `{"ok": true, "result": {}}` all the
/// same (the `solid.dispose` convention).
pub fn dispose(_arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: WireDisposeArgs = parse_args(args)?;
    crate::arena::with_wires(|wires| {
        wires.remove(args.wire);
        Ok(json!({}))
    })
}
