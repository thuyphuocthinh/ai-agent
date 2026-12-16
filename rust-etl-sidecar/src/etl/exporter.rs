use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;

use serde_json::{json, Map, Value};

use super::{EtlError, EtlTransformRequest, OutputMode, QueryTableResult};

const MAX_TRANSFORM_SUMMARY_SAMPLES: usize = 5;

pub(crate) fn build_preview_json(res: &QueryTableResult, limit: usize) -> Result<String, EtlError> {
    let objects: Vec<Value> = res
        .rows
        .iter()
        .take(limit)
        .map(|row| row_to_json_object(&res.columns, row))
        .collect();
    serde_json::to_string(&objects).map_err(|e| EtlError::Io(e.to_string()))
}

pub(crate) struct TransformSummaryInput<'a> {
    pub valid_res: &'a QueryTableResult,
    pub err_res: Option<&'a QueryTableResult>,
    pub tables_loaded: &'a [String],
    pub output_files: &'a [String],
    pub fallback_source: &'a str,
}

pub(crate) fn build_transform_summary_json(
    input: &TransformSummaryInput<'_>,
) -> Result<String, EtlError> {
    let valid_res = input.valid_res;
    let sample_transformed: Vec<Value> = valid_res
        .rows
        .iter()
        .take(MAX_TRANSFORM_SUMMARY_SAMPLES)
        .map(|row| row_to_json_object(&valid_res.columns, row))
        .collect();

    let (error_row_count, breakdown, sample_errors) = match input.err_res {
        Some(er) => (
            er.rows.len(),
            count_errors_by_source(er, input.fallback_source),
            er.rows
                .iter()
                .take(MAX_TRANSFORM_SUMMARY_SAMPLES)
                .map(|row| row_to_json_object(&er.columns, row))
                .collect::<Vec<_>>(),
        ),
        None => (0, BTreeMap::new(), Vec::new()),
    };

    let summary = json!({
        "rowCount": valid_res.rows.len(),
        "errorRowCount": error_row_count,
        "outputFiles": input.output_files,
        "tablesLoaded": input.tables_loaded,
        "sampleTransformed": sample_transformed,
        "errorBreakdownBySource": breakdown,
        "sampleErrors": sample_errors,
    });
    serde_json::to_string(&summary).map_err(|e| EtlError::Io(e.to_string()))
}

fn count_errors_by_source(
    err_res: &QueryTableResult,
    fallback_source: &str,
) -> BTreeMap<String, usize> {
    let source_idx = err_res
        .columns
        .iter()
        .position(|c| c.eq_ignore_ascii_case("source_file"));
    let mut counts = BTreeMap::new();
    for row in &err_res.rows {
        let label = source_idx
            .and_then(|idx| row.get(idx))
            .map(json_scalar_to_csv_cell)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| fallback_source.to_string());
        *counts.entry(label).or_insert(0) += 1;
    }
    counts
}

pub(crate) fn write_transformed_output(
    out_path: &Path,
    res: &QueryTableResult,
    req: &EtlTransformRequest,
) -> Result<(), EtlError> {
    let payload = match req.output_mode.unwrap_or_default() {
        OutputMode::Objects => {
            let objects: Vec<Value> = res
                .rows
                .iter()
                .map(|row| row_to_json_object(&res.columns, row))
                .collect();
            Value::Array(objects)
        }
        OutputMode::Matrix2d => {
            let matrix = build_matrix_2d(
                res,
                req.target_columns.as_deref(),
                req.protected_formula_columns.as_deref(),
            );
            Value::Array(matrix)
        }
    };
    let json_text =
        serde_json::to_string_pretty(&payload).map_err(|e| EtlError::Io(e.to_string()))?;
    fs::write(out_path, json_text).map_err(|e| EtlError::Io(e.to_string()))
}

pub(crate) fn write_error_rows_csv(
    out_path: &Path,
    res: &QueryTableResult,
    fallback_source: &str,
) -> Result<(), EtlError> {
    let has_source_col = res
        .columns
        .iter()
        .any(|c| c.eq_ignore_ascii_case("source_file"));
    let mut writer = csv::Writer::from_path(out_path).map_err(|e| EtlError::Io(e.to_string()))?;

    let mut headers = res.columns.clone();
    if !has_source_col {
        headers.push("source_file".to_string());
    }
    writer
        .write_record(&headers)
        .map_err(|e| EtlError::Io(e.to_string()))?;

    for row in &res.rows {
        let mut cells: Vec<String> = row.iter().map(json_scalar_to_csv_cell).collect();
        if !has_source_col {
            cells.push(fallback_source.to_string());
        }
        writer
            .write_record(&cells)
            .map_err(|e| EtlError::Io(e.to_string()))?;
    }
    writer.flush().map_err(|e| EtlError::Io(e.to_string()))
}

fn row_to_json_object(columns: &[String], row: &[Value]) -> Value {
    let mut map = Map::with_capacity(columns.len());
    for (idx, col) in columns.iter().enumerate() {
        let val = row.get(idx).cloned().unwrap_or(Value::Null);
        map.insert(col.clone(), val);
    }
    Value::Object(map)
}

fn build_matrix_2d(
    res: &QueryTableResult,
    target_columns: Option<&[String]>,
    protected_cols: Option<&[usize]>,
) -> Vec<Value> {
    let protected: HashSet<usize> = protected_cols.unwrap_or(&[]).iter().copied().collect();
    let ordered_indices = resolve_target_column_indices(&res.columns, target_columns);

    res.rows
        .iter()
        .map(|row| {
            let vals: Vec<Value> = ordered_indices
                .iter()
                .map(|&col_idx| row.get(col_idx).cloned().unwrap_or(Value::Null))
                .collect();
            Value::Array(insert_protected_placeholders(vals, &protected))
        })
        .collect()
}

fn resolve_target_column_indices(
    query_cols: &[String],
    target_cols: Option<&[String]>,
) -> Vec<usize> {
    match target_cols {
        Some(targets) if !targets.is_empty() => targets
            .iter()
            .filter_map(|t| query_cols.iter().position(|q| q == t))
            .collect(),
        _ => (0..query_cols.len()).collect(),
    }
}

fn insert_protected_placeholders(
    writable_vals: Vec<Value>,
    protected: &HashSet<usize>,
) -> Vec<Value> {
    if protected.is_empty() {
        return writable_vals;
    }
    let total_len = writable_vals.len() + protected.len();
    let mut row = Vec::with_capacity(total_len);
    let mut iter = writable_vals.into_iter();
    for idx in 0..total_len {
        if protected.contains(&idx) {
            row.push(Value::String(String::new()));
        } else {
            row.push(iter.next().unwrap_or(Value::Null));
        }
    }
    row
}

fn json_scalar_to_csv_cell(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        other => other.to_string(),
    }
}
