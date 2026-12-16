use duckdb::Connection;

use super::EtlError;

const NORMALIZATION_MACROS_SQL: &str = r#"
CREATE OR REPLACE MACRO _etl_strip_currency(val) AS (
    REGEXP_REPLACE(
        TRIM(COALESCE(CAST(val AS VARCHAR), '')),
        'VND|USD|EUR|[đ₫$€\s()]',
        '',
        'gi'
    )
);

CREATE OR REPLACE MACRO _etl_money_digits(b) AS (
    CASE
        WHEN REGEXP_MATCHES(b, '^[+-]?\d{1,3}(\.\d{3})+(,\d+)?$')
            THEN REPLACE(REPLACE(b, '.', ''), ',', '.')
        WHEN REGEXP_MATCHES(b, '^[+-]?\d+,\d{1,2}$')
            THEN REPLACE(b, ',', '.')
        WHEN REGEXP_MATCHES(b, '^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$')
            THEN REPLACE(b, ',', '')
        ELSE b
    END
);

CREATE OR REPLACE MACRO parse_money_smart(val) AS (
    CASE
        WHEN TRIM(COALESCE(CAST(val AS VARCHAR), '')) = '' THEN NULL
        WHEN REGEXP_MATCHES(TRIM(CAST(val AS VARCHAR)), '^\(.*\)$')
            THEN -1.0 * TRY_CAST(_etl_money_digits(_etl_strip_currency(val)) AS DOUBLE)
        ELSE TRY_CAST(_etl_money_digits(_etl_strip_currency(val)) AS DOUBLE)
    END
);

CREATE OR REPLACE MACRO parse_date_smart(val) AS (
    COALESCE(
        TRY_CAST(NULLIF(TRIM(CAST(val AS VARCHAR)), '') AS DATE),
        CAST(TRY_STRPTIME(TRIM(CAST(val AS VARCHAR)), '%d/%m/%Y') AS DATE),
        CAST(TRY_STRPTIME(TRIM(CAST(val AS VARCHAR)), '%Y/%m/%d') AS DATE),
        CAST(TRY_STRPTIME(TRIM(CAST(val AS VARCHAR)), '%Y.%m.%d') AS DATE),
        CAST(TRY_STRPTIME(TRIM(CAST(val AS VARCHAR)), '%d.%m.%Y') AS DATE),
        CAST(TRY_STRPTIME(TRIM(CAST(val AS VARCHAR)), '%d-%b-%Y') AS DATE),
        CAST(TRY_STRPTIME(TRIM(CAST(val AS VARCHAR)), '%d/%m/%y') AS DATE),
        CASE
            WHEN TRY_CAST(TRIM(CAST(val AS VARCHAR)) AS INTEGER) BETWEEN 20000 AND 80000
                THEN DATE '1899-12-30' + TRY_CAST(TRIM(CAST(val AS VARCHAR)) AS INTEGER)
            ELSE NULL
        END
    )
);

CREATE OR REPLACE MACRO _etl_unaccent_lower(val) AS (
    TRANSLATE(
        LOWER(COALESCE(CAST(val AS VARCHAR), '')),
        'àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ',
        'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd'
    )
);

CREATE OR REPLACE MACRO vn_norm_name(val) AS (
    UPPER(
        TRIM(
            REGEXP_REPLACE(
                REGEXP_REPLACE(
                    REGEXP_REPLACE(_etl_unaccent_lower(val), '[^a-z0-9\s]', ' ', 'g'),
                    '\b(cong ty|cty|trach nhiem huu han|tnhh|co phan|cp|mtv)\b',
                    ' ',
                    'g'
                ),
                '\s+',
                ' ',
                'g'
            )
        )
    )
);
"#;

/// Đăng ký các DuckDB SQL macro chuẩn hóa tiền tệ, ngày tháng và tên đối tác tiếng Việt.
pub fn register_normalization_macros(conn: &Connection) -> Result<(), EtlError> {
    conn.execute_batch(NORMALIZATION_MACROS_SQL)
        .map_err(|e| EtlError::SqlExecution(format!("Failed to register ETL macros: {e}")))
}

#[cfg(test)]
mod tests {
    use duckdb::Connection;

    use super::register_normalization_macros;

    fn query_opt_f64(
        conn: &Connection,
        sql: &str,
    ) -> Result<Option<f64>, Box<dyn std::error::Error>> {
        let val: Option<f64> = conn.query_row(sql, [], |r| r.get(0))?;
        Ok(val)
    }

    fn query_opt_str(
        conn: &Connection,
        sql: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error>> {
        let val: Option<String> = conn.query_row(sql, [], |r| r.get(0))?;
        Ok(val)
    }

    #[test]
    fn parses_money_formats_and_returns_null_on_invalid() -> Result<(), Box<dyn std::error::Error>>
    {
        let conn = Connection::open_in_memory()?;
        register_normalization_macros(&conn)?;

        assert_eq!(
            query_opt_f64(&conn, "SELECT parse_money_smart('480.000 đ')")?,
            Some(480_000.0)
        );
        assert_eq!(
            query_opt_f64(&conn, "SELECT parse_money_smart('376,62')")?,
            Some(376.62)
        );
        assert_eq!(
            query_opt_f64(&conn, "SELECT parse_money_smart('1,250,000 VND')")?,
            Some(1_250_000.0)
        );
        assert_eq!(
            query_opt_f64(&conn, "SELECT parse_money_smart('(500,000)')")?,
            Some(-500_000.0)
        );
        assert_eq!(
            query_opt_f64(&conn, "SELECT parse_money_smart('N/A')")?,
            None
        );
        assert_eq!(
            query_opt_f64(&conn, "SELECT parse_money_smart('   ')")?,
            None
        );
        Ok(())
    }

    #[test]
    fn parses_dates_and_returns_null_on_impossible_calendar(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let conn = Connection::open_in_memory()?;
        register_normalization_macros(&conn)?;

        assert_eq!(
            query_opt_str(
                &conn,
                "SELECT CAST(parse_date_smart('2026-12-16') AS VARCHAR)"
            )?,
            Some("2026-12-16".into())
        );
        assert_eq!(
            query_opt_str(
                &conn,
                "SELECT CAST(parse_date_smart('16/12/2026') AS VARCHAR)"
            )?,
            Some("2026-12-16".into())
        );
        assert_eq!(
            query_opt_str(
                &conn,
                "SELECT CAST(parse_date_smart('16-Dec-2026') AS VARCHAR)"
            )?,
            Some("2026-12-16".into())
        );
        assert_eq!(
            query_opt_str(
                &conn,
                "SELECT CAST(parse_date_smart('2026.12.16') AS VARCHAR)"
            )?,
            Some("2026-12-16".into())
        );
        assert_eq!(
            query_opt_str(&conn, "SELECT CAST(parse_date_smart('45658') AS VARCHAR)")?,
            Some("2025-01-01".into())
        );
        assert_eq!(
            query_opt_str(
                &conn,
                "SELECT CAST(parse_date_smart('31/02/2026') AS VARCHAR)"
            )?,
            None
        );
        assert_eq!(
            query_opt_str(
                &conn,
                "SELECT CAST(parse_date_smart('not-a-date') AS VARCHAR)"
            )?,
            None
        );
        Ok(())
    }

    #[test]
    fn normalizes_vietnamese_company_names() -> Result<(), Box<dyn std::error::Error>> {
        let conn = Connection::open_in_memory()?;
        register_normalization_macros(&conn)?;

        assert_eq!(
            query_opt_str(
                &conn,
                "SELECT vn_norm_name('Công ty TNHH MTV Sữa Việt Nam')"
            )?,
            Some("SUA VIET NAM".into())
        );
        assert_eq!(
            query_opt_str(&conn, "SELECT vn_norm_name('  CTY CP Thương Mại Á Châu  ')")?,
            Some("THUONG MAI A CHAU".into())
        );
        assert_eq!(
            query_opt_str(&conn, "SELECT vn_norm_name('Đạt Phát JSC')")?,
            Some("DAT PHAT JSC".into())
        );
        Ok(())
    }
}
