use std::fmt;
use std::fs::File;
use std::io::BufReader;
use std::path::Path;

use calamine::{open_workbook_auto, Data, Reader};
use serde::{Deserialize, Serialize};

use crate::merged_cells::{
    extract_merge_regions, forward_fill_merged_grid, MergeFillOptions, MergeRegion,
};
use crate::tabular_detect::{
    derive_duckdb_table_names, detect_best_delimiter_from_file, detect_format,
    detect_header_row_index, format_calamine_cell, strip_bom,
};

const MAX_COLUMNS: usize = 30;
const MAX_CELL_CHARS: usize = 120;
const MAX_XLSX_SHEETS: usize = 5;
const MAX_SCAN_ROWS: usize = 25;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileOptions {
    pub max_sample_rows: Option<usize>,
    pub max_columns: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TabularSheetSchemaSummary {
    pub sheet_name: String,
    pub columns: Vec<String>,
    pub row_count: usize,
    pub sample_rows: Vec<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header_row_index: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TabularFileSchemaSummary {
    pub format: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sheet_names: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sheet_schemas: Option<Vec<TabularSheetSchemaSummary>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detected_delimiter: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header_row_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub columns: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_rows: Option<Vec<Vec<String>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sql_tables: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parse_warning: Option<String>,
}

#[derive(Debug)]
pub enum ProfilerError {
    Io(String),
    Parse(String),
}

impl fmt::Display for ProfilerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(msg) => write!(f, "Profiler I/O error: {msg}"),
            Self::Parse(msg) => write!(f, "Profiler parse error: {msg}"),
        }
    }
}

impl std::error::Error for ProfilerError {}

pub fn profile_file(
    path: &Path,
    options: &ProfileOptions,
) -> Result<TabularFileSchemaSummary, ProfilerError> {
    let format = detect_format(path);
    let sample_limit = options.max_sample_rows.unwrap_or(3).clamp(1, 10);
    let col_limit = options.max_columns.unwrap_or(MAX_COLUMNS).clamp(1, 64);

    match format.as_str() {
        "csv" | "tsv" => profile_delimited_file(path, &format, sample_limit, col_limit),
        "xlsx" | "xls" | "ods" => profile_workbook_file(path, &format, sample_limit, col_limit),
        "json" | "jsonl" => profile_json_file(path, &format, sample_limit, col_limit),
        "xml" => profile_xml_file(path, &format, sample_limit, col_limit),
        "pdf" => profile_pdf_file(path, &format, sample_limit, col_limit),
        _ => Ok(TabularFileSchemaSummary {
            format,
            sheet_names: None,
            sheet_schemas: None,
            detected_delimiter: None,
            header_row_index: None,
            columns: None,
            row_count: None,
            sample_rows: None,
            sql_tables: None,
            parse_warning: Some("Unsupported tabular format".to_string()),
        }),
    }
}

fn profile_json_file(
    path: &Path,
    format: &str,
    sample_limit: usize,
    col_limit: usize,
) -> Result<TabularFileSchemaSummary, ProfilerError> {
    let data = crate::etl::loader::read_json_as_columns_and_rows(path)
        .map_err(|e| ProfilerError::Parse(e.to_string()))?;
    let trimmed_cols: Vec<String> = data.columns.into_iter().take(col_limit).collect();
    let sample_rows: Vec<Vec<String>> = data
        .rows
        .iter()
        .take(sample_limit)
        .map(|r| {
            r.iter()
                .take(col_limit)
                .map(|c| truncate_cell(c.as_deref().unwrap_or("")))
                .collect()
        })
        .collect();
    let sql_tables = derive_duckdb_table_names(path, None);
    Ok(TabularFileSchemaSummary {
        format: format.to_string(),
        sheet_names: None,
        sheet_schemas: None,
        detected_delimiter: None,
        header_row_index: None,
        columns: Some(trimmed_cols),
        row_count: Some(data.rows.len()),
        sample_rows: Some(sample_rows),
        sql_tables: (!sql_tables.is_empty()).then_some(sql_tables),
        parse_warning: None,
    })
}

struct MultiGridSummaryInput {
    format: String,
    sheets: Vec<(Option<String>, Vec<Vec<String>>)>,
    parse_warning: Option<String>,
    sample_limit: usize,
    col_limit: usize,
}

fn build_named_grid_summary(
    suffix: Option<String>,
    rows: &[Vec<String>],
    sample_limit: usize,
    col_limit: usize,
) -> TabularSheetSchemaSummary {
    let name = suffix.unwrap_or_else(|| "Sheet1".to_string());
    let cols: Vec<String> = rows
        .first()
        .map(|r| r.iter().take(col_limit).cloned().collect())
        .unwrap_or_default();
    let samples: Vec<Vec<String>> = rows
        .iter()
        .skip(1)
        .take(sample_limit)
        .map(|r| r.iter().take(col_limit).map(|c| truncate_cell(c)).collect())
        .collect();
    TabularSheetSchemaSummary {
        sheet_name: name,
        columns: cols,
        row_count: rows.len().saturating_sub(1),
        sample_rows: samples,
        header_row_index: None,
    }
}

fn finalize_multi_grid_summary(
    path: &Path,
    input: MultiGridSummaryInput,
) -> TabularFileSchemaSummary {
    let has_suffix = input.sheets.iter().any(|(sfx, _)| sfx.is_some());
    let sheet_schemas: Vec<TabularSheetSchemaSummary> = input
        .sheets
        .iter()
        .map(|(sfx, rows)| {
            build_named_grid_summary(sfx.clone(), rows, input.sample_limit, input.col_limit)
        })
        .collect();
    let sheet_names: Vec<String> = sheet_schemas.iter().map(|s| s.sheet_name.clone()).collect();
    let primary = sheet_schemas
        .first()
        .cloned()
        .unwrap_or(TabularSheetSchemaSummary {
            sheet_name: "Sheet1".to_string(),
            columns: Vec::new(),
            row_count: 0,
            sample_rows: Vec::new(),
            header_row_index: None,
        });
    let sql_tables = if has_suffix {
        derive_duckdb_table_names(path, Some(&sheet_names))
    } else {
        derive_duckdb_table_names(path, None)
    };
    TabularFileSchemaSummary {
        format: input.format,
        sheet_names: (sheet_names.len() > 1).then_some(sheet_names),
        sheet_schemas: (sheet_schemas.len() > 1).then_some(sheet_schemas),
        detected_delimiter: None,
        header_row_index: None,
        columns: Some(primary.columns),
        row_count: Some(primary.row_count),
        sample_rows: Some(primary.sample_rows),
        sql_tables: (!sql_tables.is_empty()).then_some(sql_tables),
        parse_warning: input.parse_warning,
    }
}

fn profile_xml_file(
    path: &Path,
    format: &str,
    sample_limit: usize,
    col_limit: usize,
) -> Result<TabularFileSchemaSummary, ProfilerError> {
    let parsed =
        crate::etl::xml_invoice::parse_xml_tabular_sheets(path).map_err(ProfilerError::Parse)?;
    let sheets = parsed.into_iter().map(|t| (t.suffix, t.rows)).collect();
    Ok(finalize_multi_grid_summary(
        path,
        MultiGridSummaryInput {
            format: format.to_string(),
            sheets,
            parse_warning: None,
            sample_limit,
            col_limit,
        },
    ))
}

fn profile_pdf_file(
    path: &Path,
    format: &str,
    sample_limit: usize,
    col_limit: usize,
) -> Result<TabularFileSchemaSummary, ProfilerError> {
    let extracted =
        crate::etl::pdf_table::parse_pdf_tabular_sheets(path).map_err(ProfilerError::Parse)?;
    let sheets = extracted
        .tables
        .into_iter()
        .map(|t| (t.suffix, t.rows))
        .collect();
    Ok(finalize_multi_grid_summary(
        path,
        MultiGridSummaryInput {
            format: format.to_string(),
            sheets,
            parse_warning: extracted.parse_warning,
            sample_limit,
            col_limit,
        },
    ))
}

fn profile_delimited_file(
    path: &Path,
    format: &str,
    sample_limit: usize,
    col_limit: usize,
) -> Result<TabularFileSchemaSummary, ProfilerError> {
    let delimiter = detect_best_delimiter_from_file(path, format, col_limit)
        .map_err(|e| ProfilerError::Io(e.to_string()))?;
    let scan_rows = read_delimited_rows(path, delimiter, MAX_SCAN_ROWS, col_limit)?;
    if scan_rows.is_empty() {
        return Ok(empty_delimited_summary(format, delimiter));
    }

    let header_idx = detect_header_row_index(&scan_rows);
    let total_records = count_delimited_records(path, delimiter)?;
    let sql_tables = derive_duckdb_table_names(path, None);

    Ok(TabularFileSchemaSummary {
        format: format.to_string(),
        sheet_names: None,
        sheet_schemas: None,
        detected_delimiter: Some(char::from(delimiter).to_string()),
        header_row_index: (header_idx > 0).then_some(header_idx),
        columns: Some(extract_header_columns(&scan_rows, header_idx)),
        row_count: Some(total_records.saturating_sub(header_idx + 1)),
        sample_rows: Some(extract_sample_rows(&scan_rows, header_idx, sample_limit)),
        sql_tables: (!sql_tables.is_empty()).then_some(sql_tables),
        parse_warning: None,
    })
}

fn empty_delimited_summary(format: &str, delimiter: u8) -> TabularFileSchemaSummary {
    TabularFileSchemaSummary {
        format: format.to_string(),
        sheet_names: None,
        sheet_schemas: None,
        detected_delimiter: Some(char::from(delimiter).to_string()),
        header_row_index: None,
        columns: Some(Vec::new()),
        row_count: Some(0),
        sample_rows: Some(Vec::new()),
        sql_tables: None,
        parse_warning: None,
    }
}

fn read_delimited_rows(
    path: &Path,
    delimiter: u8,
    max_rows: usize,
    col_limit: usize,
) -> Result<Vec<Vec<String>>, ProfilerError> {
    let file = File::open(path).map_err(|e| ProfilerError::Io(e.to_string()))?;
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .delimiter(delimiter)
        .from_reader(BufReader::new(file));

    let mut rows = Vec::new();
    for result in reader.records() {
        let record = result.map_err(|e| ProfilerError::Parse(e.to_string()))?;
        let mut cells: Vec<String> = record
            .iter()
            .take(col_limit)
            .enumerate()
            .map(|(idx, cell)| {
                let raw = if rows.is_empty() && idx == 0 {
                    strip_bom(cell)
                } else {
                    cell
                };
                truncate_cell(raw)
            })
            .collect();
        if cells.iter().any(|c| !c.is_empty()) {
            trim_trailing_empty(&mut cells);
            rows.push(cells);
            if rows.len() >= max_rows {
                break;
            }
        }
    }
    Ok(rows)
}

fn count_delimited_records(path: &Path, delimiter: u8) -> Result<usize, ProfilerError> {
    let file = File::open(path).map_err(|e| ProfilerError::Io(e.to_string()))?;
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .delimiter(delimiter)
        .from_reader(BufReader::new(file));

    let mut count = 0usize;
    for result in reader.records() {
        let record = result.map_err(|e| ProfilerError::Parse(e.to_string()))?;
        if record.iter().any(|c| !c.trim().is_empty()) {
            count += 1;
        }
    }
    Ok(count)
}

fn profile_workbook_file(
    path: &Path,
    format: &str,
    sample_limit: usize,
    col_limit: usize,
) -> Result<TabularFileSchemaSummary, ProfilerError> {
    let mut workbook = open_workbook_auto(path).map_err(|e| ProfilerError::Parse(e.to_string()))?;
    let sheet_names = workbook.sheet_names();
    let mut profiled = Vec::new();

    for name in sheet_names.iter().take(MAX_XLSX_SHEETS) {
        let regions = extract_merge_regions(&mut workbook, name);
        if let Ok(range) = workbook.worksheet_range(name) {
            let (scan_rows, non_empty_total) = collect_profile_rows(&range, &regions, col_limit);
            profiled.push(summarize_sheet_rows(
                name,
                &scan_rows,
                non_empty_total,
                sample_limit,
            ));
        }
    }

    let primary = profiled
        .first()
        .cloned()
        .unwrap_or(TabularSheetSchemaSummary {
            sheet_name: "Sheet1".to_string(),
            columns: Vec::new(),
            row_count: 0,
            sample_rows: Vec::new(),
            header_row_index: None,
        });

    let sql_tables = derive_duckdb_table_names(path, Some(&sheet_names));

    Ok(TabularFileSchemaSummary {
        format: format.to_string(),
        sheet_names: Some(sheet_names),
        sheet_schemas: (profiled.len() > 1).then_some(profiled),
        detected_delimiter: None,
        header_row_index: primary.header_row_index,
        columns: Some(primary.columns),
        row_count: Some(primary.row_count),
        sample_rows: Some(primary.sample_rows),
        sql_tables: (!sql_tables.is_empty()).then_some(sql_tables),
        parse_warning: None,
    })
}

fn summarize_sheet_rows(
    sheet_name: &str,
    scan_rows: &[Vec<String>],
    non_empty_total: usize,
    sample_limit: usize,
) -> TabularSheetSchemaSummary {
    let header_idx = detect_header_row_index(scan_rows);
    TabularSheetSchemaSummary {
        sheet_name: sheet_name.to_string(),
        columns: extract_header_columns(scan_rows, header_idx),
        row_count: non_empty_total.saturating_sub(header_idx + 1),
        sample_rows: extract_sample_rows(scan_rows, header_idx, sample_limit),
        header_row_index: (header_idx > 0).then_some(header_idx),
    }
}

fn collect_profile_rows(
    range: &calamine::Range<Data>,
    regions: &[MergeRegion],
    col_limit: usize,
) -> (Vec<Vec<String>>, usize) {
    let origin = range
        .start()
        .map(|(r, c)| (r as usize, c as usize))
        .unwrap_or((0, 0));
    let mut raw_rows: Vec<Vec<String>> = range
        .rows()
        .map(|row| {
            row.iter()
                .take(col_limit)
                .map(format_calamine_cell)
                .collect()
        })
        .collect();
    if !regions.is_empty() && !raw_rows.is_empty() {
        let header_idx = detect_header_row_index(&raw_rows);
        forward_fill_merged_grid(
            &mut raw_rows,
            regions,
            MergeFillOptions {
                origin,
                min_row: origin.0 + header_idx + 1,
            },
        );
    }

    let mut scan_rows = Vec::new();
    let mut non_empty_total = 0usize;
    for row in raw_rows {
        let mut cells: Vec<String> = row.into_iter().map(|c| truncate_cell(&c)).collect();
        trim_trailing_empty(&mut cells);
        if cells.iter().any(|c| !c.is_empty()) {
            non_empty_total += 1;
            if scan_rows.len() < MAX_SCAN_ROWS {
                scan_rows.push(cells);
            }
        }
    }
    (scan_rows, non_empty_total)
}

fn extract_header_columns(rows: &[Vec<String>], header_idx: usize) -> Vec<String> {
    rows.get(header_idx)
        .map(|row| row.iter().filter(|c| !c.is_empty()).cloned().collect())
        .unwrap_or_default()
}

fn extract_sample_rows(
    rows: &[Vec<String>],
    header_idx: usize,
    sample_limit: usize,
) -> Vec<Vec<String>> {
    rows.iter()
        .skip(header_idx + 1)
        .take(sample_limit)
        .cloned()
        .collect()
}

fn trim_trailing_empty(cells: &mut Vec<String>) {
    while cells.last().is_some_and(String::is_empty) {
        cells.pop();
    }
}

fn truncate_cell(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.chars().count() <= MAX_CELL_CHARS {
        return trimmed.to_string();
    }
    let truncated: String = trimmed.chars().take(MAX_CELL_CHARS - 1).collect();
    format!("{truncated}…")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempFileGuard(PathBuf);

    impl TempFileGuard {
        fn new(name: &str, content: &[u8]) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let path = std::env::temp_dir().join(format!("prof_{nanos}_{name}"));
            fs::write(&path, content).unwrap();
            Self(path)
        }
    }

    impl Drop for TempFileGuard {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }

    #[test]
    fn profiles_bom_semicolon_csv_with_banner_and_multiline_quote() {
        let content = "\u{FEFF}EXPORT REPORT\nGenerated 2026\naccount_no;note;amount\n\"0011004120002\";\"Line 1\nLine 2\";1500\n\"0011004120003\";ok;2500\n";
        let file = TempFileGuard::new("dirty.csv", content.as_bytes());
        let opts = ProfileOptions {
            max_sample_rows: Some(2),
            max_columns: None,
        };
        let summary = profile_file(&file.0, &opts).unwrap();
        assert_eq!(summary.format, "csv");
        assert_eq!(summary.detected_delimiter.as_deref(), Some(";"));
        assert_eq!(summary.header_row_index, Some(2));
        assert_eq!(
            summary.columns,
            Some(vec!["account_no".into(), "note".into(), "amount".into()])
        );
        assert_eq!(summary.row_count, Some(2));
        assert_eq!(summary.sample_rows.unwrap()[0][0], "0011004120002");
        assert!(summary
            .sql_tables
            .as_deref()
            .is_some_and(|t| t.len() == 1 && t[0].ends_with("_dirty")));
    }

    #[test]
    fn truncates_long_cells_and_returns_error_on_corrupt_xls() {
        let long_val = "x".repeat(150);
        let csv_data = format!("col1,col2\n{long_val},ok\n");
        let csv_file = TempFileGuard::new("long.csv", csv_data.as_bytes());
        let summary = profile_file(
            &csv_file.0,
            &ProfileOptions {
                max_sample_rows: Some(1),
                max_columns: None,
            },
        )
        .unwrap();
        let cell = &summary.sample_rows.unwrap()[0][0];
        assert_eq!(cell.chars().count(), MAX_CELL_CHARS);
        assert!(cell.ends_with('…'));

        let bad_xls = TempFileGuard::new("corrupt.xls", b"not-a-valid-biff-xls");
        let err = profile_file(
            &bad_xls.0,
            &ProfileOptions {
                max_sample_rows: None,
                max_columns: None,
            },
        );
        assert!(err.is_err());
    }
}
