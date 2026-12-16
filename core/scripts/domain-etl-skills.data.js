/**
 * Bộ playbook ETL chuyên ngành doanh nghiệp Việt Nam (Ngân hàng, TMĐT, ERP/VAT, Hành chính công)
 * tận dụng 3 macro DuckDB (`parse_money_smart`, `parse_date_smart`, `vn_norm_name`)
 * và tự động forward-fill ô merge Excel (`merged_cells`).
 */
const DOMAIN_ETL_SKILLS = [
  {
    slug: 'bank-statement-reconcile',
    name: 'Đối soát sao kê ngân hàng & ủy nhiệm chi',
    description:
      'Chuẩn hóa sao kê đa ngân hàng (Nợ/Có), bảo toàn số TK >= 15 số, dùng macro DuckDB đối chiếu ủy nhiệm chi.',
    tools: [
      'etl_query',
      'etl_transform',
      'run_python',
      'get_sheet_structure',
      'batch_update_values',
      'upload_artifact_file',
    ],
    tags: [
      'ngân hàng',
      'sao kê',
      'nợ có',
      'ủy nhiệm chi',
      'kho bạc',
      'bank_account',
      'đối soát ngân hàng',
    ],
    metadata: {
      autoLoad: true,
      triggers: [
        'đối soát sao kê ngân hàng với danh sách ủy nhiệm chi',
        'chuẩn hóa sao kê ngân hàng tách cột nợ và có',
        'lọc giao dịch ngân hàng lỗi và giữ nguyên số tài khoản dài',
        'đối chiếu giao dịch chuyển khoản ngân hàng theo tên đối tác',
        'bank statement debit credit reconciliation',
      ],
    },
    instructions: `# Playbook Đối soát Sao kê Ngân hàng & Ủy nhiệm chi

1. **Ưu tiên DuckDB SQL (\`etl_query\` / \`etl_transform\`)** khi đọc sao kê CSV (\`;\` / \`,\`) hoặc Excel nhiều sheet:
   - Dùng \`parse_date_smart(tx_date)\` để chuẩn hóa ngày giao dịch về \`DATE\` (lọc ngày bất khả thi như \`30/02\` trả \`NULL\`).
   - Dùng \`parse_money_smart(col)\` để chuyển cả định dạng \`480.000 đ\`, \`1,250,000 VND\`, số âm ngoặc kế toán \`(500,000)\` → \`DOUBLE\`. Tách rõ \`debit\` (chi) vs \`credit\` (thu); không cộng gộp nếu thiếu cột dấu.
   - Dùng \`vn_norm_name(beneficiary_name)\` khi đối chiếu tên người thụ hưởng/đối tác giữa sao kê và bảng ủy nhiệm chi.
2. **Bảo toàn định danh tài khoản:** Giữ nguyên cột \`bank_account\` / \`account_no\` dạng \`VARCHAR\` chuỗi văn bản để không mất số \`0\` đầu và không biến số 16–19 chữ số thành \`1.23E+17\`.
3. **Xuất lỗi & HITL:** Đẩy mọi dòng thiếu tên thụ hưởng, tiền âm/rỗng, sai ngày, hoặc trùng mã chứng từ (\`voucher_id\`) ra \`error_rows.csv\` kèm \`source_file\` và \`error_reason\`. Chỉ gọi \`batch_update_values\` hoặc \`upload_artifact_file\` khi dữ liệu đã sạch và đi qua duyệt HITL.`,
  },
  {
    slug: 'ecommerce-payout-reconcile',
    name: 'Đối soát đơn hàng & payout sàn TMĐT (Shopee, TikTok, Lazada)',
    description:
      'Đối chiếu đơn hàng nhiều SKU theo (order_id, sku), xử lý hoàn trả Returns_Adjustment, kiểm tra phí sàn & COD.',
    tools: [
      'etl_query',
      'etl_transform',
      'run_python',
      'get_sheet_structure',
      'batch_update_values',
      'upload_artifact_file',
    ],
    tags: [
      'tmđt',
      'thương mại điện tử',
      'shopee',
      'tiktok shop',
      'lazada',
      'payout',
      'hoàn trả',
      'cod',
    ],
    metadata: {
      autoLoad: true,
      triggers: [
        'đối soát đơn hàng sàn thương mại điện tử shopee tiktok lazada',
        'đối chiếu đơn hàng và hoàn trả returns_adjustment theo mã sku',
        'kiểm tra chênh lệch phí sàn và tiền payout cod đơn hàng',
        'chuẩn hóa đơn hàng nhiều sku trên shopee không xóa nhầm order_id',
        'ecommerce order settlement and payout reconciliation',
      ],
    },
    instructions: `# Playbook Đối soát Đơn hàng & Payout TMĐT

1. **Khóa đơn nhiều SKU:** Tuyệt đối KHÔNG dedup chỉ theo \`order_id\` vì 1 đơn hàng có thể chứa nhiều dòng SKU; chỉ coi là trùng lặp khi trùng cả cặp \`(order_id, sku)\`.
2. **Kết hợp bảng hoàn trả & danh mục chuẩn:**
   - Khi workbook có nhiều sheet (như \`Orders_Raw\` và \`Returns_Adjustment\`), dùng \`etl_query\` / \`etl_transform\` JOIN theo \`order_id\` (hoặc \`sku\`) để cập nhật trạng thái đơn hoàn/hủy (\`Refunded\` / \`Cancelled\`).
   - Dùng \`parse_date_smart()\` và \`parse_money_smart()\` chuẩn hóa ngày đặt, giá bán, phí sàn và tiền COD thực nhận; chuẩn hóa Kênh bán (\`Shopee\`, \`TikTok Shop\`, \`Lazada\`, \`Website\`) và SĐT 10 số bắt đầu bằng \`0\`.
3. **Lọc dòng lỗi & ghi Sheet bảo toàn mẫu:**
   - Tách đơn \`qty <= 0\`, giá âm/rỗng, sai ngày, SKU không hợp lệ hoặc trùng \`(order_id, sku)\` ra \`error_rows.csv\` (có \`source_file\`, \`error_reason\`).
   - Nếu ghi kết quả lên Google Sheets theo mẫu có cột công thức, bắt buộc gọi \`get_sheet_structure\` trước rồi ghi đúng \`writableColumns\` qua \`batch_update_values\` (truyền \`insertBeforeRow: totalFooterRowIndex\` nếu có dòng tổng cộng).`,
  },
  {
    slug: 'erp-invoice-tax-reconcile',
    name: 'Đối soát ERP Việt Nam, Hóa đơn VAT & Công nợ NCC',
    description:
      'Xử lý CSV ERP dấu ; UTF-8 BOM, bỏ banner/Subtotal, giữ MST số 0 đầu, kiểm tra VAT và đối soát NCC qua vn_norm_name.',
    tools: [
      'etl_query',
      'etl_transform',
      'run_python',
      'get_sheet_structure',
      'batch_update_values',
      'upload_artifact_file',
    ],
    tags: [
      'erp',
      'hóa đơn vat',
      'mã số thuế',
      'mst',
      'công nợ',
      'thuế suất',
      'bảng kê hóa đơn',
    ],
    metadata: {
      autoLoad: true,
      triggers: [
        'đối soát hóa đơn vat và công nợ nhà cung cấp từ file erp',
        'chuẩn hóa bảng kê hóa đơn thuế suất và giữ nguyên mã số thuế',
        'lọc hóa đơn đầu vào có số lượng âm hoặc sai định dạng ngày',
        'đối soát danh sách nhà cung cấp người thụ hưởng giữa các file',
        'erp tax invoice and vendor reconciliation',
      ],
    },
    instructions: `# Playbook Đối soát ERP Việt Nam & Hóa đơn VAT

1. **Làm sạch rác ERP & Hóa đơn:**
   - Hệ thống đã tự phát hiện delimiter (\`;\` / \`,\`) và bỏ banner khi nạp \`SqlTables\`, nhưng cần chủ động loại bỏ các dòng tổng kết lẫn trong dữ liệu (như \`Subtotal\`, \`TỔNG CỘNG\`, \`Cộng nhóm tới ...\`) ở mệnh đề \`WHERE\`.
   - Chuẩn hóa đơn giá nguyên tệ đa định dạng (\`376,62\`, \`480.000 đ\`, \`1,250,000 VND\`) bằng \`parse_money_smart()\` và ngày hóa đơn bằng \`parse_date_smart()\`.
2. **Quy tắc Mã số thuế & VAT:**
   - Giữ nguyên chuỗi \`MST\` / \`tax_code\` (đủ 10 ký tự hoặc \`10-3\` chi nhánh, bảo toàn số \`0\` ở đầu).
   - Chuẩn hóa thuế suất VAT về số thập phân chuẩn (\`0\`, \`0.05\`, \`0.08\`, \`0.1\`).
3. **Đối soát nhà cung cấp & Tách lỗi:**
   - Dùng \`vn_norm_name(vendor_name)\` để JOIN mờ tên NCC/người thụ hưởng giữa các file (tự bỏ dấu & \`CÔNG TY\`/\`CTY\`/\`TNHH\`/\`CP\`/\`MTV\`), đồng thời cảnh báo riêng các tên gần giống cần kiểm tra tay.
   - Đẩy hóa đơn trùng \`invoice_no\`, thiếu NCC/MST, số lượng \`<= 0\`, đơn giá âm/rỗng, hoặc sai ngày ra \`error_rows.csv\` kèm \`source_file\` và \`error_reason\`.`,
  },
  {
    slug: 'public-admin-timesheet-report',
    name: 'Tổng hợp biểu mẫu hành chính công & bảng chấm công gộp ô',
    description:
      'Xử lý Excel gộp ô dọc ở cột Phòng ban/Ngày, UNPIVOT bảng ngang 31 ngày và tổng hợp trước dòng TỔNG CỘNG.',
    tools: [
      'etl_query',
      'etl_transform',
      'run_python',
      'get_sheet_structure',
      'batch_update_values',
      'upload_artifact_file',
    ],
    tags: [
      'hành chính công',
      'chấm công',
      'nhân sự',
      'gộp ô',
      'unpivot',
      '31 ngày',
      'báo cáo tổng hợp',
    ],
    metadata: {
      autoLoad: true,
      triggers: [
        'tổng hợp bảng chấm công nhân sự và giờ tăng ca theo phòng ban',
        'chuẩn hóa biểu mẫu excel hành chính công có gộp ô dọc',
        'xoay bảng ngang 31 ngày thành dữ liệu chuẩn unpivot',
        'gộp nhiều sheet báo cáo hành chính bảo toàn dòng tổng cộng',
        'public administration merged excel matrix and timesheet report',
      ],
    },
    instructions: `# Playbook Biểu mẫu Hành chính công & Bảng chấm công

1. **Dữ liệu Excel có ô merge dọc (\`merged_cells\`):**
   - Sidecar Rust đã tự forward-fill giá trị từ ô neo xuống các ô trống trong vùng merge dưới dòng header, không cần tự viết vòng lặp Python lấp ô merge nếu \`SampleRows\` đã đầy đủ.
   - Dùng \`vn_norm_name()\` khi cần gom nhóm tên đơn vị/phòng ban viết khác hoa-thường hoặc gõ thừa dấu cách.
2. **Xử lý bảng ngang 31 ngày (Wide Matrix → Long Table):**
   - Nếu biểu mẫu có 28–31 cột ngày nằm ngang (\`N1..N31\` hoặc \`01/12..31/12\`) hoặc nhiều tầng header phức tạp ngoài SQL chuẩn, chuyển ngay sang **1 lần** \`compute.run_python\` để \`melt()\` / \`UNPIVOT\` về dạng chuẩn \`(id, name, department, work_date, hours/value)\`.
   - Kiểm tra giờ công/OT không được âm hoặc thiếu mã nhân viên/đối tượng; đẩy toàn bộ dòng lỗi ra \`error_rows.csv\` kèm \`source_file\`.
3. **Tổng hợp & Bảo toàn mẫu báo cáo:**
   - Khi nối dữ liệu tổng hợp vào Google Sheets đã có sẵn dòng cũ và dòng \`TỔNG CỘNG\` cuối bảng, gọi \`get_sheet_structure\` để lấy \`firstEmptyRowIndex\` + \`writableColumns\` + \`totalFooterRowIndex\`, tránh ghi đè cột công thức (\`H:J\`).`,
  },
];

module.exports = { DOMAIN_ETL_SKILLS };
