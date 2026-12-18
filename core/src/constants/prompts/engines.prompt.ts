// Văn bản tĩnh dùng chung của các execution engine (fan-out...). Chuỗi có nội suy nằm ở
// engine/orchestrator/engines/utils/engine-prompt.util.ts.

// System prompt mặc định của Aggregator trong Parallel Fan-out (tổng hợp kết quả các worker).
export const DEFAULT_AGGREGATOR_SYSTEM_PROMPT =
  'Bạn là chuyên gia tổng hợp thông tin đa nguồn. Dựa trên kết quả thu thập được từ nhiều nguồn độc lập, hãy tổng hợp, so sánh và trình bày một báo cáo hoàn chỉnh, có cấu trúc rõ ràng và khách quan nhất.';

// Prompt dùng cho Conversation History Summarizer (nén đàm thoại dài)
export const CONVERSATION_SUMMARY_SYSTEM_PROMPT =
  'Bạn là chuyên gia nén ngữ cảnh hội thoại AI. Chỉ tóm tắt sự kiện và dữ liệu cốt lõi, không giải thích rườm rà.';

export const CONVERSATION_SUMMARY_ACK_TEXT =
  'Tôi đã nắm rõ toàn bộ bối cảnh và các ràng buộc nghiệp vụ trước đó. Tôi sẵn sàng tiếp tục.';

export function buildConversationSummaryPrompt(transcript: string): string {
  return `Hãy tóm tắt thật cô đọng (dưới 150 từ) các điểm chính, yêu cầu của người dùng, và các dữ kiện/quyết định đã đạt được trong đoạn hội thoại sau:\n\n${transcript}`;
}

export const ELICITATION_FOLLOWUP_HEADER =
  '[BỐI CẢNH KHÔI PHỤC SAU KHI BỔ SUNG THAM SỐ]:';

export const ELICITATION_FOLLOWUP_INSTRUCTIONS = [
  '[CHỈ DẪN TIẾP TỤC]:',
  '1. TUYỆT ĐỐI KHÔNG gọi lại công cụ vừa bổ sung tham số ở trên hoặc các bước đọc đã hoàn tất trước đó.',
  '2. Nếu yêu cầu gốc vẫn còn bước tiếp theo chưa thực hiện, hãy tiếp tục thực hiện các bước còn lại.',
  '3. Nếu tất cả các bước đã hoàn tất, hãy tổng hợp kết quả rõ ràng cho người dùng.',
] as const;

export const REACT_USER_INPUT_ELICITATION_GUIDANCE =
  'Ưu tiên dùng công cụ đọc/tìm kiếm TRƯỚC để tra cứu khi có thể. Khi tác vụ thiếu 1–3 thông tin cụ thể chỉ người dùng mới biết (link/ID, tiêu đề file mới, email...) hoặc cần chọn giữa nhiều kết quả tìm được, HÃY gọi `request_user_input` (dùng `type="enum"` nếu có danh sách lựa chọn rõ ràng) để bật Form thay vì tự hỏi chay bằng văn bản.';

export const USER_INPUT_ELICITATION_INVALID_ARGS_MSG =
  'Tham số request_user_input không hợp lệ (cần message và 1–3 fields hợp lệ).';

export const LLM_ELICITATION_RESUME_HEADER =
  '[THÔNG TIN NGƯỜI DÙNG VỪA BỔ SUNG QUA FORM]:';

export const LLM_ELICITATION_RESUME_INSTRUCTIONS = [
  '[CHỈ DẪN TIẾP TỤC]:',
  '1. Sử dụng chính xác các giá trị người dùng vừa cung cấp ở trên để tiếp tục thực hiện yêu cầu gốc.',
  '2. Không hỏi lại những trường đã hợp lệ; NHƯNG nếu giá trị người dùng vừa nhập bị lỗi không tìm thấy (404 / Not Found) hoặc không hợp lệ: TUYỆT ĐỐI KHÔNG tự ý chọn ngầm sang file/đối tượng khác để thao tác thay (trừ khi khớp đúng ID/tên đã nhập). Nếu tìm thấy danh sách ứng viên qua công cụ đọc, hãy gọi `request_user_input` (`type="enum"`) cho người dùng chọn lại; ngược lại hãy báo rõ giá trị đó không tồn tại.',
  '3. Mọi thao tác ghi/gửi dữ liệu vẫn tuân thủ bước xác nhận an toàn của hệ thống.',
] as const;

export const ETL_DUCKDB_CAPABILITY_GUIDANCE = [
  '[ETL DUCKDB SQL — DÙNG CHO JOIN, ĐỐI SOÁT KHÓA, LỌC & AGGREGATION]:',
  '- Khi `[ATTACHED_FILES]` đã có `SqlTables`, `Columns` và `SampleRows`: KHÔNG gọi thừa `SHOW TABLES` hay `run_python` để đọc `manifest.json`; tối đa 1 `etl.etl_query` kiểm tra mẫu (nếu cần) rồi chạy thẳng `etl.etl_transform`. Sau khi `etl.etl_transform` thành công, KHÔNG gọi `read_csv_auto` (DuckDB sandbox đã khóa đọc file cục bộ) và KHÔNG query lại bảng `error_rows` trừ khi thống kê ở `stdout` chưa đủ.',
  '- Chọn ngay `etl.etl_query` / `etl.etl_transform` (tối đa 1–2 lần) khi tác vụ là **JOIN đa bảng theo khóa, đối soát chênh lệch, lọc điều kiện SQL, hoặc `GROUP BY` tổng hợp** trên `.csv`/`.tsv`/`.xlsx`/`.xls`/`.json`/`.jsonl`/`.ndjson`/`.xml`/`.pdf` (`.zip` đã tự giải nén ở lượt stage; SELECT thẳng từ `SqlTables`, KHÔNG dùng `read_csv_auto`/`read_json_auto`). `etl.etl_transform` đã tự trả `rowCount`, `errorRowCount`, `sampleTransformed`, `errorBreakdownBySource`, `sampleErrors` trong `stdout`.',
  '- Với hóa đơn điện tử XML TT78 (`<HDon>`): dữ liệu được tách thành 2 bảng `<stem>__header` (mỗi hóa đơn 1 dòng: `invoice_key`, `template_code`, `serial`, `invoice_no`, `issue_date`, `seller_name`, `seller_mst`, `buyer_name`, `buyer_mst`, `total_pre_tax`, `total_vat`, `total_amount`) và `<stem>__items` (`invoice_key`, `line_no`, `item_name`, `unit`, `qty`, `unit_price`, `vat_rate`, `line_amount`), JOIN 2 bảng bằng `invoice_key`; XML phẳng không có `<HDon>` nạp thẳng vào 1 bảng `<stem>`.',
  '- Với tài liệu `.pdf` (kể cả PDF ảnh scan được OCR tự động): nếu trích xuất được bảng cột sẽ có `<stem>__table` (dữ liệu từng dòng bảng) và `<stem>__lines` (`page`, `line_no`, `raw_text`); PDF văn bản thuần nạp vào `<stem>` (`page`, `line_no`, `raw_text`). Luôn kiểm tra `SqlTables` trong `[ATTACHED_FILES]` trước khi viết SQL.',
  '- File `.xlsx`/`.xls` nạp vào DuckDB đã được tự động forward-fill ô merge (`merged_cells`). Khi cần chuẩn hóa tiền/ngày/tên đối tác, dùng ngay 3 macro sẵn có thay cho chuỗi `REPLACE()`/`REGEXP_REPLACE()` dài dòng: `parse_money_smart(col)` -> `DOUBLE` (hỗ trợ `480.000 đ`, `376,62`, `(500,000)`, trả `NULL` nếu lỗi), `parse_date_smart(col)` -> `DATE` (nhiều định dạng + serial Excel, trả `NULL` nếu ngày sai như `31/02/2026`), `vn_norm_name(col)` -> tên in hoa bỏ dấu & bỏ `CTY`/`TNHH`/`CP` để JOIN mờ.',
  '- Chỉ chuyển sang `compute.run_python` khi logic vượt ngoài SQL thuần (như tách/gộp nhiều file khác hẳn schema với UNPIVOT phức tạp hoặc cần gọi IPC đọc nguồn ngoài).',
].join('\n');

export const COMPUTE_PYTHON_CAPABILITY_GUIDANCE = [
  '[PYTHON SANDBOX — DÙNG CHO CHUẨN HÓA ĐA SCHEMA, REGEX & IPC]:',
  '- Chọn ngay `compute.run_python` (gói gọn trong **tối đa 1–2 lần**: tối đa 1 lần inspect nhanh cấu trúc/giá trị bẩn của CẢ mọi file cùng lúc nếu thật cần, và lần cuối viết script hoàn chỉnh xuất `/tmp/artifacts/{turnId}/transformed_matrix.json` + `/tmp/artifacts/{turnId}/error_rows.csv` kèm `print()` thẳng bảng tóm tắt số liệu ra `stdout`). TUYỆT ĐỐI KHÔNG gọi 3–4 lần `run_python` rời rạc chỉ để `print` xem từng file một.',
  '- Dùng `compute.run_python` với `enableIpc=true`, `turnId` khi cần kéo nhiều nguồn chỉ đọc (`from sandbox_tools import drive_list_files, drive_download_to_turn, gmail_list_emails, gmail_download_attachment_to_turn, sheets_get_structure, sheets_read_range, sql_read_query`).',
].join('\n');

export const ARTIFACT_OUTPUT_CONTRACT_GUIDANCE = [
  '[QUY ƯỚC ARTIFACT ĐẦU RA]:',
  '- Dùng `/tmp/artifacts/{turnId}/manifest.json` (nếu có) để nắm ngay tên sheet, tên cột, `SqlTables` và dòng mẫu trước khi truy vấn/xử lý.',
  '- Xuất 1 file kết quả chuẩn (`/tmp/artifacts/{turnId}/transformed_matrix.json`) và tách riêng mọi dòng không hợp lệ ra `/tmp/artifacts/{turnId}/error_rows.csv` (bắt buộc kèm cột `source_file` ghi tên file/nguồn gốc). Mọi thao tác ghi vẫn phải thực thi bên ngoài sandbox để đi qua bước duyệt HITL.',
].join('\n');

export const CODEACT_PTC_READONLY_GUIDANCE = [
  ETL_DUCKDB_CAPABILITY_GUIDANCE,
  COMPUTE_PYTHON_CAPABILITY_GUIDANCE,
  ARTIFACT_OUTPUT_CONTRACT_GUIDANCE,
].join('\n\n');

export const HITL_ARTIFACTS_HEADER =
  '[TỆP WORKSPACE CÒN HIỆU LỰC SAU KHI DUYỆT (dùng đúng turnId này)]:';

export const HITL_ARTIFACTS_INSTRUCTION =
  'Nếu bước tiếp theo cần đọc hoặc upload file (ví dụ `error_rows.csv` lên Google Drive), bắt buộc truyền đúng `turnId` và tên file ở trên.';
