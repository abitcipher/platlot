//! Device tokens and invite codes. Only SHA-256 hashes are stored, so a
//! database leak does not let anyone sync. Requests carry
//! `Authorization: Bearer <token>`.

use axum::extract::FromRequestParts;
use axum::http::header::AUTHORIZATION;
use axum::http::request::Parts;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::AppState;
use crate::error::ApiError;

/// Letters and digits that cannot be mistaken for each other (no 0/O, 1/I/L).
const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";

pub fn sha256(text: &str) -> Vec<u8> {
    Sha256::digest(text.as_bytes()).to_vec()
}

/// A new device token: 32 random bytes, hex.
pub fn new_token() -> String {
    let bytes: [u8; 32] = rand::random();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A new invite code like "K7MQ-X2PA-9RTD": easy to read out or type.
pub fn new_invite_code() -> String {
    let bytes: [u8; 12] = rand::random();
    let chars: Vec<char> = bytes
        .iter()
        .map(|b| CODE_ALPHABET[*b as usize % CODE_ALPHABET.len()] as char)
        .collect();
    chars
        .chunks(4)
        .map(|c| c.iter().collect::<String>())
        .collect::<Vec<_>>()
        .join("-")
}

/// An invite code as typed by a person: case, spaces and dashes don't matter.
pub fn normalize_code(code: &str) -> String {
    let clean: String = code
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect();
    clean
        .as_bytes()
        .chunks(4)
        .map(|c| String::from_utf8_lossy(c).into_owned())
        .collect::<Vec<_>>()
        .join("-")
}

/// The device a request comes from.
#[derive(Debug, Clone)]
pub struct Device {
    pub id: Uuid,
    pub workspace_id: Uuid,
    pub name: String,
    pub admin: bool,
}

impl FromRequestParts<AppState> for Device {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or_else(ApiError::unauthorized)?;
        let row: Option<(Uuid, Uuid, String, String)> = sqlx::query_as(
            "UPDATE device SET last_seen_at = now()
             WHERE token_sha256 = $1 AND revoked_at IS NULL
             RETURNING id, workspace_id, name, role",
        )
        .bind(sha256(token.trim()))
        .fetch_optional(&state.db)
        .await?;
        let (id, workspace_id, name, role) = row.ok_or_else(ApiError::unauthorized)?;
        Ok(Device {
            id,
            workspace_id,
            name,
            admin: role == "admin",
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_are_readable_and_typing_variants_match() {
        let code = new_invite_code();
        assert_eq!(code.len(), 14);
        assert!(
            code.chars()
                .all(|c| c == '-' || CODE_ALPHABET.contains(&(c as u8)))
        );
        assert_eq!(normalize_code(&code.to_lowercase().replace('-', " ")), code);
        assert_eq!(new_token().len(), 64);
    }
}
