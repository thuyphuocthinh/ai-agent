use std::fmt;
use std::path::{Component, Path, PathBuf};

const MAX_TURN_ID_LEN: usize = 128;

#[derive(Debug, PartialEq, Eq)]
pub enum SandboxPathError {
    InvalidTurnId,
    InvalidFilename,
    TraversalDetected,
    IoError(String),
}

impl fmt::Display for SandboxPathError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidTurnId => write!(f, "Invalid turnId: only [a-zA-Z0-9_-] allowed"),
            Self::InvalidFilename => write!(f, "Invalid filename inside turn artifacts directory"),
            Self::TraversalDetected => write!(f, "Path traversal outside turn sandbox rejected"),
            Self::IoError(msg) => write!(f, "Filesystem resolution failed: {msg}"),
        }
    }
}

impl std::error::Error for SandboxPathError {}

pub fn validate_turn_id(turn_id: &str) -> Result<&str, SandboxPathError> {
    let trimmed = turn_id.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_TURN_ID_LEN {
        return Err(SandboxPathError::InvalidTurnId);
    }
    let is_safe = trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if !is_safe {
        return Err(SandboxPathError::InvalidTurnId);
    }
    Ok(trimmed)
}

pub fn resolve_turn_dir(base_dir: &Path, turn_id: &str) -> Result<PathBuf, SandboxPathError> {
    let safe_turn = validate_turn_id(turn_id)?;
    let canonical_base = base_dir
        .canonicalize()
        .map_err(|e| SandboxPathError::IoError(e.to_string()))?;
    let turn_dir = canonical_base.join(safe_turn);
    if !turn_dir.exists() {
        return Err(SandboxPathError::IoError(format!(
            "Turn directory does not exist: {safe_turn}"
        )));
    }
    let canonical_turn = turn_dir
        .canonicalize()
        .map_err(|e| SandboxPathError::IoError(e.to_string()))?;
    if !canonical_turn.starts_with(&canonical_base) {
        return Err(SandboxPathError::TraversalDetected);
    }
    Ok(canonical_turn)
}

pub fn resolve_turn_file(
    base_dir: &Path,
    turn_id: &str,
    raw_filename: &str,
    must_exist: bool,
) -> Result<PathBuf, SandboxPathError> {
    let safe_turn = validate_turn_id(turn_id)?;
    let canonical_turn = resolve_turn_dir(base_dir, safe_turn)?;
    let safe_rel = strip_turn_container_prefix(raw_filename, safe_turn)?;
    let rel_path = Path::new(&safe_rel);

    for comp in rel_path.components() {
        match comp {
            Component::Normal(_) => {}
            _ => return Err(SandboxPathError::TraversalDetected),
        }
    }

    let candidate = canonical_turn.join(rel_path);
    if must_exist {
        let canonical_file = candidate
            .canonicalize()
            .map_err(|e| SandboxPathError::IoError(e.to_string()))?;
        if !canonical_file.starts_with(&canonical_turn) {
            return Err(SandboxPathError::TraversalDetected);
        }
        return Ok(canonical_file);
    }

    let parent = candidate
        .parent()
        .ok_or(SandboxPathError::InvalidFilename)?;
    let canonical_parent = parent
        .canonicalize()
        .map_err(|e| SandboxPathError::IoError(e.to_string()))?;
    if !canonical_parent.starts_with(&canonical_turn) {
        return Err(SandboxPathError::TraversalDetected);
    }
    Ok(candidate)
}

fn strip_turn_container_prefix(raw: &str, turn_id: &str) -> Result<String, SandboxPathError> {
    let normalized = raw.trim().replace('\\', "/");
    if normalized.is_empty() || normalized.contains('\0') {
        return Err(SandboxPathError::InvalidFilename);
    }
    let expected_prefix = format!("/tmp/artifacts/{turn_id}/");
    let stripped = normalized
        .strip_prefix(&expected_prefix)
        .unwrap_or(&normalized);
    if stripped.is_empty() || stripped.starts_with('/') {
        return Err(SandboxPathError::InvalidFilename);
    }
    Ok(stripped.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let dir = std::env::temp_dir().join(format!("{prefix}_{nanos}_{}", std::process::id()));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn rejects_invalid_turn_ids_and_traversal() {
        assert_eq!(validate_turn_id(""), Err(SandboxPathError::InvalidTurnId));
        assert_eq!(
            validate_turn_id("../other"),
            Err(SandboxPathError::InvalidTurnId)
        );
        assert_eq!(
            validate_turn_id("turn/1"),
            Err(SandboxPathError::InvalidTurnId)
        );
        assert_eq!(validate_turn_id("turn-123_ok"), Ok("turn-123_ok"));
    }

    #[test]
    fn resolves_container_prefix_and_blocks_parent_escape() {
        let base = TempDirGuard::new("sandbox_path_test");
        let turn_dir = base.0.join("turn-1");
        fs::create_dir_all(&turn_dir).unwrap();
        let csv_path = turn_dir.join("orders.csv");
        fs::write(&csv_path, "id\n1\n").unwrap();

        let resolved =
            resolve_turn_file(&base.0, "turn-1", "/tmp/artifacts/turn-1/orders.csv", true).unwrap();
        assert_eq!(resolved, csv_path.canonicalize().unwrap());

        let escaped = resolve_turn_file(&base.0, "turn-1", "../../etc/passwd", false);
        assert_eq!(escaped, Err(SandboxPathError::TraversalDetected));

        let abs_other = resolve_turn_file(&base.0, "turn-1", "/etc/passwd", false);
        assert_eq!(abs_other, Err(SandboxPathError::InvalidFilename));
    }
}
