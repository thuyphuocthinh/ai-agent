use std::collections::HashSet;
use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};

use calamine::{open_workbook_auto, Reader};
use duckdb::{appender_params_from_iter, Connection};
use serde_json::{Map, Value};

use crate::merged_cells::{extract_merge_regions, forward_fill_merged_grid, MergeFillOptions};
use crate::sandbox_path::{resolve_turn_dir, resolve_turn_file};
use crate::tabular_detect::{
    detect_best_delimiter_from_file, detect_format, detect_header_row_index, format_calamine_cell,
    sanitize_duckdb_identifier, strip_bom,
};

use super::EtlError;

const MAX_LOADER_COLUMNS: usize = 64;

pub(crate) fn open_sandboxed_connection(
    base_dir: &Path,
    turn_id: &str,
    explicit_files: Option<&[String]>,
) -> Result<(Connection, Vec<String>), EtlError> {
    let conn = Connection::open_in_memory().map_err(|e| EtlError::SqlExecution(e.to_string()))?;
    super::macros::register_normalization_macros(&conn)?;
    conn.execute_batch("SET enable_external_access = false; SET lock_configuration = true;")
        .map_err(|e| EtlError::SqlExecution(e.to_string()))?;

    let turn_dir = resolve_turn_dir(base_dir, turn_id)?;
    let files = collect_target_files(base_dir, turn_id, &turn_dir, explicit_files)?;
    let mut loaded = Vec::new();
    let mut used_names = HashSet::new();

    for path in files {
        let newly_loaded = load_file_into_duckdb(&conn, &path, &mut used_names)?;
        loaded.extend(newly_loaded);
    }
    Ok((conn, loaded))
}

fn collect_target_files(
    base_dir: &Path,
    turn_id: &str,
    turn_dir: &Path,
    explicit_files: Option<&[String]>,
) -> Result<Vec<PathBuf>, EtlError> {
    if let Some(names) = explicit_files {
        let mut resolved = Vec::with_capacity(names.len());
        for name in names {
            resolved.push(resolve_turn_file(base_dir, turn_id, name, true)?);
        }
        return Ok(resolved);
    }

    let mut discovered = Vec::new();
    let entries = fs::read_dir(turn_dir).map_err(|e| EtlError::Io(e.to_string()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && is_ingestable_file(&path) {
            discovered.push(path);
        }
    }
    discovered.sort();
    Ok(discovered)
}

fn is_ingestable_file(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    if name == "manifest.json" {
        return false;
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "csv" | "tsv" | "xlsx" | "xlsm" | "xls" | "ods" | "json"
    )
}

fn load_file_into_duckdb(
    conn: &Connection,
    path: &Path,
    used_names: &mut HashSet<String>,
) -> Result<Vec<String>, EtlError> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    let base_stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("dataset");

    match ext.as_str() {
        "csv" | "tsv" => load_delimited_table(conn, path, base_stem, used_names),
        "xlsx" | "xlsm" | "xls" | "ods" => load_workbook_tables(conn, path, base_stem, used_names),
        "json" => load_json_table(conn, path, base_stem, used_names),
        _ => Ok(Vec::new()),
    }
}

fn load_delimited_table(
    conn: &Connection,
    path: &Path,
    stem: &str,
    used_names: &mut HashSet<String>,
) -> Result<Vec<String>, EtlError> {
    let format = detect_format(path);
    let delim = detect_best_delimiter_from_file(path, &format, MAX_LOADER_COLUMNS)
        .map_err(|e| EtlError::Io(e.to_string()))?;
    let file = File::open(path).map_err(|e| EtlError::Io(e.to_string()))?;
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .delimiter(delim)
        .from_reader(BufReader::new(file));

    let mut all_rows: Vec<Vec<String>> = Vec::new();
    for rec in reader.records() {
        let record = rec.map_err(|e| EtlError::Io(e.to_string()))?;
        let row: Vec<String> = record
            .iter()
            .enumerate()
            .map(|(idx, cell)| {
                let raw = if all_rows.is_empty() && idx == 0 {
                    strip_bom(cell)
                } else {
                    cell
                };
                raw.trim().to_string()
            })
            .collect();
        if row.iter().any(|c| !c.is_empty()) {
            all_rows.push(row);
        }
    }

    let table_name = unique_table_name(stem, used_names);
    if insert_grid_table(conn, &table_name, &all_rows)? {
        return Ok(vec![table_name]);
    }
    Ok(Vec::new())
}

fn load_workbook_tables(
    conn: &Connection,
    path: &Path,
    stem: &str,
    used_names: &mut HashSet<String>,
) -> Result<Vec<String>, EtlError> {
    let mut workbook = open_workbook_auto(path).map_err(|e| EtlError::Io(e.to_string()))?;
    let sheet_names = workbook.sheet_names();
    let multi_sheet = sheet_names.len() > 1;
    let mut loaded = Vec::new();

    for sheet in sheet_names {
        let Some(rows) = extract_merged_sheet_rows(&mut workbook, &sheet) else {
            continue;
        };
        let raw_name = if multi_sheet {
            format!("{stem}__{sheet}")
        } else {
            stem.to_string()
        };
        let table_name = unique_table_name(&raw_name, used_names);
        if insert_grid_table(conn, &table_name, &rows)? {
            loaded.push(table_name);
        }
    }
    Ok(loaded)
}

fn extract_merged_sheet_rows<R: std::io::Read + std::io::Seek>(
    workbook: &mut calamine::Sheets<R>,
    sheet_name: &str,
) -> Option<Vec<Vec<String>>> {
    let regions = extract_merge_regions(workbook, sheet_name);
    let range = workbook.worksheet_range(sheet_name).ok()?;
    let origin = range
        .start()
        .map(|(r, c)| (r as usize, c as usize))
        .unwrap_or((0, 0));
    let mut rows: Vec<Vec<String>> = range
        .rows()
        .map(|r| r.iter().map(format_calamine_cell).collect())
        .collect();
    if !regions.is_empty() && !rows.is_empty() {
        let header_idx = detect_header_row_index(&rows);
        forward_fill_merged_grid(
            &mut rows,
            &regions,
            MergeFillOptions {
                origin,
                min_row: origin.0 + header_idx + 1,
            },
        );
    }
    rows.retain(|r| r.iter().any(|c| !c.is_empty()));
    Some(rows)
}

fn load_json_table(
    conn: &Connection,
    path: &Path,
    stem: &str,
    used_names: &mut HashSet<String>,
) -> Result<Vec<String>, EtlError> {
    let raw = fs::read_to_string(path).map_err(|e| EtlError::Io(e.to_string()))?;
    let parsed: Value = serde_json::from_str(&raw).map_err(|e| EtlError::Io(e.to_string()))?;
    let records = extract_json_records(parsed);
    if records.is_empty() {
        return Ok(Vec::new());
    }

    let columns = collect_json_columns(&records);
    let table_name = unique_table_name(stem, used_names);
    create_varchar_table(conn, &table_name, &columns)?;

    let mut appender = conn
        .appender(&table_name)
        .map_err(|e| EtlError::SqlExecution(e.to_string()))?;
    for obj in records {
        let row_vals: Vec<Option<String>> = columns
            .iter()
            .map(|col| obj.get(col).and_then(json_value_to_opt_string))
            .collect();
        appender
            .append_row(appender_params_from_iter(row_vals.iter()))
            .map_err(|e| EtlError::SqlExecution(e.to_string()))?;
    }
    appender
        .flush()
        .map_err(|e| EtlError::SqlExecution(e.to_string()))?;
    Ok(vec![table_name])
}

fn insert_grid_table(
    conn: &Connection,
    table_name: &str,
    rows: &[Vec<String>],
) -> Result<bool, EtlError> {
    if rows.is_empty() {
        return Ok(false);
    }
    let header_idx = detect_header_row_index(rows);
    let raw_headers = &rows[header_idx];
    let col_count = raw_headers.len().max(1);
    let columns = normalize_column_names(raw_headers, col_count);
    create_varchar_table(conn, table_name, &columns)?;

    let mut appender = conn
        .appender(table_name)
        .map_err(|e| EtlError::SqlExecution(e.to_string()))?;
    for row in rows.iter().skip(header_idx + 1) {
        let padded: Vec<Option<String>> = (0..col_count)
            .map(|i| row.get(i).filter(|s| !s.is_empty()).cloned())
            .collect();
        appender
            .append_row(appender_params_from_iter(padded.iter()))
            .map_err(|e| EtlError::SqlExecution(e.to_string()))?;
    }
    appender
        .flush()
        .map_err(|e| EtlError::SqlExecution(e.to_string()))?;
    Ok(true)
}

fn extract_json_records(value: Value) -> Vec<Map<String, Value>> {
    match value {
        Value::Array(items) => items
            .into_iter()
            .filter_map(|v| v.as_object().cloned())
            .collect(),
        Value::Object(obj) => {
            if let Some(arr) = obj
                .get("rows")
                .or_else(|| obj.get("data"))
                .and_then(Value::as_array)
            {
                arr.iter().filter_map(|v| v.as_object().cloned()).collect()
            } else {
                vec![obj]
            }
        }
        _ => Vec::new(),
    }
}

fn collect_json_columns(records: &[Map<String, Value>]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut cols = Vec::new();
    for obj in records {
        for key in obj.keys() {
            if seen.insert(key.clone()) {
                cols.push(key.clone());
            }
        }
    }
    cols
}

fn json_value_to_opt_string(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        other => Some(other.to_string()),
    }
}

fn create_varchar_table(
    conn: &Connection,
    table_name: &str,
    columns: &[String],
) -> Result<(), EtlError> {
    let col_defs: Vec<String> = columns
        .iter()
        .map(|c| format!("{} VARCHAR", quote_ident(c)))
        .collect();
    let ddl = format!(
        "CREATE TABLE {} ({});",
        quote_ident(table_name),
        col_defs.join(", ")
    );
    conn.execute_batch(&ddl)
        .map_err(|e| EtlError::SqlExecution(e.to_string()))
}

fn normalize_column_names(raw: &[String], col_count: usize) -> Vec<String> {
    let mut used = HashSet::new();
    let mut out = Vec::with_capacity(col_count);
    for idx in 0..col_count {
        let base = raw
            .get(idx)
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("col_{}", idx + 1));
        let mut candidate = base.clone();
        let mut suffix = 2usize;
        while !used.insert(candidate.clone()) {
            candidate = format!("{base}_{suffix}");
            suffix += 1;
        }
        out.push(candidate);
    }
    out
}

fn unique_table_name(raw: &str, used: &mut HashSet<String>) -> String {
    let sanitized = sanitize_duckdb_identifier(raw);
    let mut candidate = sanitized.clone();
    let mut suffix = 2usize;
    while !used.insert(candidate.clone()) {
        candidate = format!("{sanitized}_{suffix}");
        suffix += 1;
    }
    candidate
}

fn quote_ident(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}
