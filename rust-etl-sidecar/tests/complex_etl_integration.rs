use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use rust_etl_sidecar::etl::{
    execute_query, execute_transform, EtlQueryRequest, EtlTransformRequest, OutputMode,
};
use rust_etl_sidecar::mcp_handler::{handle_mcp_request, JsonRpcRequest, McpHttpOutcome};
use rust_etl_sidecar::profiler::{profile_file, ProfileOptions};
use rust_etl_sidecar::sandbox_path::{resolve_turn_file, validate_turn_id, SandboxPathError};
use serde_json::{json, Value};

struct TempTurn {
    base: PathBuf,
    turn_id: String,
}

impl TempTurn {
    fn new(prefix: &str, turn_id: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let base = std::env::temp_dir().join(format!("{prefix}_{nanos}_{}", std::process::id()));
        fs::create_dir_all(base.join(turn_id)).unwrap();
        Self {
            base,
            turn_id: turn_id.to_string(),
        }
    }

    fn turn_dir(&self) -> PathBuf {
        self.base.join(&self.turn_id)
    }

    fn write(&self, name: &str, content: &str) {
        fs::write(self.turn_dir().join(name), content).unwrap();
    }

    fn copy_from_data(&self, filename: &str) -> bool {
        let src = resolve_data_dir().join(filename);
        if !src.exists() {
            return false;
        }
        fs::copy(src, self.turn_dir().join(filename)).unwrap();
        true
    }
}

fn resolve_data_dir() -> PathBuf {
    let files_dir = Path::new("../data/files");
    if files_dir.exists() {
        return files_dir.to_path_buf();
    }
    PathBuf::from("../data")
}

impl Drop for TempTurn {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.base);
    }
}

fn default_profile_opts() -> ProfileOptions {
    ProfileOptions {
        max_sample_rows: Some(3),
        max_columns: None,
    }
}

#[test]
fn profiles_all_seven_real_dirty_datasets_from_data_dir() {
    let data_dir = resolve_data_dir();
    if !data_dir.join("erp_semicolon_bom_accounts_800.csv").exists() {
        return;
    }

    let cases = [
        (
            "erp_semicolon_bom_accounts_800.csv",
            "csv",
            Some(";"),
            Some(2),
        ),
        (
            "accounting_invoices_1800_dirty.csv",
            "csv",
            Some(","),
            Some(2),
        ),
        ("enterprise_orders_2500_dirty.xlsx", "xlsx", None, Some(2)),
        ("logistics_tsv_tracking_600.tsv", "tsv", Some("\t"), None),
        ("hr_timesheet_raw_2000.csv", "csv", Some(","), None),
        ("orders_etl_sample_dirty.csv", "csv", Some(","), None),
        ("warehouse_movements_500.csv", "csv", Some(","), None),
    ];

    for (file, exp_fmt, exp_delim, exp_hdr) in cases {
        let summary = profile_file(&data_dir.join(file), &default_profile_opts()).unwrap();
        assert_eq!(summary.format, exp_fmt, "format mismatch for {file}");
        assert_eq!(
            summary.detected_delimiter.as_deref(),
            exp_delim,
            "delim for {file}"
        );
        assert_eq!(
            summary.header_row_index, exp_hdr,
            "headerRowIndex for {file}"
        );
        assert!(summary.row_count.unwrap_or(0) > 10, "rowCount for {file}");
    }
}

#[test]
fn runs_complex_three_way_cte_window_etl_across_real_dirty_data() {
    let turn = TempTurn::new("rust_complex_3way", "turn-3way-01");
    let ok = turn.copy_from_data("erp_semicolon_bom_accounts_800.csv")
        && turn.copy_from_data("accounting_invoices_1800_dirty.csv")
        && turn.copy_from_data("enterprise_orders_2500_dirty.xlsx");
    if !ok {
        return;
    }

    let sql = r#"
        WITH cleaned_erp AS (
            SELECT
                voucher_id,
                bank_account,
                TRIM(LOWER(beneficiary_name)) AS vendor_norm,
                TRY_CAST(REGEXP_REPLACE(amount_vnd, '[^0-9.]', '', 'g') AS DOUBLE) AS amount_num,
                LOWER(TRIM(status)) AS status_norm
            FROM erp_semicolon_bom_accounts_800
            WHERE voucher_id IS NOT NULL
        ),
        ranked_erp AS (
            SELECT
                *,
                ROW_NUMBER() OVER (PARTITION BY bank_account ORDER BY voucher_id) AS rn
            FROM cleaned_erp
            WHERE amount_num > 0
        )
        SELECT
            r.voucher_id,
            r.bank_account,
            CAST(ROUND(r.amount_num, 0) AS BIGINT) AS clean_amount,
            COUNT(o.order_id) AS matched_orders
        FROM ranked_erp r
        LEFT JOIN enterprise_orders_2500_dirty__Orders_Raw o
            ON r.status_norm = LOWER(TRIM(o.status))
        WHERE r.rn = 1 AND r.status_norm = 'paid'
        GROUP BY r.voucher_id, r.bank_account, r.amount_num
        ORDER BY r.voucher_id
    "#;

    let err_sql = r#"
        SELECT voucher_id, bank_account, status
        FROM erp_semicolon_bom_accounts_800
        WHERE LOWER(TRIM(status)) = 'failed'
    "#;

    let res = execute_transform(
        &turn.base,
        &EtlTransformRequest {
            turn_id: turn.turn_id.clone(),
            sql: sql.to_string(),
            error_sql: Some(err_sql.to_string()),
            files: None,
            output_mode: Some(OutputMode::Matrix2d),
            target_columns: Some(vec![
                "voucher_id".into(),
                "bank_account".into(),
                "clean_amount".into(),
                "matched_orders".into(),
            ]),
            protected_formula_columns: Some(vec![0, 2, 5]),
            source_file_label: Some("erp_semicolon_bom_accounts_800.csv".into()),
        },
    )
    .unwrap();

    assert!(res.row_count > 0);
    assert!(res.error_row_count > 0);
    let matrix: Value = serde_json::from_str(
        &fs::read_to_string(turn.turn_dir().join("transformed_matrix.json")).unwrap(),
    )
    .unwrap();
    let first = matrix.as_array().unwrap()[0].as_array().unwrap();
    assert_eq!(first.len(), 7);
    assert_eq!(first[0], "");
    assert_eq!(first[2], "");
    assert_eq!(first[5], "");
}

#[test]
fn aggregates_hr_timesheet_and_warehouse_movements_dirty_files() {
    let turn = TempTurn::new("rust_hr_wh", "turn-hr-wh");
    if !turn.copy_from_data("hr_timesheet_raw_2000.csv")
        || !turn.copy_from_data("warehouse_movements_500.csv")
    {
        return;
    }

    let hr_res = execute_query(
        &turn.base,
        &EtlQueryRequest {
            turn_id: turn.turn_id.clone(),
            sql: r#"
                SELECT emp_id,
                       SUM(TRY_CAST(regular_hours AS DOUBLE)) AS reg_total,
                       SUM(TRY_CAST(ot_hours AS DOUBLE)) AS ot_total
                FROM hr_timesheet_raw_2000
                GROUP BY emp_id
                HAVING SUM(TRY_CAST(ot_hours AS DOUBLE)) > 0
                ORDER BY ot_total DESC
                LIMIT 10
            "#
            .into(),
            files: Some(vec!["hr_timesheet_raw_2000.csv".into()]),
        },
    )
    .unwrap();
    assert_eq!(hr_res.row_count, 10);

    let wh_res = execute_query(
        &turn.base,
        &EtlQueryRequest {
            turn_id: turn.turn_id.clone(),
            sql: r#"
                SELECT UPPER(TRIM(warehouse)) AS wh_norm, COUNT(*) AS tx_cnt
                FROM warehouse_movements_500
                GROUP BY wh_norm
                ORDER BY tx_cnt DESC
            "#
            .into(),
            files: Some(vec!["warehouse_movements_500.csv".into()]),
        },
    )
    .unwrap();
    assert!(wh_res.row_count >= 2);
}

#[test]
fn profiles_and_transforms_large_50k_row_csv_beyond_3mb_quickly() {
    let turn = TempTurn::new("rust_50k_stress", "turn-50k");
    let mut buf = String::with_capacity(3_600_000);
    buf.push_str("id|branch|account_18d|amount|note\n");
    for idx in 0..50_000usize {
        let branch = if idx % 3 == 0 { "HCM" } else { "HN" };
        buf.push_str(&format!(
            "ROW-{idx:05}|{branch}|001100412000{0:06}|{1}|\"Khách hàng số {idx}\"\n",
            idx % 100_000,
            (idx % 500) + 10
        ));
    }
    assert!(buf.len() > 2 * 1024 * 1024);
    turn.write("large_50k.csv", &buf);

    let t0 = Instant::now();
    let prof = profile_file(
        &turn.turn_dir().join("large_50k.csv"),
        &default_profile_opts(),
    )
    .unwrap();
    assert_eq!(prof.detected_delimiter.as_deref(), Some("|"));
    assert_eq!(prof.row_count, Some(50_000));

    let res = execute_transform(
        &turn.base,
        &EtlTransformRequest {
            turn_id: turn.turn_id.clone(),
            sql: "SELECT branch, COUNT(*) AS cnt, SUM(TRY_CAST(amount AS BIGINT)) AS total FROM large_50k GROUP BY branch ORDER BY branch".into(),
            error_sql: None,
            files: Some(vec!["large_50k.csv".into()]),
            output_mode: Some(OutputMode::Objects),
            target_columns: None,
            protected_formula_columns: None,
            source_file_label: None,
        },
    )
    .unwrap();
    assert_eq!(res.row_count, 2);
    assert!(t0.elapsed().as_secs_f64() < 5.0);
}

#[test]
fn handles_empty_header_only_duplicate_cols_and_json_wrappers() {
    let turn = TempTurn::new("rust_edge_cases", "turn-edge");
    turn.write("empty.csv", "");
    turn.write("header_only.csv", "col_a,col_b\n");
    turn.write("dup_cols.csv", "amount,,amount\n10,mid,20\n");
    turn.write("wrapped.json", r#"{"rows":[{"id":"1","val":"ok"}]}"#);

    let empty_prof =
        profile_file(&turn.turn_dir().join("empty.csv"), &default_profile_opts()).unwrap();
    assert_eq!(empty_prof.row_count, Some(0));

    let hdr_prof = profile_file(
        &turn.turn_dir().join("header_only.csv"),
        &default_profile_opts(),
    )
    .unwrap();
    assert_eq!(hdr_prof.row_count, Some(0));
    assert_eq!(hdr_prof.columns, Some(vec!["col_a".into(), "col_b".into()]));

    let res = execute_query(
        &turn.base,
        &EtlQueryRequest {
            turn_id: turn.turn_id.clone(),
            sql: "SELECT d.amount, d.col_2, d.amount_2, w.val FROM dup_cols d CROSS JOIN wrapped w"
                .into(),
            files: Some(vec!["dup_cols.csv".into(), "wrapped.json".into()]),
        },
    )
    .unwrap();
    let parsed: Value = serde_json::from_str(&res.stdout).unwrap();
    assert_eq!(parsed[0]["amount"], "10");
    assert_eq!(parsed[0]["col_2"], "mid");
    assert_eq!(parsed[0]["amount_2"], "20");
    assert_eq!(parsed[0]["val"], "ok");
}

#[test]
fn enforces_security_boundaries_on_turn_ids_files_and_duckdb_sql() {
    let turn = TempTurn::new("rust_sec_bounds", "turn-sec");
    turn.write("ok.csv", "id\n1\n");

    let too_long = "a".repeat(129);
    assert_eq!(
        validate_turn_id(&too_long),
        Err(SandboxPathError::InvalidTurnId)
    );
    assert_eq!(
        resolve_turn_file(&turn.base, "turn-sec", "ok\0.csv", false),
        Err(SandboxPathError::InvalidFilename)
    );

    let blocked_queries = [
        "COPY (SELECT 1) TO '/tmp/pwned.csv'",
        "ATTACH '/tmp/pwned.db' AS pwn",
        "SELECT * FROM read_json_auto('/etc/passwd')",
    ];
    for sql in blocked_queries {
        let res = execute_query(
            &turn.base,
            &EtlQueryRequest {
                turn_id: turn.turn_id.clone(),
                sql: sql.to_string(),
                files: None,
            },
        );
        assert!(res.is_err(), "Expected DuckDB to block SQL: {sql}");
    }
}

#[cfg(unix)]
#[test]
fn blocks_symlink_escape_outside_turn_directory() {
    let turn = TempTurn::new("rust_symlink", "turn-sym");
    let outside = turn.base.join("secret.txt");
    fs::write(&outside, "secret").unwrap();
    let link = turn.turn_dir().join("leak.csv");
    std::os::unix::fs::symlink(&outside, &link).unwrap();

    let res = resolve_turn_file(&turn.base, "turn-sym", "leak.csv", true);
    assert_eq!(res, Err(SandboxPathError::TraversalDetected));
}

#[test]
fn isolates_concurrent_mcp_transform_calls_across_threads() {
    let turn = TempTurn::new("rust_parallel", "shared-base");
    let mut handles = Vec::new();
    for idx in 0..4usize {
        let base = turn.base.clone();
        let tid = format!("turn-par-{idx}");
        fs::create_dir_all(base.join(&tid)).unwrap();
        fs::write(
            base.join(&tid).join("items.csv"),
            format!("id,v\n{idx},{}\n", idx * 10),
        )
        .unwrap();
        handles.push(thread::spawn(move || {
            let req = JsonRpcRequest {
                jsonrpc: "2.0".into(),
                id: Some(json!(idx)),
                method: "tools/call".into(),
                params: Some(json!({
                    "name": "etl_transform",
                    "arguments": {
                        "turnId": tid,
                        "sql": "SELECT id, v FROM items",
                        "outputMode": "matrix_2d"
                    }
                })),
            };
            let McpHttpOutcome::Response(resp) = handle_mcp_request(&base, req) else {
                return false;
            };
            let text = resp.result.unwrap()["content"][0]["text"]
                .as_str()
                .unwrap()
                .to_string();
            let parsed: Value = serde_json::from_str(&text).unwrap();
            parsed["exitCode"] == 0 && parsed["rowCount"] == 1
        }));
    }
    for h in handles {
        assert!(h.join().unwrap());
    }
}

#[test]
fn profiles_digit_prefixed_uuid_and_transforms_via_reported_sql_tables() {
    let turn = TempTurn::new("rust_uuid_sqltables", "turn-uuid-etl");
    let inv_name = "5a081dfe-2b25-44b6-be53-dca2ef7f09a5.csv";
    let erp_name = "786618b5-4bbe-491c-b75c-b08fe244b578.csv";
    let hr_name = "3c870829-5489-4743-89fe-431f7fc44ecd.csv";

    let data_dir = resolve_data_dir();
    fs::copy(
        data_dir.join("accounting_invoices_1800_dirty.csv"),
        turn.turn_dir().join(inv_name),
    )
    .unwrap();
    fs::copy(
        data_dir.join("erp_semicolon_bom_accounts_800.csv"),
        turn.turn_dir().join(erp_name),
    )
    .unwrap();
    fs::copy(
        data_dir.join("hr_timesheet_raw_2000.csv"),
        turn.turn_dir().join(hr_name),
    )
    .unwrap();

    let inv_prof = profile_file(&turn.turn_dir().join(inv_name), &default_profile_opts()).unwrap();
    let erp_prof = profile_file(&turn.turn_dir().join(erp_name), &default_profile_opts()).unwrap();
    let hr_prof = profile_file(&turn.turn_dir().join(hr_name), &default_profile_opts()).unwrap();

    let inv_tbl = &inv_prof.sql_tables.unwrap()[0];
    let erp_tbl = &erp_prof.sql_tables.unwrap()[0];
    let hr_tbl = &hr_prof.sql_tables.unwrap()[0];
    assert_eq!(inv_tbl, "t_5a081dfe_2b25_44b6_be53_dca2ef7f09a5");
    assert_eq!(erp_tbl, "t_786618b5_4bbe_491c_b75c_b08fe244b578");
    assert_eq!(hr_tbl, "t_3c870829_5489_4743_89fe_431f7fc44ecd");

    let sql = format!(
        "SELECT '{inv_name}' AS src, invoice_no AS doc_id FROM {inv_tbl} WHERE TRY_CAST(qty AS DOUBLE) > 0 \
         UNION ALL SELECT '{erp_name}' AS src, voucher_id AS doc_id FROM {erp_tbl} WHERE amount_vnd <> '' \
         UNION ALL SELECT '{hr_name}' AS src, emp_id AS doc_id FROM {hr_tbl} WHERE TRY_CAST(regular_hours AS DOUBLE) >= 0 LIMIT 200"
    );
    let error_sql = format!(
        "SELECT '{inv_name}' AS source_file, invoice_no AS doc_id, 'invalid_qty' AS reason FROM {inv_tbl} WHERE COALESCE(TRY_CAST(qty AS DOUBLE), -1) <= 0 \
         UNION ALL SELECT '{hr_name}' AS source_file, emp_id AS doc_id, 'negative_hours' AS reason FROM {hr_tbl} WHERE COALESCE(TRY_CAST(regular_hours AS DOUBLE), -1) < 0 OR COALESCE(TRY_CAST(ot_hours AS DOUBLE), -1) < 0"
    );

    let req = JsonRpcRequest {
        jsonrpc: "2.0".into(),
        id: Some(json!(10)),
        method: "tools/call".into(),
        params: Some(json!({
            "name": "etl_transform",
            "arguments": {
                "turnId": turn.turn_id,
                "sql": sql,
                "errorSql": error_sql,
                "outputMode": "matrix_2d"
            }
        })),
    };
    let resp = match handle_mcp_request(&turn.base, req) {
        McpHttpOutcome::Response(r) => Some(r),
        McpHttpOutcome::Accepted => None,
    }
    .unwrap();
    let text = resp.result.unwrap()["content"][0]["text"]
        .as_str()
        .unwrap()
        .to_string();
    let parsed: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(parsed["exitCode"], 0);
    assert!(parsed["errorRowCount"].as_u64().unwrap() > 10);
    let err_csv = fs::read_to_string(turn.turn_dir().join("error_rows.csv")).unwrap();
    assert!(err_csv.contains(inv_name));
    assert!(err_csv.contains(hr_name));
    assert!(turn.turn_dir().join("transformed_matrix.json").exists());
}

fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in bytes {
        crc ^= u32::from(b);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

fn build_stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut archive = Vec::new();
    let mut central = Vec::new();
    for &(name, data) in entries {
        let offset = archive.len() as u32;
        let crc = crc32_ieee(data);
        let size = data.len() as u32;
        let nlen = name.len() as u16;
        archive.extend_from_slice(&[0x50, 0x4B, 0x03, 0x04, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        archive.extend_from_slice(&crc.to_le_bytes());
        archive.extend_from_slice(&size.to_le_bytes());
        archive.extend_from_slice(&size.to_le_bytes());
        archive.extend_from_slice(&nlen.to_le_bytes());
        archive.extend_from_slice(&0u16.to_le_bytes());
        archive.extend_from_slice(name.as_bytes());
        archive.extend_from_slice(data);

        central.extend_from_slice(&[0x50, 0x4B, 0x01, 0x02, 20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&nlen.to_le_bytes());
        central.extend_from_slice(&[0; 12]);
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name.as_bytes());
    }
    let cd_offset = archive.len() as u32;
    let cd_size = central.len() as u32;
    let count = entries.len() as u16;
    archive.extend_from_slice(&central);
    archive.extend_from_slice(&[0x50, 0x4B, 0x05, 0x06, 0, 0, 0, 0]);
    archive.extend_from_slice(&count.to_le_bytes());
    archive.extend_from_slice(&count.to_le_bytes());
    archive.extend_from_slice(&cd_size.to_le_bytes());
    archive.extend_from_slice(&cd_offset.to_le_bytes());
    archive.extend_from_slice(&0u16.to_le_bytes());
    archive
}

fn build_merged_xlsx_bytes() -> Vec<u8> {
    let ct = r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#;
    let rels = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
    let wb = r#"<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="CongNo" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
    let wb_rels = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#;
    let sheet = r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>BAO CAO CONG NO</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>ngay</t></is></c><c r="B2" t="inlineStr"><is><t>doi_tac</t></is></c><c r="C2" t="inlineStr"><is><t>so_tien</t></is></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>16/12/2026</t></is></c><c r="B3" t="inlineStr"><is><t>Công ty TNHH Thành Đạt</t></is></c><c r="C3" t="inlineStr"><is><t>480.000 đ</t></is></c></row><row r="4"><c r="B4" t="inlineStr"><is><t>CTY CP Thành Đạt</t></is></c><c r="C4" t="inlineStr"><is><t>(500,000)</t></is></c></row><row r="5"><c r="B5" t="inlineStr"><is><t>Đối tác mới</t></is></c><c r="C5" t="inlineStr"><is><t>invalid</t></is></c></row></sheetData><mergeCells count="2"><mergeCell ref="A1:C1"/><mergeCell ref="A3:A5"/></mergeCells></worksheet>"#;
    build_stored_zip(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", rels.as_bytes()),
        ("xl/workbook.xml", wb.as_bytes()),
        ("xl/_rels/workbook.xml.rels", wb_rels.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet.as_bytes()),
    ])
}

#[test]
fn profiles_and_transforms_merged_xlsx_with_duckdb_macros() -> Result<(), Box<dyn std::error::Error>>
{
    let turn = TempTurn::new("rust_merged_macros", "turn-merged-macros");
    let xlsx_path = turn.turn_dir().join("cong_no_merge.xlsx");
    fs::write(&xlsx_path, build_merged_xlsx_bytes())?;

    let profile = profile_file(&xlsx_path, &default_profile_opts())?;
    assert_eq!(profile.header_row_index, Some(1));
    assert_eq!(profile.row_count, Some(3));
    let samples = profile.sample_rows.unwrap_or_default();
    assert_eq!(samples.len(), 3);
    assert!(samples
        .iter()
        .all(|r| r.first().map(String::as_str) == Some("16/12/2026")));

    let res = execute_transform(
        &turn.base,
        &EtlTransformRequest {
            turn_id: turn.turn_id.clone(),
            files: None,
            sql: "SELECT CAST(parse_date_smart(ngay) AS VARCHAR) AS ngay_iso, \
                  vn_norm_name(doi_tac) AS partner_key, parse_money_smart(so_tien) AS amt \
                  FROM cong_no_merge WHERE COALESCE(parse_money_smart(so_tien), -1) >= 0"
                .into(),
            error_sql: Some(
                "SELECT ngay, doi_tac, so_tien FROM cong_no_merge \
                 WHERE COALESCE(parse_money_smart(so_tien), -1) < 0"
                    .into(),
            ),
            output_mode: Some(OutputMode::Matrix2d),
            target_columns: None,
            protected_formula_columns: None,
            source_file_label: None,
        },
    )?;
    assert_eq!(res.row_count, 1);
    assert_eq!(res.error_row_count, 2);
    let matrix = fs::read_to_string(turn.turn_dir().join("transformed_matrix.json"))?;
    assert!(matrix.contains("2026-12-16"));
    assert!(matrix.contains("THANH DAT"));
    Ok(())
}

#[test]
fn profiles_and_transforms_jsonl_logs_and_json_array() -> Result<(), Box<dyn std::error::Error>> {
    let turn = TempTurn::new("rust_jsonl_etl", "turn-jsonl");
    let jsonl_path = turn.turn_dir().join("audit_events.jsonl");
    let json_path = turn.turn_dir().join("vendors.json");
    fs::write(
        &jsonl_path,
        "{\"mst\":\"0312345678\",\"amount\":\"480.000\",\"status\":\"ok\"}\n\
         {\"mst\":\"0109998888\",\"amount\":\"-50000\",\"status\":\"err\",\"note\":\"refund\"}\n",
    )?;
    fs::write(
        &json_path,
        "[{\"mst\":\"0312345678\",\"vendor\":\"Cong ty A\"}]",
    )?;

    let prof = profile_file(&jsonl_path, &default_profile_opts())?;
    assert_eq!(prof.format, "jsonl");
    assert_eq!(
        prof.sql_tables.as_deref(),
        Some(&["audit_events".to_string()][..])
    );
    assert_eq!(prof.row_count, Some(2));

    let res = execute_transform(
        &turn.base,
        &EtlTransformRequest {
            turn_id: turn.turn_id.clone(),
            files: None,
            sql: "SELECT e.mst, v.vendor, parse_money_smart(e.amount) AS amt \
                  FROM audit_events e JOIN vendors v ON e.mst = v.mst"
                .into(),
            error_sql: Some(
                "SELECT mst, amount FROM audit_events WHERE TRY_CAST(amount AS DOUBLE) < 0".into(),
            ),
            output_mode: Some(OutputMode::Matrix2d),
            target_columns: None,
            protected_formula_columns: None,
            source_file_label: None,
        },
    )?;
    assert_eq!(res.row_count, 1);
    assert_eq!(res.error_row_count, 1);
    Ok(())
}

#[test]
fn profiles_and_joins_tt78_xml_invoice_and_flat_xml() -> Result<(), Box<dyn std::error::Error>> {
    let turn = TempTurn::new("rust_xml_tt78", "turn-xml");
    let xml_path = turn.turn_dir().join("hoa_don_01.xml");
    let flat_path = turn.turn_dir().join("flat_records.xml");
    fs::write(
        &xml_path,
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><HDon><DLHDon>\
         <TTChung><SHDon>000088</SHDon><NLap>16/12/2026</NLap></TTChung>\
         <NDHDon><NBan><MST>0301112223</MST></NBan><DSHHDVu>\
         <HHDVu><STT>1</STT><THHDVu>Server</THHDVu><ThTien>2000000</ThTien></HHDVu>\
         </DSHHDVu><TToan><TgTTTBSo>2000000</TgTTTBSo></TToan></NDHDon>\
         </DLHDon></HDon>",
    )?;
    fs::write(
        &flat_path,
        "<records><rec><code_id>A1</code_id><note>OK</note></rec></records>",
    )?;

    let prof = profile_file(&xml_path, &default_profile_opts())?;
    assert_eq!(prof.format, "xml");
    assert_eq!(
        prof.sql_tables.unwrap_or_default(),
        vec!["hoa_don_01__header", "hoa_don_01__items"]
    );
    let flat_prof = profile_file(&flat_path, &default_profile_opts())?;
    assert_eq!(
        flat_prof.sql_tables.unwrap_or_default(),
        vec!["flat_records"]
    );

    let res = execute_transform(
        &turn.base,
        &EtlTransformRequest {
            turn_id: turn.turn_id.clone(),
            files: None,
            sql: "SELECT h.invoice_no, h.seller_mst, i.item_name, i.line_amount, f.note \
                  FROM hoa_don_01__header h \
                  JOIN hoa_don_01__items i ON h.invoice_key = i.invoice_key \
                  CROSS JOIN flat_records f"
                .into(),
            error_sql: None,
            output_mode: Some(OutputMode::Matrix2d),
            target_columns: None,
            protected_formula_columns: None,
            source_file_label: None,
        },
    )?;
    assert_eq!(res.row_count, 1);
    Ok(())
}

fn build_test_minimal_pdf(text_lines: &[&str]) -> Vec<u8> {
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
    let objs = [
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n".to_string(),
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n".to_string(),
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n".to_string(),
        "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n".to_string(),
        format!("5 0 obj << /Length {} >>\nstream\n{}endstream\nendobj\n", content.len(), content),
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
fn profiles_and_transforms_digital_pdf_table_with_duckdb() -> Result<(), Box<dyn std::error::Error>>
{
    let turn = TempTurn::new("rust_pdf_etl", "turn-pdf");
    let pdf_path = turn.turn_dir().join("bank_stmt.pdf");
    let bytes = build_test_minimal_pdf(&[
        "SAO KE NGAN HANG",
        "TxnDate         RefCode         Amount          Note",
        "2026-12-01      000988          480000          Thu tien",
        "2026-12-02      000999          -50000          Phi giao dich",
    ]);
    fs::write(&pdf_path, bytes)?;

    let prof = profile_file(&pdf_path, &default_profile_opts())?;
    assert_eq!(prof.format, "pdf");
    assert_eq!(
        prof.sql_tables.unwrap_or_default(),
        vec!["bank_stmt__table", "bank_stmt__lines"]
    );

    let res = execute_transform(
        &turn.base,
        &EtlTransformRequest {
            turn_id: turn.turn_id.clone(),
            files: None,
            sql: "SELECT TxnDate, RefCode, Amount FROM bank_stmt__table WHERE TRY_CAST(Amount AS DOUBLE) > 0".into(),
            error_sql: Some("SELECT RefCode, Amount FROM bank_stmt__table WHERE TRY_CAST(Amount AS DOUBLE) < 0".into()),
            output_mode: Some(OutputMode::Matrix2d),
            target_columns: None,
            protected_formula_columns: None,
            source_file_label: None,
        },
    )?;
    assert_eq!(res.row_count, 1);
    assert_eq!(res.error_row_count, 1);
    Ok(())
}
