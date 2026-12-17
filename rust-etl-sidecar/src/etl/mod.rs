mod exporter;
pub(crate) mod loader;
pub mod macros;
pub mod pdf_table;
pub mod xml_invoice;

use std::fmt;
use std::path::Path;

use duckdb::types::ValueRef;
use duckdb::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::sandbox_path::{resolve_turn_file, SandboxPathError};

use self::exporter::{
    build_preview_json, build_transform_summary_json, write_error_rows_csv,
    write_transformed_output, TransformSummaryInput,
};
use self::loader::open_sandboxed_connection;

const MAX_QUERY_PREVIEW_ROWS: usize = 200;
pub(crate) const TRANSFORMED_MATRIX_FILE: &str = "transformed_matrix.json";
pub(crate) const ERROR_ROWS_FILE: &str = "error_rows.csv";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EtlQueryRequest {
    pub turn_id: String,
    pub sql: String,
    pub files: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EtlTransformRequest {
    pub turn_id: String,
    pub sql: String,
    pub error_sql: Option<String>,
    pub files: Option<Vec<String>>,
    pub output_mode: Option<OutputMode>,
    pub target_columns: Option<Vec<String>>,
    pub protected_formula_columns: Option<Vec<usize>>,
    pub source_file_label: Option<String>,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum OutputMode {
    #[default]
    Objects,
    #[serde(rename = "matrix_2d")]
    Matrix2d,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EtlExecutionResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub tables_loaded: Vec<String>,
    pub output_files: Vec<String>,
    pub row_count: usize,
    pub error_row_count: usize,
}

#[derive(Debug)]
pub enum EtlError {
    Sandbox(SandboxPathError),
    InvalidRequest(String),
    SqlExecution(String),
    Io(String),
}

impl fmt::Display for EtlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sandbox(err) => write!(f, "{err}"),
            Self::InvalidRequest(msg) => write!(f, "Invalid ETL request: {msg}"),
            Self::SqlExecution(msg) => write!(f, "DuckDB SQL error: {msg}"),
            Self::Io(msg) => write!(f, "ETL I/O error: {msg}"),
        }
    }
}

impl std::error::Error for EtlError {}

impl From<SandboxPathError> for EtlError {
    fn from(value: SandboxPathError) -> Self {
        Self::Sandbox(value)
    }
}

pub(crate) struct QueryTableResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
}

pub fn execute_query(
    base_dir: &Path,
    req: &EtlQueryRequest,
) -> Result<EtlExecutionResult, EtlError> {
    let (conn, tables_loaded) =
        open_sandboxed_connection(base_dir, &req.turn_id, req.files.as_deref())?;
    let result = run_select_query(&conn, &req.sql)?;
    let row_count = result.rows.len();
    let preview = build_preview_json(&result, MAX_QUERY_PREVIEW_ROWS)?;

    Ok(EtlExecutionResult {
        exit_code: 0,
        stdout: preview,
        stderr: String::new(),
        timed_out: false,
        tables_loaded,
        output_files: Vec::new(),
        row_count,
        error_row_count: 0,
    })
}

pub fn execute_transform(
    base_dir: &Path,
    req: &EtlTransformRequest,
) -> Result<EtlExecutionResult, EtlError> {
    let (conn, tables_loaded) =
        open_sandboxed_connection(base_dir, &req.turn_id, req.files.as_deref())?;
    let valid_res = run_select_query(&conn, &req.sql)?;
    let out_path = resolve_turn_file(base_dir, &req.turn_id, TRANSFORMED_MATRIX_FILE, false)?;
    write_transformed_output(&out_path, &valid_res, req)?;

    let mut output_files = vec![TRANSFORMED_MATRIX_FILE.to_string()];
    let mut error_row_count = 0usize;
    let fallback_src = req.source_file_label.as_deref().unwrap_or("unknown_source");
    let mut err_res_opt: Option<QueryTableResult> = None;
    if let Some(err_sql) = req.error_sql.as_deref().filter(|s| !s.trim().is_empty()) {
        let err_res = run_select_query(&conn, err_sql)?;
        error_row_count = err_res.rows.len();
        if error_row_count > 0 {
            let err_path = resolve_turn_file(base_dir, &req.turn_id, ERROR_ROWS_FILE, false)?;
            write_error_rows_csv(&err_path, &err_res, fallback_src)?;
            output_files.push(ERROR_ROWS_FILE.to_string());
        }
        err_res_opt = Some(err_res);
    }

    let stdout = build_transform_summary_json(&TransformSummaryInput {
        valid_res: &valid_res,
        err_res: err_res_opt.as_ref(),
        tables_loaded: &tables_loaded,
        output_files: &output_files,
        fallback_source: fallback_src,
    })?;
    Ok(EtlExecutionResult {
        exit_code: 0,
        stdout,
        stderr: String::new(),
        timed_out: false,
        tables_loaded,
        output_files,
        row_count: valid_res.rows.len(),
        error_row_count,
    })
}

fn run_select_query(conn: &Connection, sql: &str) -> Result<QueryTableResult, EtlError> {
    let trimmed = sql.trim();
    if trimmed.is_empty() {
        return Err(EtlError::InvalidRequest(
            "SQL query cannot be empty".to_string(),
        ));
    }
    let mut stmt = conn
        .prepare(trimmed)
        .map_err(|e| EtlError::SqlExecution(e.to_string()))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| EtlError::SqlExecution(e.to_string()))?;

    let (col_count, columns) = extract_result_columns(rows.as_ref())?;
    let mut collected = Vec::new();
    while let Some(row) = rows
        .next()
        .map_err(|e| EtlError::SqlExecution(e.to_string()))?
    {
        let mut row_vals = Vec::with_capacity(col_count);
        for idx in 0..col_count {
            let val_ref = row
                .get_ref(idx)
                .map_err(|e| EtlError::SqlExecution(e.to_string()))?;
            row_vals.push(duckdb_value_to_json(val_ref));
        }
        collected.push(row_vals);
    }
    Ok(QueryTableResult {
        columns,
        rows: collected,
    })
}

fn extract_result_columns(
    stmt_opt: Option<&duckdb::Statement<'_>>,
) -> Result<(usize, Vec<String>), EtlError> {
    let stmt =
        stmt_opt.ok_or_else(|| EtlError::SqlExecution("Missing statement metadata".to_string()))?;
    let count = stmt.column_count();
    let mut names = Vec::with_capacity(count);
    for idx in 0..count {
        let name = stmt
            .column_name(idx)
            .map_err(|e| EtlError::SqlExecution(e.to_string()))?;
        names.push(name.to_string());
    }
    Ok((count, names))
}

fn duckdb_value_to_json(val: ValueRef<'_>) -> Value {
    match val {
        ValueRef::Null => Value::Null,
        ValueRef::Boolean(b) => Value::Bool(b),
        ValueRef::TinyInt(i) => Value::Number(i.into()),
        ValueRef::SmallInt(i) => Value::Number(i.into()),
        ValueRef::Int(i) => Value::Number(i.into()),
        ValueRef::BigInt(i) => Value::Number(i.into()),
        ValueRef::HugeInt(i) => i64::try_from(i).map_or_else(
            |_| Value::String(i.to_string()),
            |n| Value::Number(n.into()),
        ),
        ValueRef::UTinyInt(i) => Value::Number(i.into()),
        ValueRef::USmallInt(i) => Value::Number(i.into()),
        ValueRef::UInt(i) => Value::Number(i.into()),
        ValueRef::UBigInt(i) => Value::Number(i.into()),
        ValueRef::Float(f) => {
            serde_json::Number::from_f64(f64::from(f)).map_or(Value::Null, Value::Number)
        }
        ValueRef::Double(f) => serde_json::Number::from_f64(f).map_or(Value::Null, Value::Number),
        ValueRef::Text(bytes) => Value::String(String::from_utf8_lossy(bytes).into_owned()),
        other => Value::String(format!("{other:?}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempTurnGuard {
        base: PathBuf,
        turn_id: String,
    }

    impl TempTurnGuard {
        fn new(turn_id: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let base =
                std::env::temp_dir().join(format!("etl_test_{nanos}_{}", std::process::id()));
            fs::create_dir_all(base.join(turn_id)).unwrap();
            Self {
                base,
                turn_id: turn_id.to_string(),
            }
        }

        fn write_file(&self, name: &str, content: &str) {
            fs::write(self.base.join(&self.turn_id).join(name), content).unwrap();
        }
    }

    impl Drop for TempTurnGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }

    #[test]
    fn executes_join_and_matrix_2d_transform_with_protected_columns_and_errors() {
        let guard = TempTurnGuard::new("turn-etl-1");
        guard.write_file(
            "orders.csv",
            "order_id;account;amount\nDH1;0011004120002;100\nDH2;BAD;-5\n",
        );
        guard.write_file(
            "source_rates.json",
            r#"[{"account":"0011004120002","tier":"VIP"}]"#,
        );

        let query_res = execute_query(
            &guard.base,
            &EtlQueryRequest {
                turn_id: guard.turn_id.clone(),
                sql: "SELECT o.order_id, o.account, r.tier FROM orders o JOIN source_rates r ON o.account = r.account".into(),
                files: None,
            },
        )
        .unwrap();
        assert_eq!(query_res.exit_code, 0);
        assert_eq!(query_res.row_count, 1);
        assert!(query_res.stdout.contains("0011004120002"));

        let transform_res = execute_transform(
            &guard.base,
            &EtlTransformRequest {
                turn_id: guard.turn_id.clone(),
                sql: "SELECT o.order_id, o.account FROM orders o WHERE TRY_CAST(o.amount AS DOUBLE) > 0".into(),
                error_sql: Some(
                    "SELECT order_id, account, amount FROM orders WHERE TRY_CAST(amount AS DOUBLE) <= 0"
                        .into(),
                ),
                files: None,
                output_mode: Some(OutputMode::Matrix2d),
                target_columns: Some(vec!["order_id".into(), "account".into()]),
                protected_formula_columns: Some(vec![0, 3]),
                source_file_label: Some("orders.csv".into()),
            },
        )
        .unwrap();
        assert_eq!(transform_res.row_count, 1);
        assert_eq!(transform_res.error_row_count, 1);
        assert_eq!(
            transform_res.output_files,
            vec!["transformed_matrix.json", "error_rows.csv"]
        );

        let matrix_raw = fs::read_to_string(
            guard
                .base
                .join(&guard.turn_id)
                .join("transformed_matrix.json"),
        )
        .unwrap();
        let matrix: Value = serde_json::from_str(&matrix_raw).unwrap();
        assert_eq!(
            matrix,
            serde_json::json!([["", "DH1", "0011004120002", ""]])
        );

        let err_csv =
            fs::read_to_string(guard.base.join(&guard.turn_id).join("error_rows.csv")).unwrap();
        assert!(err_csv.contains("source_file"));
        assert!(err_csv.contains("orders.csv"));
        assert!(err_csv.contains("DH2"));

        let summary_json: Value = serde_json::from_str(&transform_res.stdout).unwrap();
        assert_eq!(summary_json["rowCount"], 1);
        assert_eq!(summary_json["errorRowCount"], 1);
        assert_eq!(summary_json["errorBreakdownBySource"]["orders.csv"], 1);
        assert_eq!(summary_json["sampleTransformed"][0]["order_id"], "DH1");
        assert_eq!(summary_json["sampleErrors"][0]["order_id"], "DH2");

        let err_query_res = execute_query(
            &guard.base,
            &EtlQueryRequest {
                turn_id: guard.turn_id.clone(),
                sql: "SELECT source_file, order_id FROM error_rows".into(),
                files: None,
            },
        )
        .unwrap();
        assert_eq!(err_query_res.row_count, 1);
        assert!(err_query_res.stdout.contains("DH2"));
    }

    #[test]
    fn deserializes_matrix_2d_output_mode_from_json() {
        let req: EtlTransformRequest =
            serde_json::from_str(r#"{"turnId":"t1","sql":"SELECT 1","outputMode":"matrix_2d"}"#)
                .unwrap();
        assert_eq!(req.output_mode, Some(OutputMode::Matrix2d));
    }

    #[test]
    fn blocks_duckdb_external_file_access() {
        let guard = TempTurnGuard::new("turn-sec-1");
        guard.write_file("orders.csv", "id\n1\n");
        let err = execute_query(
            &guard.base,
            &EtlQueryRequest {
                turn_id: guard.turn_id.clone(),
                sql: "SELECT * FROM read_csv_auto('/etc/passwd')".into(),
                files: None,
            },
        );
        assert!(err.is_err());
    }
}
