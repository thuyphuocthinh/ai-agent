use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MIN_DIGITAL_TEXT_CHARS: usize = 20;
const MAX_OCR_PAGES: &str = "10";
const MAX_PDF_CACHE_ENTRIES: usize = 16;

type PdfCacheKey = (PathBuf, u64, u128);
type PdfCacheMap = HashMap<PdfCacheKey, PdfExtractionOutput>;

fn pdf_extraction_cache() -> &'static Mutex<PdfCacheMap> {
    static CACHE: OnceLock<Mutex<PdfCacheMap>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn build_pdf_cache_key(path: &Path) -> Option<PdfCacheKey> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    Some((canonical, meta.len(), modified))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PdfParsedTable {
    pub suffix: Option<String>,
    pub rows: Vec<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PdfExtractionOutput {
    pub tables: Vec<PdfParsedTable>,
    pub parse_warning: Option<String>,
}

struct TempOcrDir(PathBuf);

impl TempOcrDir {
    fn create() -> Result<Self, String> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("pdf_ocr_{}_{}", std::process::id(), nanos));
        fs::create_dir_all(&dir).map_err(|e| format!("Cannot create OCR temp dir: {e}"))?;
        Ok(Self(dir))
    }
}

impl Drop for TempOcrDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn parse_pdf_tabular_sheets(path: &Path) -> Result<PdfExtractionOutput, String> {
    let cache_key = build_pdf_cache_key(path);
    if let Some(ref key) = cache_key {
        if let Ok(guard) = pdf_extraction_cache().lock() {
            if let Some(cached) = guard.get(key) {
                return Ok(cached.clone());
            }
        }
    }
    let output = parse_pdf_tabular_sheets_uncached(path)?;
    if let Some(key) = cache_key {
        if let Ok(mut guard) = pdf_extraction_cache().lock() {
            if guard.len() >= MAX_PDF_CACHE_ENTRIES {
                guard.clear();
            }
            guard.insert(key, output.clone());
        }
    }
    Ok(output)
}

fn parse_pdf_tabular_sheets_uncached(path: &Path) -> Result<PdfExtractionOutput, String> {
    let layout_text = run_pdftotext(path)?;
    let (raw_text, parse_warning) = if count_non_ws(&layout_text) >= MIN_DIGITAL_TEXT_CHARS {
        (layout_text, None)
    } else {
        let ocr_text = run_scanned_pdf_ocr(path)?;
        if count_non_ws(&ocr_text) == 0 {
            return Err("PDF không chứa văn bản hoặc ảnh đọc được.".to_string());
        }
        let warn = "PDF dạng ảnh scan — đã OCR tối đa 10 trang (vie+eng).".to_string();
        (ocr_text, Some(warn))
    };
    let tables = parse_pdf_str_tabular_sheets(&raw_text);
    if tables.is_empty() {
        return Err("PDF rỗng hoặc không trích xuất được dòng dữ liệu.".to_string());
    }
    Ok(PdfExtractionOutput {
        tables,
        parse_warning,
    })
}

pub fn parse_pdf_str_tabular_sheets(raw_text: &str) -> Vec<PdfParsedTable> {
    let line_rows = extract_line_rows(raw_text);
    if line_rows.len() <= 1 {
        return Vec::new();
    }
    if let Some(table_rows) = extract_aligned_table(&line_rows) {
        return vec![
            PdfParsedTable {
                suffix: Some("table".to_string()),
                rows: table_rows,
            },
            PdfParsedTable {
                suffix: Some("lines".to_string()),
                rows: line_rows,
            },
        ];
    }
    vec![PdfParsedTable {
        suffix: None,
        rows: line_rows,
    }]
}

fn count_non_ws(text: &str) -> usize {
    text.chars().filter(|c| !c.is_whitespace()).count()
}

fn run_pdftotext(path: &Path) -> Result<String, String> {
    let path_str = path.to_str().ok_or("Invalid UTF-8 PDF path")?;
    let out = Command::new("pdftotext")
        .args(["-layout", "-enc", "UTF-8", path_str, "-"])
        .output()
        .map_err(|e| format!("pdftotext unavailable: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("pdftotext failed: {}", err.trim()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn run_scanned_pdf_ocr(path: &Path) -> Result<String, String> {
    let path_str = path.to_str().ok_or("Invalid UTF-8 PDF path")?;
    let tmp = TempOcrDir::create()?;
    let prefix = tmp.0.join("page");
    let prefix_str = prefix.to_str().ok_or("Invalid OCR prefix path")?;
    let ppm = Command::new("pdftoppm")
        .args([
            "-png",
            "-r",
            "150",
            "-f",
            "1",
            "-l",
            MAX_OCR_PAGES,
            path_str,
            prefix_str,
        ])
        .output()
        .map_err(|e| format!("pdftoppm unavailable: {e}"))?;
    if !ppm.status.success() {
        let err = String::from_utf8_lossy(&ppm.stderr);
        return Err(format!("pdftoppm failed: {}", err.trim()));
    }
    let mut imgs: Vec<PathBuf> = fs::read_dir(&tmp.0)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("png"))
        .collect();
    imgs.sort();
    ocr_page_images(&imgs)
}

fn ocr_page_images(imgs: &[PathBuf]) -> Result<String, String> {
    let concurrency = imgs.len().clamp(1, 2);
    let mut page_texts = vec![String::new(); imgs.len()];
    let mut first_err: Option<String> = None;

    for (chunk_idx, chunk_paths) in imgs.chunks(concurrency).enumerate() {
        let base_idx = chunk_idx * concurrency;
        let results: Vec<Result<String, String>> = std::thread::scope(|s| {
            let handles: Vec<_> = chunk_paths
                .iter()
                .map(|img| s.spawn(|| run_tesseract_page(img)))
                .collect();
            handles
                .into_iter()
                .map(|h| {
                    h.join()
                        .unwrap_or_else(|_| Err("OCR worker panicked".to_string()))
                })
                .collect()
        });
        for (offset, res) in results.into_iter().enumerate() {
            match res {
                Ok(text) => page_texts[base_idx + offset] = text,
                Err(err) if first_err.is_none() => first_err = Some(err),
                Err(_) => {}
            }
        }
    }
    if let Some(err) = first_err {
        if page_texts.iter().all(String::is_empty) {
            return Err(err);
        }
    }
    Ok(page_texts.join("\u{000C}"))
}

struct OcrWord {
    line_key: (u32, u32, u32),
    left: i32,
    right: i32,
    height: i32,
    text: String,
}

fn run_tesseract_page(img_path: &Path) -> Result<String, String> {
    let img_str = img_path.to_str().ok_or("Invalid image path")?;
    let args_vie = [img_str, "stdout", "-l", "vie+eng", "--psm", "6", "tsv"];
    let attempt = Command::new("tesseract")
        .env("OMP_THREAD_LIMIT", "1")
        .args(args_vie)
        .output();
    let tsv = match attempt {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout).into_owned(),
        _ => {
            let args_eng = [img_str, "stdout", "-l", "eng", "--psm", "6", "tsv"];
            let fallback = Command::new("tesseract")
                .env("OMP_THREAD_LIMIT", "1")
                .args(args_eng)
                .output()
                .map_err(|e| format!("tesseract unavailable: {e}"))?;
            if !fallback.status.success() {
                let err = String::from_utf8_lossy(&fallback.stderr);
                return Err(format!("tesseract failed: {}", err.trim()));
            }
            String::from_utf8_lossy(&fallback.stdout).into_owned()
        }
    };
    Ok(reconstruct_layout_from_tsv(&tsv))
}

fn parse_tsv_word(line: &str) -> Option<OcrWord> {
    let mut parts = line.split('\t');
    let level = parts.next()?.trim();
    if level != "5" {
        return None;
    }
    let _page = parts.next()?;
    let block: u32 = parts.next()?.trim().parse().ok()?;
    let par: u32 = parts.next()?.trim().parse().ok()?;
    let line_num: u32 = parts.next()?.trim().parse().ok()?;
    let _word_num = parts.next()?;
    let left: i32 = parts.next()?.trim().parse().ok()?;
    let _top = parts.next()?;
    let width: i32 = parts.next()?.trim().parse().ok()?;
    let height: i32 = parts.next()?.trim().parse().ok()?;
    let conf: f32 = parts.next()?.trim().parse().unwrap_or(-1.0);
    let raw_text = parts.collect::<Vec<_>>().join(" ");
    let clean = raw_text.trim();
    if clean.is_empty() || conf < 0.0 || is_table_rule_artifact(clean, conf) {
        return None;
    }
    Some(OcrWord {
        line_key: (block, par, line_num),
        left,
        right: left + width.max(1),
        height: height.max(8),
        text: clean.to_string(),
    })
}

fn is_table_rule_artifact(token: &str, conf: f32) -> bool {
    let stripped = token.trim_matches(|c| matches!(c, '|' | '_' | '—' | '=' | '+'));
    stripped.is_empty() && (token.len() > 1 || token == "|" || conf < 70.0)
}

pub(crate) fn reconstruct_layout_from_tsv(tsv: &str) -> String {
    let mut words: Vec<OcrWord> = tsv.lines().skip(1).filter_map(parse_tsv_word).collect();
    words.sort_by_key(|w| (w.line_key, w.left));
    let mut lines = Vec::new();
    let mut cur_key: Option<(u32, u32, u32)> = None;
    let mut cur_buf = String::new();
    let mut prev_right = 0i32;
    let mut prev_h = 16i32;
    for w in words {
        if cur_key != Some(w.line_key) {
            if !cur_buf.is_empty() {
                lines.push(std::mem::take(&mut cur_buf));
            }
            cur_key = Some(w.line_key);
        } else {
            let gap = w.left - prev_right;
            let threshold = ((prev_h.max(w.height) as f32) * 1.4) as i32;
            cur_buf.push_str(if gap >= threshold { "    " } else { " " });
        }
        cur_buf.push_str(&w.text);
        prev_right = w.right;
        prev_h = w.height;
    }
    if !cur_buf.is_empty() {
        lines.push(cur_buf);
    }
    lines.join("\n")
}

fn extract_line_rows(raw_text: &str) -> Vec<Vec<String>> {
    let mut rows = vec![vec![
        "page".to_string(),
        "line_no".to_string(),
        "raw_text".to_string(),
    ]];
    for (page_idx, page_body) in raw_text.split('\u{000C}').enumerate() {
        let mut line_num = 0usize;
        for line in page_body.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            line_num += 1;
            rows.push(vec![
                (page_idx + 1).to_string(),
                line_num.to_string(),
                trimmed.to_string(),
            ]);
        }
    }
    rows
}

fn split_layout_cells(line: &str) -> Vec<String> {
    let mut cells = Vec::new();
    let mut cur = String::new();
    let mut spaces = 0usize;
    for ch in line.trim().chars() {
        if ch == ' ' {
            spaces += 1;
            continue;
        }
        if spaces >= 2 && !cur.is_empty() {
            cells.push(std::mem::take(&mut cur));
        } else if spaces == 1 && !cur.is_empty() {
            cur.push(' ');
        }
        spaces = 0;
        cur.push(ch);
    }
    if !cur.is_empty() {
        cells.push(cur);
    }
    cells
}

fn extract_aligned_table(line_rows: &[Vec<String>]) -> Option<Vec<Vec<String>>> {
    let candidates: Vec<Vec<String>> = line_rows
        .iter()
        .skip(1)
        .filter_map(|row| row.get(2))
        .map(|text| split_layout_cells(text))
        .filter(|cells| cells.len() >= 2)
        .collect();
    if candidates.len() < 2 {
        return None;
    }
    let mut freq: HashMap<usize, usize> = HashMap::new();
    for cells in &candidates {
        *freq.entry(cells.len()).or_insert(0) += 1;
    }
    let (target_cols, best_count) = freq.into_iter().max_by_key(|(cols, cnt)| (*cnt, *cols))?;
    if best_count < 2 {
        return None;
    }
    let matching: Vec<Vec<String>> = candidates
        .into_iter()
        .filter(|cells| cells.len() == target_cols)
        .collect();
    build_aligned_table_rows(matching, target_cols)
}

fn build_aligned_table_rows(
    matching: Vec<Vec<String>>,
    target_cols: usize,
) -> Option<Vec<Vec<String>>> {
    let first = matching.first()?.clone();
    if is_likely_header_row(&first) && matching.len() >= 2 {
        let mut out = vec![first.clone()];
        for row in matching.into_iter().skip(1) {
            if !is_repeated_header_row(&row, &first) {
                out.push(row);
            }
        }
        return (out.len() >= 2).then_some(out);
    }
    let headers: Vec<String> = (1..=target_cols).map(|i| format!("col_{i}")).collect();
    let mut out = Vec::with_capacity(matching.len() + 1);
    out.push(headers);
    out.extend(matching);
    Some(out)
}

fn is_repeated_header_row(row: &[String], header: &[String]) -> bool {
    let matches = row
        .iter()
        .zip(header.iter())
        .filter(|(a, b)| a.eq_ignore_ascii_case(b))
        .count();
    matches * 2 > header.len()
}

fn is_likely_header_row(cells: &[String]) -> bool {
    cells.iter().all(|cell| {
        let first = cell.chars().next();
        cell.chars().any(char::is_alphabetic)
            && !first.is_some_and(|ch| ch.is_ascii_digit() || ch == '+' || ch == '-')
    })
}

#[cfg(test)]
mod tests {
    use super::{
        parse_pdf_str_tabular_sheets, parse_pdf_tabular_sheets, reconstruct_layout_from_tsv,
    };
    use std::fs;
    use std::path::PathBuf;

    fn build_minimal_pdf(text_lines: &[&str]) -> Vec<u8> {
        let mut content = String::from("BT\n/F1 10 Tf\n40 760 Td\n");
        for (idx, line) in text_lines.iter().enumerate() {
            let escaped = line
                .replace('\\', "\\\\")
                .replace('(', "\\(")
                .replace(')', "\\)");
            if idx == 0 {
                content.push_str(&format!("({escaped}) Tj\n"));
            } else {
                content.push_str(&format!("0 -14 Td ({escaped}) Tj\n"));
            }
        }
        content.push_str("ET\n");
        assemble_pdf_objects(&content)
    }

    fn assemble_pdf_objects(stream_body: &str) -> Vec<u8> {
        let objs = [
            "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n".to_string(),
            "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n".to_string(),
            "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n".to_string(),
            "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n".to_string(),
            format!(
                "5 0 obj << /Length {} >>\nstream\n{}endstream\nendobj\n",
                stream_body.len(),
                stream_body
            ),
        ];
        let mut pdf = String::from("%PDF-1.4\n");
        let mut offsets = Vec::new();
        for obj in &objs {
            offsets.push(pdf.len());
            pdf.push_str(obj);
        }
        let xref_pos = pdf.len();
        pdf.push_str(&format!(
            "xref\n0 {}\n0000000000 65535 f \n",
            objs.len() + 1
        ));
        for off in offsets {
            pdf.push_str(&format!("{off:010} 00000 n \n"));
        }
        pdf.push_str(&format!(
            "trailer << /Size {} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n",
            objs.len() + 1
        ));
        pdf.into_bytes()
    }

    #[test]
    fn parses_layout_aligned_table_and_preserves_leading_zeros() {
        let text = "\
SAO KE TAI KHOAN\n\
Ngay GD     Ma GD        So tien      Noi dung\n\
01/12/2026  000123       480000       Thanh toan\n\
02/12/2026  000456       -50000       Hoan tien\n";
        let tables = parse_pdf_str_tabular_sheets(text);
        assert_eq!(tables.len(), 2);
        assert_eq!(tables[0].suffix.as_deref(), Some("table"));
        assert_eq!(tables[1].suffix.as_deref(), Some("lines"));
        assert_eq!(
            tables[0].rows[0],
            vec!["Ngay GD", "Ma GD", "So tien", "Noi dung"]
        );
        assert_eq!(tables[0].rows[1][1], "000123");
    }

    #[test]
    fn degrades_cleanly_to_lines_for_prose_pdf_and_reads_real_pdf_via_poppler() -> Result<(), String>
    {
        let prose =
            parse_pdf_str_tabular_sheets("Hop dong dich vu\nBen A: Cong ty ABC\nBen B: XYZ");
        assert_eq!(prose.len(), 1);
        assert_eq!(prose[0].suffix, None);
        assert_eq!(prose[0].rows[0], vec!["page", "line_no", "raw_text"]);

        let tmp: PathBuf = std::env::temp_dir().join("unit_pdf_smoke.pdf");
        let bytes = build_minimal_pdf(&[
            "DocRef        VendorCode        TotalAmount",
            "INV-01        001234            480000",
            "INV-02        005678            120000",
        ]);
        fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
        let extracted = parse_pdf_tabular_sheets(&tmp);
        let _ = fs::remove_file(&tmp);
        let out = extracted?;
        assert!(out.tables[0].rows.len() >= 3);
        Ok(())
    }

    #[test]
    fn reconstructs_multicolumn_layout_from_tesseract_tsv() {
        let tsv = concat!(
            "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n",
            "5\t1\t1\t2\t1\t1\t46\t206\t45\t17\t88\tMaCT\n",
            "5\t1\t1\t2\t1\t2\t180\t204\t120\t18\t91\tTenNCC\n",
            "5\t1\t1\t2\t1\t3\t520\t200\t90\t18\t92\tSoTien\n",
            "5\t1\t1\t2\t2\t1\t48\t260\t88\t18\t94\tNT-0001\n",
            "5\t1\t1\t2\t2\t2\t180\t258\t50\t18\t95\tCong\n",
            "5\t1\t1\t2\t2\t3\t238\t258\t20\t18\t95\tty\n",
            "5\t1\t1\t2\t2\t4\t266\t258\t40\t18\t95\tABC\n",
            "5\t1\t1\t2\t2\t5\t520\t255\t75\t18\t95\t528.000\n",
            "5\t1\t1\t2\t2\t6\t640\t255\t5\t18\t40\t|\n",
        );
        let layout = reconstruct_layout_from_tsv(tsv);
        let sheets = parse_pdf_str_tabular_sheets(&layout);
        assert_eq!(sheets.len(), 2);
        assert_eq!(sheets[0].suffix.as_deref(), Some("table"));
        assert_eq!(sheets[0].rows[0], vec!["MaCT", "TenNCC", "SoTien"]);
        assert_eq!(sheets[0].rows[1], vec!["NT-0001", "Cong ty ABC", "528.000"]);
    }
}
