//! The booleans, over the contract's operand shapes: `union` and
//! `intersect` take an operand list (two or more), `difference` a target
//! plus at least one tool. Disjoint intersections yield the empty solid,
//! which SpringRep represents as an arena with no solids — kept as a real
//! handle (the contract: volume 0, empty soup, `bounds` failing).

use serde::Deserialize;
use serde_json::Value;
use springrep::topo::Brep;

use super::insert_solid;
use crate::arena::Arena;
use crate::error::KernelError;
use crate::protocol::parse_args;

/// The operand list of `boolean.union` and `boolean.intersection`.
#[derive(Deserialize)]
struct OperandsArgs {
    operands: Vec<u32>,
}

/// `boolean.difference`'s input: the target and the tools taken away.
#[derive(Deserialize)]
struct DifferenceArgs {
    target: u32,
    tools: Vec<u32>,
}

pub fn union(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: OperandsArgs = parse_args(args)?;
    if args.operands.len() < 2 {
        return Err(KernelError::invalid_input(
            "boolean.union needs two or more operands",
        ));
    }
    let operands = solid_refs(arena, &args.operands)?;
    let joined = springrep::boolean::union_all(&operands)?;
    insert_solid(arena, joined)
}

pub fn difference(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: DifferenceArgs = parse_args(args)?;
    if args.tools.is_empty() {
        return Err(KernelError::invalid_input(
            "boolean.difference needs at least one tool",
        ));
    }
    let operands = solid_refs(arena, &[args.target])?;
    let tools = solid_refs(arena, &args.tools)?;
    let cut = springrep::boolean::difference_all(operands[0], &tools)?;
    insert_solid(arena, cut)
}

pub fn intersection(arena: &mut Arena, args: &Value) -> Result<Value, KernelError> {
    let args: OperandsArgs = parse_args(args)?;
    if args.operands.len() < 2 {
        return Err(KernelError::invalid_input(
            "boolean.intersection needs two or more operands",
        ));
    }
    let operands = solid_refs(arena, &args.operands)?;
    // SpringRep pairs booleans (a, b); the n-ary intersection folds
    // pairwise, starting from an owned copy so the accumulator can leave
    // the arena's borrow behind (arity ≥ 2 was checked above).
    let folded = operands[1..]
        .iter()
        .try_fold(Brep::clone(operands[0]), |acc, &next| {
            springrep::boolean::intersection(&acc, next).map_err(KernelError::from)
        })?;
    insert_solid(arena, folded)
}

/// Borrows every operand the handles name, failing on the first unknown one.
fn solid_refs<'a>(
    arena: &'a Arena,
    ids: &[u32],
) -> Result<Vec<&'a Brep>, KernelError> {
    ids.iter().map(|&id| arena.get(id)).collect()
}
