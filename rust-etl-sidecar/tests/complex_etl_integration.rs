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
        let src = Path::new("../data").join(filename);
        if !src.exists() {
            return false;
        }
        fs::copy(src, self.turn_dir().join(filename)).unwrap();
        true
    }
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
    let data_dir = Path::new("../data");
    if !data_dir.exists() {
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

    fs::copy(
        Path::new("../data").join("accounting_invoices_1800_dirty.csv"),
        turn.turn_dir().join(inv_name),
    )
    .unwrap();
    fs::copy(
        Path::new("../data").join("erp_semicolon_bom_accounts_800.csv"),
        turn.turn_dir().join(erp_name),
    )
    .unwrap();
    fs::copy(
        Path::new("../data").join("hr_timesheet_raw_2000.csv"),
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
