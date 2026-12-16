# Rust Clean Code Checklist

> Applies when creating or reviewing any `*.rs`, `Cargo.toml`, or Rust sidecar module.

---

## 1. Zero Panics in Production (`unwrap_used`, `expect_used`, `panic`) (CRITICAL)

Never use `.unwrap()`, `.expect()`, `panic!()`, `todo!()`, or `unreachable!()` in non-test code. Always return `Result<T, DomainError>` / `Option<T>` and propagate errors with `?`.

- **❌ Incorrect:**
  ```rust
  let file_str = path.to_str().unwrap();
  let val: Value = serde_json::from_str(&raw).expect("valid json");
  ```
- **✅ Correct:**
  ```rust
  let file_str = path.to_str().ok_or(SandboxPathError::InvalidFilename)?;
  let val: Value = serde_json::from_str(&raw).map_err(|e| EtlError::InvalidInput(e.to_string()))?;
  ```

---

## 2. Make Invalid States Unrepresentable & Domain Errors (HIGH)

Model domain variants and error categories with typed `enum`s implementing `Display + std::error::Error`, never raw `String` errors or boolean flags splitting unrelated behavior.

- **❌ Incorrect:**
  ```rust
  pub fn resolve_path(base: &Path, file: &str, is_strict: bool) -> Result<PathBuf, String> { /* ... */ }
  ```
- **✅ Correct:**
  ```rust
  #[derive(Debug, PartialEq, Eq)]
  pub enum SandboxPathError { InvalidTurnId, InvalidFilename, TraversalDetected, IoError(String) }
  ```

---

## 3. Borrow Over Clone (`&str`, `&Path`, `&[T]`) (HIGH)

Read-only functions must borrow (`&str`, `&Path`, `&[T]`) instead of demanding owned `String` / `Vec<T>` or calling `.clone()` unnecessarily.

- **❌ Incorrect:**
  ```rust
  fn validate_turn_id(turn_id: String) -> Result<String, SandboxPathError> { /* ... */ }
  ```
- **✅ Correct:**
  ```rust
  pub fn validate_turn_id(turn_id: &str) -> Result<&str, SandboxPathError> { /* ... */ }
  ```

---

## 4. Safety, Sandboxing & Zero `unsafe` (CRITICAL)

- Keep `unsafe_code = "forbid"` in `Cargo.toml` (`[lints.rust]`).
- Canonicalize every filesystem path against a validated turn directory before opening/writing; reject `..`, NUL bytes, and symlink escapes.
- Keep functions `<= 60` lines, arguments `<= 4` (use an options `struct` beyond 4), and avoid `println!` / `eprintln!` in favor of `tracing`.

---

## 5. Compiler & Linter Verification Gate (MANDATORY)

Before completing any Rust phase, verify all three gates pass with zero warnings:
1. `cargo fmt --check`
2. `cargo clippy --all-targets -- -D warnings`
3. `cargo test`
