//! The JSON command protocol: the request envelope, the response shapes, and
//! the argument parsing that turns a `serde_json::Value` into a command's
//! typed arguments (any shape failure is the caller's, so it surfaces as
//! `kernel/invalid-request`).

use serde::Deserialize;
use serde_json::{Value, json};

use crate::error::{KernelError, codes};

/// The request envelope every command arrives in.
#[derive(Deserialize)]
pub struct Request {
    /// The dotted op name (`"primitive.box"`, `"measure.volume"`, ...).
    pub op: String,
    /// The op's arguments; ops without arguments may omit the field.
    #[serde(default)]
    pub args: Value,
}

/// Serializes a success response: `{"ok": true, "result": ...}`.
pub fn ok_response(result: Value) -> String {
    json!({ "ok": true, "result": result }).to_string()
}

/// Serializes a failure response: `{"ok": false, "error": {code, message}}`.
pub fn error_response(code: &str, message: impl std::fmt::Display) -> String {
    json!({
        "ok": false,
        "error": { "code": code, "message": message.to_string() },
    })
    .to_string()
}

/// Deserializes a command's arguments, mapping any shape failure onto
/// `kernel/invalid-request` with serde's own detail.
pub fn parse_args<T: for<'de> Deserialize<'de>>(args: &Value) -> Result<T, KernelError> {
    serde_json::from_value(args.clone()).map_err(|error| {
        KernelError::new(codes::INVALID_REQUEST, format!("malformed arguments: {error}"))
    })
}
