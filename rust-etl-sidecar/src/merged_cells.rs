use std::io::{Read, Seek};

use calamine::{Dimensions, Sheets};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MergeRegion {
    pub start_row: usize,
    pub start_col: usize,
    pub end_row: usize,
    pub end_col: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MergeFillOptions {
    pub origin: (usize, usize),
    pub min_row: usize,
}

/// Trích danh sách vùng merge của sheet từ workbook `calamine` (XLSX/XLS).
/// Trả về rỗng nếu định dạng không hỗ trợ metadata vùng merge (ODS/XLSB).
pub fn extract_merge_regions<R: Read + Seek>(
    workbook: &mut Sheets<R>,
    sheet_name: &str,
) -> Vec<MergeRegion> {
    let raw_dims: Option<Vec<Dimensions>> = match workbook {
        Sheets::Xlsx(inner) => inner.worksheet_merge_cells(sheet_name).and_then(Result::ok),
        Sheets::Xls(inner) => inner.worksheet_merge_cells(sheet_name),
        _ => None,
    };

    raw_dims
        .unwrap_or_default()
        .into_iter()
        .map(|dim| MergeRegion {
            start_row: dim.start.0 as usize,
            start_col: dim.start.1 as usize,
            end_row: dim.end.0 as usize,
            end_col: dim.end.1 as usize,
        })
        .collect()
}

/// Forward-fill giá trị ô góc trên-trái của từng vùng merge vào các ô trống bên trong vùng đó,
/// chỉ áp dụng từ `options.min_row` trở xuống để không trộn tiêu đề/banner vào dữ liệu bảng.
pub fn forward_fill_merged_grid(
    rows: &mut [Vec<String>],
    regions: &[MergeRegion],
    options: MergeFillOptions,
) {
    if rows.is_empty() || regions.is_empty() {
        return;
    }
    for region in regions {
        fill_single_region(rows, region, options);
    }
}

fn fill_single_region(rows: &mut [Vec<String>], region: &MergeRegion, options: MergeFillOptions) {
    let (row_offset, col_offset) = options.origin;
    if region.end_row < row_offset || region.end_col < col_offset {
        return;
    }
    let rel_start_row = region.start_row.saturating_sub(row_offset);
    let rel_end_row = (region.end_row - row_offset).min(rows.len().saturating_sub(1));
    let rel_start_col = region.start_col.saturating_sub(col_offset);
    let rel_end_col = region.end_col - col_offset;

    if rel_end_row < options.min_row {
        return;
    }
    let seed = rows
        .get(rel_start_row)
        .and_then(|r| r.get(rel_start_col))
        .map(String::as_str)
        .unwrap_or_default()
        .to_string();
    if seed.is_empty() {
        return;
    }

    let first_fill_row = rel_start_row.max(options.min_row);
    let col_range = (rel_start_col, rel_end_col);
    for row in rows.iter_mut().take(rel_end_row + 1).skip(first_fill_row) {
        fill_row_cells(row, col_range, &seed);
    }
}

fn fill_row_cells(row: &mut Vec<String>, col_range: (usize, usize), seed: &str) {
    let (start_col, end_col) = col_range;
    if row.len() <= end_col {
        row.resize(end_col + 1, String::new());
    }
    for cell in row.iter_mut().take(end_col + 1).skip(start_col) {
        if cell.trim().is_empty() {
            *cell = seed.to_string();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{forward_fill_merged_grid, MergeFillOptions, MergeRegion};

    #[test]
    fn forward_fills_data_merges_and_skips_banner_and_unmerged_gaps() {
        let mut rows = vec![
            vec!["BÁO CÁO".into(), String::new(), String::new()],
            vec!["Ngày".into(), "Nhóm".into(), "Ghi chú".into()],
            vec!["2026-12-01".into(), "Nhóm A".into(), String::new()],
            vec![String::new(), String::new(), "Dòng 2".into()],
            vec![String::new(), String::new(), String::new()],
        ];
        let regions = vec![
            MergeRegion {
                start_row: 0,
                start_col: 0,
                end_row: 0,
                end_col: 2,
            },
            MergeRegion {
                start_row: 2,
                start_col: 0,
                end_row: 4,
                end_col: 0,
            },
            MergeRegion {
                start_row: 2,
                start_col: 1,
                end_row: 3,
                end_col: 1,
            },
        ];

        forward_fill_merged_grid(
            &mut rows,
            &regions,
            MergeFillOptions {
                origin: (0, 0),
                min_row: 2,
            },
        );

        assert_eq!(rows[0], vec!["BÁO CÁO", "", ""]);
        assert_eq!(rows[2], vec!["2026-12-01", "Nhóm A", ""]);
        assert_eq!(rows[3], vec!["2026-12-01", "Nhóm A", "Dòng 2"]);
        assert_eq!(rows[4], vec!["2026-12-01", "", ""]);
    }

    #[test]
    fn respects_non_zero_range_origin_offset() {
        let mut rows = vec![
            vec!["Ngày".into(), "Giá trị".into()],
            vec!["16/12/2026".into(), "100".into()],
            vec![String::new(), "200".into()],
        ];
        let regions = vec![MergeRegion {
            start_row: 3,
            start_col: 1,
            end_row: 4,
            end_col: 1,
        }];

        forward_fill_merged_grid(
            &mut rows,
            &regions,
            MergeFillOptions {
                origin: (2, 1),
                min_row: 1,
            },
        );

        assert_eq!(rows[1], vec!["16/12/2026", "100"]);
        assert_eq!(rows[2], vec!["16/12/2026", "200"]);
    }
}
