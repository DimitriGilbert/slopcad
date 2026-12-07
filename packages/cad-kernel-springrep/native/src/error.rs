//! Structured kernel errors: the wrapper's own error type carrying the
//! `kernel/*` code the JSON protocol puts on the wire, and the mapping from
//! SpringRep's own `Error` enum onto those codes.

/// The stable error codes this wrapper puts on the wire. SpringRep errors map
/// onto the `kernel/<springrep-variant>` family one-to-one; the TS adapter
/// refines them into the contract's specific codes (see README's table).
pub mod codes {
    /// Malformed JSON, an unparseable argument shape, or an unknown op.
    pub const INVALID_REQUEST: &str = "kernel/invalid-request";
    /// SpringRep [`springrep::Error::InvalidInput`], or a wrapper-side input
    /// guard (non-finite number, zero rotation axis, bad solid id, arity).
    pub const INVALID_INPUT: &str = "kernel/invalid-input";
    /// SpringRep [`springrep::Error::Unsupported`].
    pub const UNSUPPORTED: &str = "kernel/unsupported";
    /// SpringRep [`springrep::Error::Numerical`], or a caught internal panic.
    pub const NUMERICAL: &str = "kernel/numerical";
    /// SpringRep [`springrep::Error::InvalidResult`].
    pub const INVALID_RESULT: &str = "kernel/invalid-result";
    /// SpringRep [`springrep::Error::Canceled`].
    pub const CANCELED: &str = "kernel/canceled";
    /// A face operation (move/replace) whose result would be no change at
    /// all — a zero or face-perpendicular displacement, a datum plane at the
    /// face's own station, a cut that removes nothing, or a collapse. The
    /// contract's own code-table entry: a RESULT refusal, not an input
    /// error, so it is emitted directly rather than refined by the adapter.
    pub const FACEOP_FAILED: &str = "kernel/faceop-failed";
    /// A section plane that misses or grazes the target — no cross-section
    /// face exists. The contract's own code-table entry, emitted directly.
    pub const SECTION_EMPTY: &str = "kernel/section-empty";
    /// Bounds requested of an empty solid (SpringRep returns a degenerate
    /// box whose coordinates cannot cross the JSON boundary).
    pub const BOUNDS_EMPTY: &str = "kernel/bounds-empty";
    /// A STEP read that yielded no valid kernel solid at all: every solid in
    /// the file was rejected (the reasons ride the error message verbatim) or
    /// the file holds none. A read with SOME valid solids never lands here —
    /// partial results carry the valid solids and the rejection reasons
    /// together.
    pub const STEP_EMPTY: &str = "kernel/step-empty";
    /// The solid arena's `u32` handle space is exhausted (handles are minted
    /// monotonically and never reused).
    pub const ARENA_EXHAUSTED: &str = "kernel/arena-exhausted";
}

/// A structured failure: a stable `kernel/*` code plus SpringRep's detail.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KernelError {
    /// One of [`codes`]' constants.
    pub code: &'static str,
    /// The failure detail, SpringRep's message verbatim where one exists.
    pub message: String,
}

impl KernelError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        KernelError {
            code,
            message: message.into(),
        }
    }

    /// A wrapper-side input guard failure (the SpringRep `InvalidInput` code).
    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(codes::INVALID_INPUT, message)
    }
}

impl From<springrep::Error> for KernelError {
    fn from(error: springrep::Error) -> Self {
        // `springrep::Error` is `#[non_exhaustive]`: the final arm keeps a
        // future variant compilable, landing on `kernel/unsupported` with the
        // kernel's own display until the mapping is taught about it.
        match error {
            springrep::Error::InvalidInput(message) => {
                Self::new(codes::INVALID_INPUT, message)
            }
            springrep::Error::Unsupported(message) => {
                Self::new(codes::UNSUPPORTED, message)
            }
            springrep::Error::Numerical(message) => Self::new(codes::NUMERICAL, message),
            springrep::Error::InvalidResult(issues) => {
                Self::new(codes::INVALID_RESULT, issues.join("; "))
            }
            springrep::Error::Canceled => {
                Self::new(codes::CANCELED, "the operation was canceled")
            }
            other => Self::new(codes::UNSUPPORTED, other.to_string()),
        }
    }
}
