//! The solid arena: kernel-side `Brep` storage keyed by monotonically
//! increasing `u32` handles — and the separate wire arena holding the
//! spine polylines the wire ops mint and `sweepWire` consumes. Single
//! owner, single thread (the wasm boundary is single-threaded by
//! construction); thread-locals keep the state without any `unsafe`.
//! The two handle spaces are independent: a wire id names a wire and a
//! solid id names a solid, never each other.

use std::cell::RefCell;
use std::collections::HashMap;

use springrep::topo::Brep;

use crate::error::{KernelError, codes};

/// The kernel-side solid store.
#[derive(Default)]
pub struct Arena {
    solids: HashMap<u32, Brep>,
    next_id: u32,
}

impl Arena {
    /// Stores `brep` under a fresh, never-reused handle, failing with
    /// `kernel/arena-exhausted` if the `u32` handle space runs out (handles
    /// are minted monotonically, so wrapping or aborting is never an
    /// option).
    pub fn insert(&mut self, brep: Brep) -> Result<u32, KernelError> {
        let id = self.next_id.checked_add(1).ok_or_else(|| {
            KernelError::new(
                codes::ARENA_EXHAUSTED,
                "solid handle space exhausted: u32 ids are minted monotonically and never reused",
            )
        })?;
        self.next_id = id;
        self.solids.insert(id, brep);
        Ok(id)
    }

    /// Borrows the solid a handle names, failing with `kernel/invalid-input`
    /// for a handle this arena never minted (or already disposed).
    pub fn get(&self, id: u32) -> Result<&Brep, KernelError> {
        self.solids.get(&id).ok_or_else(|| {
            KernelError::new(codes::INVALID_INPUT, format!("unknown solid id: {id}"))
        })
    }

    /// Drops a handle's kernel-side resources; unknown handles are fine
    /// (the contract's `dispose` never fails).
    pub fn remove(&mut self, id: u32) {
        self.solids.remove(&id);
    }
}

/// One 3D point of a wire spine's station polyline (mm).
pub type WirePoint = [f64; 3];

/// The kernel-side wire store: the deterministic station polylines the
/// `wire.create` op mints, keyed by their own monotonically increasing
/// `u32` handle space (independent of the solids' — the README documents
/// the split).
#[derive(Default)]
pub struct WireArena {
    wires: HashMap<u32, Vec<WirePoint>>,
    next_id: u32,
}

impl WireArena {
    /// Stores `polyline` under a fresh, never-reused handle (`kernel/
    /// arena-exhausted` when the `u32` space runs out, like the solids').
    pub fn insert(&mut self, polyline: Vec<WirePoint>) -> Result<u32, KernelError> {
        let id = self.next_id.checked_add(1).ok_or_else(|| {
            KernelError::new(
                codes::ARENA_EXHAUSTED,
                "wire handle space exhausted: u32 ids are minted monotonically and never reused",
            )
        })?;
        self.next_id = id;
        self.wires.insert(id, polyline);
        Ok(id)
    }

    /// Borrows the polyline a handle names, failing with
    /// `kernel/invalid-input` for a handle this arena never minted (or
    /// already disposed).
    pub fn get(&self, id: u32) -> Result<&Vec<WirePoint>, KernelError> {
        self.wires.get(&id).ok_or_else(|| {
            KernelError::new(codes::INVALID_INPUT, format!("unknown wire id: {id}"))
        })
    }

    /// Drops a handle's stored polyline; unknown handles are fine (the
    /// `wire.dispose` convention mirrors `solid.dispose`).
    pub fn remove(&mut self, id: u32) {
        self.wires.remove(&id);
    }
}

thread_local! {
    static ARENA: RefCell<Arena> = RefCell::new(Arena::default());
    static WIRES: RefCell<WireArena> = RefCell::new(WireArena::default());
}

/// Runs `f` with the thread's arena. Commands are sequential on one thread,
/// so the `RefCell` is never contended; a panicking command releases the
/// borrow on its way out (unwinding on the native target). On wasm32
/// `panic = "abort"` lowers to an unreachable trap the host CATCHES as a
/// `WebAssembly.RuntimeError` — the instance is NOT torn down, the borrow
/// flag stays set, and every subsequent `execute` on the same runtime fails
/// identically until the runtime is discarded (the poisoned-borrow hazard
/// `springrep-commands.ts` documents; the wrapper's own discipline is that
/// no malformed input ever panics, so the trap stays out of reach).
pub fn with_arena<R>(
    f: impl FnOnce(&mut Arena) -> Result<R, KernelError>,
) -> Result<R, KernelError> {
    ARENA.with_borrow_mut(f)
}

/// Runs `f` with the thread's wire arena (the same single-thread discipline
/// as [`with_arena`]; the two RefCells are distinct, so an op nesting both
/// — `sweepWire` reads wires and inserts a solid — never contends).
pub fn with_wires<R>(
    f: impl FnOnce(&mut WireArena) -> Result<R, KernelError>,
) -> Result<R, KernelError> {
    WIRES.with_borrow_mut(f)
}
