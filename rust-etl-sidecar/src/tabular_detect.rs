use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Read;
use std::path::Path;

use calamine::Data;

const MAX_DETECT_RECORDS: usize = 15;
const MAX_HEADER_SCAN_ROWS: usize = 10;
const SAMPLE_TEXT_BYTES: usize = 64 * 1024;
const CANDIDATE_DELIMITERS: [u8; 4] = *b",;\t|";

pub fn detect_format(path: &Path) -> String {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "csv" => "csv",
        "tsv" => "tsv",
        "xlsx" | "xlsm" => "xlsx",
        "xls" => "xls",
        "ods" => "xlsx",
        "json" => "json",
        "jsonl" | "ndjson" => "jsonl",
        "xml" => "xml",
        "pdf" => "pdf",
        _ => "other",
    }
    .to_string()
}

pub fn strip_bom(text: &str) -> &str {
    text.strip_prefix('\u{FEFF}').unwrap_or(text)
}

pub fn detect_best_delimiter_from_file(
    path: &Path,
    format: &str,
    col_limit: usize,
) -> std::io::Result<u8> {
    let sample_bytes = read_head_bytes(path, SAMPLE_TEXT_BYTES)?;
    let sample_text = String::from_utf8_lossy(&sample_bytes);
    let clean_sample = strip_bom(&sample_text);
    Ok(detect_best_delimiter(clean_sample, format, col_limit))
}

pub fn detect_best_delimiter(sample: &str, format: &str, col_limit: usize) -> u8 {
    let default_delim = if format == "tsv" { b'\t' } else { b',' };
    let candidates: [u8; 4] = if format == "tsv" {
        *b"\t,;|"
    } else {
        CANDIDATE_DELIMITERS
    };

    let mut best_delim = default_delim;
    let mut best_score = 0usize;

    for candidate in candidates {
        let score = score_delimiter(sample, candidate, col_limit);
        if score > best_score {
            best_score = score;
            best_delim = candidate;
        }
        if format == "tsv" && candidate == b'\t' && best_score > 0 {
            return b'\t';
        }
    }
    best_delim
}

pub fn detect_header_row_index(rows: &[Vec<String>]) -> usize {
    if rows.len() <= 1 {
        return 0;
    }
    let widths: Vec<usize> = rows
        .iter()
        .take(MAX_HEADER_SCAN_ROWS)
        .map(|row| row.iter().filter(|c| !c.trim().is_empty()).count())
        .collect();

    let mut target_width = 0usize;
    for pair in widths.windows(2) {
        if pair[0] >= 2 && pair[1] >= 2 {
            target_width = target_width.max(pair[0].min(pair[1]));
        }
    }
    if target_width < 2 {
        target_width = widths.iter().copied().max().unwrap_or(0);
    }

    widths
        .iter()
        .position(|&w| w >= target_width && w > 0)
        .unwrap_or(0)
}

pub fn format_calamine_cell(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) | Data::DateTimeIso(s) | Data::DurationIso(s) => s.trim().to_string(),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => {
            if f.fract() == 0.0 && *f >= i64::MIN as f64 && *f <= i64::MAX as f64 {
                (*f as i64).to_string()
            } else {
                f.to_string()
            }
        }
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) => dt.to_string(),
        Data::Error(e) => format!("#ERR:{e:?}"),
    }
}

pub fn sanitize_duckdb_identifier(raw: &str) -> String {
    let mut sanitized: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if sanitized.is_empty() || sanitized.starts_with(|c: char| c.is_ascii_digit()) {
        sanitized = format!("t_{sanitized}");
    }
    sanitized
}

pub fn derive_duckdb_table_names(path: &Path, sheet_names: Option<&[String]>) -> Vec<String> {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("dataset");
    let Some(sheets) = sheet_names else {
        return vec![sanitize_duckdb_identifier(stem)];
    };
    if sheets.len() <= 1 {
        return vec![sanitize_duckdb_identifier(stem)];
    }
    let mut used = HashSet::new();
    sheets
        .iter()
        .map(|sheet| {
            let base = sanitize_duckdb_identifier(&format!("{stem}__{sheet}"));
            let mut candidate = base.clone();
            let mut suffix = 2usize;
            while !used.insert(candidate.clone()) {
                candidate = format!("{base}_{suffix}");
                suffix += 1;
            }
            candidate
        })
        .collect()
}

fn read_head_bytes(path: &Path, max_bytes: usize) -> std::io::Result<Vec<u8>> {
    let file = File::open(path)?;
    let mut buf = Vec::with_capacity(max_bytes.min(8192));
    file.take(max_bytes as u64).read_to_end(&mut buf)?;
    Ok(buf)
}

fn score_delimiter(sample: &str, delimiter: u8, col_limit: usize) -> usize {
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .delimiter(delimiter)
        .from_reader(sample.as_bytes());
    let mut width_counts: HashMap<usize, usize> = HashMap::new();

    for record in reader.records().take(MAX_DETECT_RECORDS).flatten() {
        let len = record.len().min(col_limit);
        if len >= 2 {
            *width_counts.entry(len).or_insert(0) += 1;
        }
    }

    width_counts
        .into_iter()
        .map(|(cols, freq)| freq * 100 + cols)
        .max()
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_pipe_tsv_and_comma_delimiters() {
        let pipe = "id|name|city\n1|An|HCM\n2|Binh|HN\n";
        assert_eq!(detect_best_delimiter(pipe, "csv", 30), b'|');

        let tsv = "id\tname\tcode\n1\tA\t001\n2\tB\t002\n";
        assert_eq!(detect_best_delimiter(tsv, "tsv", 30), b'\t');
    }

    #[test]
    fn skips_multi_row_banner_preamble_for_header_index() {
        let rows = vec![
            vec!["COMPANY REPORT".into()],
            vec!["Period: Dec 2026".into()],
            vec!["Notes: Internal".into()],
            vec!["id".into(), "sku".into(), "qty".into()],
            vec!["1".into(), "A".into(), "10".into()],
        ];
        assert_eq!(detect_header_row_index(&rows), 3);
    }

    #[test]
    fn formats_calamine_cells_preserving_integers_without_decimal_noise() {
        assert_eq!(format_calamine_cell(&Data::Empty), "");
        assert_eq!(format_calamine_cell(&Data::Int(42)), "42");
        assert_eq!(format_calamine_cell(&Data::Float(1500.0)), "1500");
        assert_eq!(format_calamine_cell(&Data::Float(12.75)), "12.75");
        assert_eq!(format_calamine_cell(&Data::Bool(true)), "true");
        assert_eq!(format_calamine_cell(&Data::String("  HCM  ".into())), "HCM");
    }

    #[test]
    fn derives_duckdb_table_names_matching_loader_sanitization() {
        assert_eq!(
            derive_duckdb_table_names(Path::new("5a081dfe-2b25-44b6-be53-dca2ef7f09a5.csv"), None),
            vec!["t_5a081dfe_2b25_44b6_be53_dca2ef7f09a5".to_string()]
        );
        assert_eq!(
            derive_duckdb_table_names(
                Path::new("enterprise_orders_2500_dirty.xlsx"),
                Some(&["Orders_Raw".into(), "Returns Adjustment".into()]),
            ),
            vec![
                "enterprise_orders_2500_dirty__Orders_Raw".to_string(),
                "enterprise_orders_2500_dirty__Returns_Adjustment".to_string(),
            ]
        );
    }
}
