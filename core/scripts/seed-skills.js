/**
 * Seed vài skill (playbook nghiệp vụ) mẫu vào bảng orchestration_skills, tenant `default`
 * (skill dùng chung cho mọi tenant). Idempotent: chạy lại sẽ cập nhật theo (tenantId, slug).
 *
 * Chạy: `pnpm --filter @agent/core seed:skills` (cần DATABASE_URL và đã áp migration).
 */
const { PrismaClient } = require('@prisma/client');
const { DOMAIN_ETL_SKILLS } = require('./domain-etl-skills.data');

const TENANT_ID = 'default';

const BASE_SKILLS = [
  {
    slug: 'order-status-report',
    name: 'Thống kê đơn hàng và doanh thu',
    description:
      'Thống kê số lượng đơn hàng và tổng doanh thu theo từng trạng thái thanh toán. Dùng khi người dùng cần xem số liệu thống kê đơn hàng hoặc doanh thu bán hàng.',
    tools: ['get_table_schema', 'execute_read_only_query', 'send_message'],
    tags: ['thống kê đơn', 'doanh thu', 'số lượng đơn', 'báo cáo đơn hàng'],
    metadata: {
      autoLoad: true,
      triggers: [
        'lập báo cáo tình trạng đơn hàng giúp tôi',
        'thống kê số đơn hàng theo từng trạng thái và tổng tiền',
        'cho tôi báo cáo doanh thu và các đơn chưa có thanh toán thành công',
        'thống kê doanh thu bán hàng theo trạng thái đơn',
        'xem số lượng đơn hàng và tiền thanh toán',
      ],
    },
    instructions: `# Báo cáo tình trạng đơn hàng

1. Gọi \`get_table_schema\` để xác nhận cột của bảng \`orders\` và \`payments\` (KHÔNG đoán tên cột).
2. Dùng \`execute_read_only_query\` đếm đơn và tổng tiền theo \`status\` (GROUP BY status). Chỉ dùng SELECT.
3. Đối chiếu \`payments\`: liệt kê đơn chưa có thanh toán thành công.
4. Soạn báo cáo ngắn gọn theo ĐÚNG khuôn dạng:
   - Dòng đầu tiên: "📊 BÁO CÁO ĐƠN HÀNG"
   - Mỗi trạng thái một dòng: "<trạng thái>: <số đơn> đơn — <tổng tiền> đ"
   - Dòng cuối cùng: "Hết báo cáo."
5. Chỉ đăng lên Slack (\`send_message\`, kênh #ops) khi người dùng yêu cầu rõ; nếu không thì trả báo cáo ngay trong câu trả lời.

Lưu ý: số liệu trong báo cáo PHẢI lấy từ kết quả truy vấn, không tự tính nhẩm.`,
  },
  {
    slug: 'sql-safe-write',
    name: 'Thay đổi, cập nhật hoặc xóa dữ liệu sản phẩm và đơn hàng',
    description:
      'Chỉnh sửa thông tin, đổi tên, cập nhật giá tiền sản phẩm hoặc xóa đơn hàng trong bảng dữ liệu. Dùng khi người dùng yêu cầu sửa giá, đổi tên, cập nhật giá hoặc xóa dữ liệu.',
    tools: ['table_schema', 'read_query', 'execute_write_query'],
    tags: ['cập nhật giá', 'đổi tên', 'xóa đơn hàng', 'sửa thông tin'],
    metadata: {
      autoLoad: true,
      triggers: [
        'đổi tên sản phẩm áo thun thành áo thun cotton',
        'cập nhật giá của giày thể thao lên 750000',
        'xóa các đơn hàng đã hủy khỏi bảng orders',
        'sửa thông tin và cập nhật giá bán mặt hàng',
        'chỉnh sửa dữ liệu bản ghi trong bảng',
      ],
    },
    instructions: `# Ghi dữ liệu SQL an toàn

Trước khi gọi \`execute_write_query\`:
1. Gọi \`table_schema\` để biết đúng tên bảng/cột và kiểu dữ liệu.
2. Với UPDATE/DELETE: BẮT BUỘC có mệnh đề WHERE cụ thể. Tuyệt đối không UPDATE/DELETE toàn bảng.
3. Chạy \`read_query\` với cùng điều kiện WHERE (SELECT COUNT(*)) để biết số bản ghi sẽ bị ảnh hưởng, nói rõ con số này với người dùng.
4. Nếu số bản ghi lớn hơn 10 hoặc khác với người dùng mong đợi → DỪNG và hỏi lại.

Sau khi ghi:
5. Chạy lại \`read_query\` để xác nhận kết quả đúng như ý định, báo cáo lại cho người dùng.`,
  },
  {
    slug: 'restock-planning',
    name: 'Kế hoạch nhập hàng tồn kho',
    description:
      'Kiểm tra mức tồn kho sản phẩm và đối chiếu bảng giá nhà cung cấp để lập kế hoạch đề xuất số lượng hàng cần nhập thêm vào kho.',
    tools: ['read_query', 'list_spreadsheets', 'read_range', 'append_rows'],
    tags: ['nhập kho', 'tồn kho', 'hàng tồn', 'kế hoạch nhập hàng'],
    metadata: {
      autoLoad: true,
      triggers: [
        'đề xuất giúp tôi kế hoạch nhập hàng',
        'sản phẩm nào sắp hết hàng cần nhập thêm?',
        'lập kế hoạch nhập hàng quý 4 dựa trên tồn kho và giá nhà cung cấp',
        'kiểm tra mặt hàng sắp hết để đặt thêm hàng',
        'tính số lượng sản phẩm cần nhập kho',
      ],
    },
    instructions: `# Lập kế hoạch nhập hàng

1. Lấy tồn kho: \`read_query\` bảng \`products\` (name, stock, price).
2. Gọi \`list_spreadsheets\` để lấy id của bảng tính "Bảng giá nhà cung cấp" (KHÔNG dùng tên làm id), rồi \`read_range\` tab "Giá" bằng id đó.
3. Một sản phẩm cần nhập khi tồn kho < 20. Số lượng đề xuất = 50 − tồn kho hiện tại.
4. Với mỗi sản phẩm cần nhập, nêu nhà cung cấp và giá nhập dự kiến (số lượng × giá nhập).
5. Chỉ ghi vào bảng tính "Kế hoạch nhập hàng Q4" (lấy id cũng từ \`list_spreadsheets\`) bằng \`append_rows\` (cột: Sản phẩm, Số lượng, Trạng thái = "Đề xuất") SAU KHI người dùng đồng ý với đề xuất.`,
  },
  {
    slug: 'incident-notify',
    name: 'Thông báo sự cố kỹ thuật nội bộ',
    description:
      'Soạn và gửi thông báo khẩn cấp khi hệ thống gặp lỗi kỹ thuật, dịch vụ gián đoạn hoặc trục trặc đường truyền cho quản lý và kênh ops.',
    tools: ['send_message', 'send_email'],
    tags: ['sự cố', 'thông báo', 'khẩn cấp', 'lỗi hệ thống', 'ops'],
    metadata: {
      autoLoad: true,
      triggers: [
        'thông báo sự cố: cổng thanh toán bị chậm, ảnh hưởng đơn hàng mới',
        'báo cho quản lý biết hệ thống đang gặp sự cố mức cao',
        'soạn thông báo sự cố nội bộ gửi kênh ops',
        'dịch vụ gặp sự cố kỹ thuật khẩn cấp',
        'báo cáo trục trặc hệ thống cho quản lý',
      ],
    },
    instructions: `# Thông báo sự cố nội bộ

Mẫu nội dung bắt buộc (mỗi mục một dòng):
- Mức độ: THẤP / TRUNG BÌNH / CAO
- Ảnh hưởng: ai/hệ thống nào bị ảnh hưởng
- Hiện trạng: đã xác nhận gì, chưa biết gì
- Hành động tiếp theo và người phụ trách

Các bước:
1. Xác nhận với người dùng mức độ và ảnh hưởng nếu chưa rõ — KHÔNG tự suy đoán nguyên nhân.
2. Đăng nội dung vào kênh #ops bằng \`send_message\` (cần người dùng duyệt HITL).
3. Chỉ gọi \`send_email\` cho quản lý khi người dùng yêu cầu rõ (vẫn dừng chờ duyệt HITL); nếu không chỉ trình bày bản nháp trong câu trả lời.`,
  },
  {
    slug: 'template-preserving-etl',
    name: 'ETL nạp dữ liệu lớn bảo toàn mẫu Google Sheet',
    description:
      'Quy trình trích xuất dữ liệu lớn từ SQL/CRM/File và nạp vào Google Sheet theo mẫu có sẵn mà không làm hỏng công thức hoặc gây lỗi Rate-Limit HTTP 429.',
    tools: [
      'read_query',
      'download_drive_file_to_artifacts',
      'get_sheet_structure',
      'run_python',
      'batch_update_values',
      'upload_artifact_file',
    ],
    tags: ['etl', 'google sheets', 'bảo toàn công thức', 'dữ liệu lớn', 'batch update', 'sql'],
    metadata: {
      autoLoad: true,
      triggers: [
        'đồng bộ dữ liệu đơn hàng vào Google Sheet theo mẫu',
        'nạp danh sách khách hàng vào bảng tính không ghi đè công thức',
        'chuyển dữ liệu lớn vào Sheet tự động',
        'ETL dữ liệu vào Google Sheet bảo toàn template',
        'đọc dữ liệu đơn hàng từ bảng orders_large',
        'đối soát hoặc làm sạch file CSV XLSX đưa lên Google Sheet',
      ],
    },
    instructions: `# Quy trình ETL nạp dữ liệu lớn vào Google Sheet (Bảo toàn template & công thức)

Khi xử lý tác vụ trích xuất dữ liệu lớn và nạp vào Google Sheet, BẮT BUỘC tuân thủ 5 bước nghiêm ngặt sau:

1. BƯỚC 1 - KIỂM TRA MẪU (Template Inspection):
   - Luôn gọi \`get_sheet_structure\` trước tiên để nắm tổng quan cấu trúc thật: \`sheetId\`, \`headerRowIndex\`, \`writableColumns\`, \`protectedFormulaColumns\`, \`firstEmptyRowIndex\`, \`totalFooterRowIndex\`, \`merges\` và \`dataValidation\`.
   - Ghi nhớ \`writableColumns\` vs \`protectedFormulaColumns\` để KHÔNG bao giờ ghi đè công thức, và lưu ý \`totalFooterRowIndex\` để không ghi đè dòng TỔNG CỘNG.

2. BƯỚC 2 - THU THẬP DỮ LIỆU NGUỒN (SQL / Batch File đính kèm / Google Drive / Gmail):
   - Nếu user đính kèm nhiều file (\`[ATTACHED_FILES]\`): lấy \`manifestPath\` (\`/tmp/artifacts/{turnId}/manifest.json\`) cùng schema cột/sheet tóm tắt để gộp toàn bộ 1–10 file trong 1 script duy nhất.
   - Nếu cần kéo/đối soát nhiều nguồn chỉ đọc (nhiều file trong thư mục Drive, file đính kèm Gmail, nhiều tab Google Sheets, SQL DB): ưu tiên dùng \`run_python\` với \`enableIpc=true\` + \`turnId\` và \`from sandbox_tools import drive_list_files, drive_download_to_turn, gmail_list_emails, gmail_download_attachment_to_turn, sheets_get_structure, sheets_read_range, sql_read_query\` để tự kéo toàn bộ nguồn ngay bên trong sandbox (0 vòng LLM trung gian).
   - Nếu chỉ tải 1 file đơn lẻ từ Drive hoặc Gmail trước khi phân tích: gọi \`download_drive_file_to_artifacts\` hoặc \`download_email_attachment_to_artifacts\` (kèm \`turnId\`).
   - Nếu nguồn là SQL database lớn: gọi \`read_query\`; nếu dữ liệu >50KB, hệ thống sẽ xuất envelope \`containerPath\` tại \`/tmp/artifacts/{turnId}/\`.

3. BƯỚC 3 - KHẢO SÁT & CHUYỂN ĐỔI BẰNG SANDBOX (Python Compute — 1 LẦN DUY NHẤT):
   - KHÔNG bao giờ tự render toàn bộ mảng dữ liệu khổng lồ vào ngữ cảnh hội thoại.
   - Dựa vào schema trong \`[ATTACHED_FILES]\` / \`manifest.json\` (hoặc cấu trúc cột từ \`get_sheet_structure\`), gộp đọc đa nguồn + chuẩn hóa ngày tháng/tiền tệ/SĐT/trùng lặp về 1 canonical schema + tách dòng lỗi ra \`/tmp/artifacts/{turnId}/error_rows.csv\` (**bắt buộc thêm cột \`source_file\` ghi rõ file/nguồn gốc của từng dòng lỗi**) + xuất ma trận 2D chỉ gồm các cột \`writableColumns\` ra \`/tmp/artifacts/{turnId}/transformed_matrix.json\` + \`print()\` tóm tắt (số dòng hợp lệ, danh sách lỗi theo \`source_file\`, \`head(3)\`) TRONG ĐÚNG **1 LẦN** gọi \`run_python\` duy nhất.
   - Khi \`run_python\` đã chạy thành công (\`exitCode: 0\`), chuyển ngay sang Bước 4 (\`batch_update_values\`); TUYỆT ĐỐI KHÔNG gọi lại \`run_python\` chỉ để đọc hay in lại \`error_rows.csv\` / \`transformed_matrix.json\`.

4. BƯỚC 4 - CẬP NHẬT NGUYÊN TỬ (Atomic Batch Update):
   - Gọi \`batch_update_values\` TRONG ĐÚNG 1 LẦN DUY NHẤT với \`spreadsheetId\`, \`sheetName\`, \`startRow: firstEmptyRowIndex\`, \`payloadFilePath: "transformed_matrix.json"\`, \`turnId\`, \`writableColumns\`, và truyền thêm \`insertBeforeRow: totalFooterRowIndex\` + \`sheetId\` nếu phía dưới có dòng TỔNG CỘNG.
   - Tuyệt đối KHÔNG gọi cập nhật từng dòng hoặc từng ô lẻ tẻ để tránh lỗi Rate-Limit HTTP 429 và quá tải API.

5. BƯỚC 5 - XUẤT FILE LỖI (NẾU CÓ) & TỔNG KẾT:
   - Nếu \`error_rows.csv\` được tạo ra ở Bước 3, gọi \`upload_artifact_file\` để đẩy lên Google Drive và gửi link \`webViewLink\` cho người dùng.
   - Sau khi hoàn thành cập nhật, hãy trả lời người dùng bằng câu trả lời tự nhiên, thân thiện bằng tiếng Việt, thông báo rõ số dòng/cột đã cập nhật và trạng thái hoàn thành.
   - Tuyệt đối KHÔNG trả về chuỗi JSON thô từ tool.`,
  },
  {
    slug: 'receipt-to-ledger',
    name: 'Hạch toán hóa đơn & chứng từ vào sổ Google Sheets',
    description:
      'Đọc 1 hoặc nhiều ảnh hóa đơn/biên lai thanh toán (OCR), kiểm chéo tổng tiền trước thuế + VAT bằng Python và nạp gọn vào sổ chi tiêu/doanh thu Google Sheets bảo toàn công thức.',
    tools: [
      'run_python',
      'get_sheet_structure',
      'read_sheet_values',
      'batch_update_values',
      'upload_artifact_file',
    ],
    tags: ['hóa đơn', 'biên lai', 'receipt', 'ocr', 'kế toán', 'google sheets', 'thu chi'],
    metadata: {
      autoLoad: true,
      triggers: [
        'đọc các ảnh hóa đơn này rồi kiểm chéo tiền và ghi vào sổ Google Sheet',
        'bóc tách hóa đơn VAT nhập vào bảng tính theo dõi chi phí',
        'tổng hợp bill thanh toán từ ảnh chụp vào sổ thu chi',
        'kiểm tra lệch tiền và thuế VAT trên hóa đơn rồi cập nhật sheet',
      ],
    },
    instructions: `# Quy trình Receipt-to-Ledger (Hóa đơn ảnh -> Kiểm chéo Python -> Sổ Google Sheets)

Khi người dùng gửi ảnh hóa đơn/biên lai và yêu cầu ghi sổ Google Sheets:

1. BƯỚC 1 - KIỂM TRA CẤU TRÚC SỔ ĐÍCH:
   - Gọi \\\`get_sheet_structure\\\` trên spreadsheet/tab đích để xác định chính xác \\\`headerRowIndex\\\`, \\\`writableColumns\\\`, \\\`protectedFormulaColumns\\\`, \\\`firstEmptyRowIndex\\\`, \\\`totalFooterRowIndex\\\` và thứ tự cột thật.
   - Nếu cần kiểm tra trùng chứng từ đã ghi trước đó, gọi \\\`read_sheet_values\\\` đúng 1 lần lấy vùng mã hóa đơn/ngày hiện có.

2. BƯỚC 2 - BÓC TÁCH OCR & KIỂM CHÉO BẰNG \\\`run_python\\\` (1 LẦN):
   - Từ kết quả Vision OCR các ảnh đính kèm, trích xuất có cấu trúc từng hóa đơn: \\\`receipt_no\\\`, \\\`order_date\\\` (\\\`YYYY-MM-DD\\\`), \\\`vendor\\\`, \\\`category\\\`, \\\`subtotal\\\`, \\\`vat_amount\\\`, \\\`total_amount\\\`, \\\`payment_method\\\`, \\\`note\\\`.
   - Gọi \\\`run_python\\\` đúng 1 lần để:
     a) Kiểm chéo \\\`abs((subtotal + vat_amount) - total_amount) <= 1\\\` (làm tròn 1đ), phát hiện số âm/thiếu ngày/thiếu tổng tiền hoặc trùng \\\`(receipt_no, vendor, total_amount)\\\` với sổ hiện có.
     b) Tách các hóa đơn đạt chuẩn vào \\\`/tmp/artifacts/{turnId}/transformed_matrix.json\\\` (chỉ gồm đúng các cột \\\`writableColumns\\\` theo thứ tự Sheet).
     c) Nếu có hóa đơn mờ/lệch công thức/trùng, ghi ra \\\`/tmp/artifacts/{turnId}/error_rows.csv\\\` kèm cột \\\`error_reason\\\`, và in tóm tắt bảng kiểm chéo ra stdout.

3. BƯỚC 3 - GHI SỔ ATOMIC (CHỜ HITL DUYỆT):
   - Nếu có dòng hợp lệ, gọi \\\`batch_update_values\\\` 1 lần với \\\`payloadFilePath: "transformed_matrix.json"\\\`, \\\`turnId\\\`, \\\`writableColumns\\\`, \\\`startRow: firstEmptyRowIndex\\\`, và \\\`insertBeforeRow: totalFooterRowIndex\\\` + \\\`sheetId\\\` nếu có dòng tổng cộng.
   - Hành động ghi sổ sẽ dừng chờ người dùng duyệt HITL — trình bày rõ tóm tắt từng hóa đơn và kết quả kiểm chéo tiền.

4. BƯỚC 4 - FILE LỖI & TỔNG KẾT:
   - Nếu có \\\`error_rows.csv\\\`, gọi \\\`upload_artifact_file\\\` lên Google Drive để lấy link cho người dùng kiểm tra lại.
   - Báo cáo rõ: số hóa đơn hợp lệ đã nạp, tổng tiền theo hóa đơn, danh sách hóa đơn lệch/trùng (nếu có) và link Sheet/Drive.`,
  },
  {
    slug: 'executive-assistant',
    name: 'Trợ lý điều hành cá nhân (Mail, Calendar, Notion, Slack)',
    description:
      'Tổng hợp email quan trọng, lịch họp sắp tới, công việc/deadline trên Notion và tin nhắn Slack; soạn phản hồi hoặc đặt lịch và bắt buộc xin duyệt trước khi gửi ra ngoài.',
    tools: [
      'list_emails',
      'read_email',
      'send_email',
      'list_calendar_events',
      'create_calendar_event',
      'search_notion',
      'get_page_content',
      'query_database',
      'list_channels',
      'search_messages',
      'read_channel_messages',
      'send_message',
    ],
    tags: ['trợ lý', 'gmail', 'calendar', 'notion', 'slack', 'tóm tắt ngày', 'deadline', 'lịch họp'],
    metadata: {
      autoLoad: true,
      triggers: [
        'tóm tắt công việc hôm nay từ email, lịch họp, notion và slack',
        'kiểm tra mail mới và lịch trống để hẹn họp với khách hàng',
        'xem deadline sắp tới trên notion rồi nhắn nhắc team trên slack',
        'soạn email phản hồi và tạo lịch họp trên calendar giúp tôi',
      ],
    },
    instructions: `# Playbook Trợ lý điều hành cá nhân (Executive Personal Assistant)

1. BƯỚC 1 - THU THẬP DỮ LIỆU ĐỌC-TRƯỚC (Read-Only Across Connected Sources):
   - Chỉ gọi tool của những provider đã kết nối trong danh sách khả dụng:
     - Gmail: \\\`list_emails\\\` (lọc query rõ ràng, tránh đọc tràn lan) → \\\`read_email\\\` cho các thư quan trọng.
     - Google Calendar: \\\`list_calendar_events\\\` trong đúng khung ngày/tuần người dùng hỏi để phát hiện trùng lịch hoặc slot trống.
     - Notion: \\\`search_notion\\\` / \\\`query_database\\\` / \\\`get_page_content\\\` để lấy task, ghi chú cuộc họp và deadline.
     - Slack: \\\`list_channels\\\` → \\\`read_channel_messages\\\` hoặc \\\`search_messages\\\` để nắm trao đổi mới.
   - Nếu có provider chưa kết nối nhưng cần thiết, nêu rõ phần dữ liệu nào chưa đọc được do chưa kết nối, không tự bịa nội dung.

2. BƯỚC 2 - ĐỐI CHIẾU & TỔNG HỢP:
   - Đối chiếu 3 trục: **(a) Việc khẩn/deadline hôm nay**, **(b) Lịch họp & xung đột giờ**, **(c) Email/Slack cần phản hồi**.
   - Nếu cần tính toán/thống kê phức tạp nhiều mốc thời gian, không tự nhẩm sai giờ/múi giờ (mặc định \\\`Asia/Ho_Chi_Minh\\\`).

3. BƯỚC 3 - BẮT BUỘC HITL TRƯỚC MỌI TÁC ĐỘNG BÊN NGOÀI:
   - Khi người dùng yêu cầu trả lời mail (\\\`send_email\\\`), đặt lịch (\\\`create_calendar_event\\\`), nhắn Slack (\\\`send_message\\\`) hoặc ghi Notion (\\\`create_page\\\` / \\\`append_page_content\\\`):
     - Trình bày ngắn gọn bản nháp người nhận, tiêu đề/kênh, thời gian và nội dung trước khi gọi tool ghi (tool có \\\`destructiveHint: true\\\` sẽ tự tạm dừng chờ người dùng duyệt HITL).
     - Nếu thiếu người nhận, kênh đích hoặc khung giờ họp cụ thể → hỏi rõ người dùng trước khi gọi tool ghi.`,
  },
  {
    slug: 'partner-etl-preset-sample',
    name: 'Preset ETL mẫu cho file đối tác (ERP dấu ; / Logistics TSV)',
    description:
      'Quy tắc chuẩn hóa mặc định cho các file ERP xuất dấu chấm phẩy có BOM và file vận đơn TSV giữ nguyên mã dài >= 15 chữ số.',
    tools: [
      'get_sheet_structure',
      'run_python',
      'batch_update_values',
      'upload_artifact_file',
    ],
    tags: ['preset', 'erp', 'logistics', 'tsv', 'semicolon', 'mã vận đơn', 'số tài khoản'],
    metadata: {
      autoLoad: true,
      triggers: [
        'chuẩn hóa file đối tác erp dấu chấm phẩy có số tài khoản dài',
        'xử lý file tsv vận đơn logistics 18 số đưa lên google sheet',
      ],
    },
    instructions: `# Preset ETL theo mẫu đối tác (ERP / Logistics)

Áp dụng cùng quy trình chuẩn \\\`template-preserving-etl\\\`, cộng thêm quy tắc riêng:
1. Đọc CSV/TSV luôn dùng \\\`dtype=str, keep_default_na=False\\\` và \\\`encoding='utf-8-sig'\\\`; tự nhận diện \\\`sep=';'\\\` hoặc \\\`sep='\\\\t'\\\` (hoặc \\\`csv.Sniffer\\\`), bỏ qua các dòng banner đầu file và các dòng \\\`Subtotal\\\` / \\\`TỔNG CỘNG\\\`.
2. Giữ nguyên dạng chuỗi (không ép \\\`int\\\`/\\\`float\\\`) cho các cột ID dài >= 15 chữ số hoặc có số \\\`0\\\` ở đầu (\\\`bank_account\\\`, \\\`tracking_number\\\`, \\\`citizen_id\\\`, \\\`phone\\\`) để không bị biến thành ký hiệu khoa học \\\`E+\\\`.
3. Số tiền/phí có dấu phẩy thập phân kiểu châu Âu (\\\`125,50\\\` hoặc \\\`1.250.000,00\\\`) cần chuẩn hóa về số thực/số nguyên chuẩn trước khi ghi vào cột số của Google Sheets.`,
  },
  {
    slug: 'web-portal-data-extraction',
    name: 'Thu thập bảng & file từ cổng web không có API (Playwright)',
    description:
      'Mở cổng web đối tác/thống kê bằng browser tool, xuất bảng DOM hoặc file tải về sang /tmp/artifacts/{turnId}/ và chuẩn hóa bằng Python thay vì đọc HTML thô.',
    tools: [
      'browser_open',
      'browser_snapshot',
      'browser_extract_table_to_artifact',
      'browser_download_to_artifact',
      'run_python',
    ],
    tags: ['web', 'portal', 'browser', 'playwright', 'scrape', 'crawl', 'cổng web'],
    metadata: {
      autoLoad: true,
      triggers: [
        'lấy bảng dữ liệu từ trang web đưa vào google sheet',
        'mở cổng đối tác bằng trình duyệt để tải file báo cáo csv',
        'thu thập số liệu từ portal không có api',
      ],
    },
    instructions: `# Thu thập dữ liệu cổng web không có API (Tiết kiệm token)

1. Gọi \\\`browser_open\\\` tới URL đích (không bao giờ truy cập IP nội bộ/localhost).
2. Quan sát cấu trúc qua \\\`browser_snapshot\\\` (chỉ đọc interactive refs \\\`[e1]\\\`, \\\`[e2]\\\` và tóm tắt ngắn).
3. Gặp màn hình đăng nhập mật khẩu/OTP hoặc CAPTCHA → DỪNG NGAY và yêu cầu người dùng tự đăng nhập/xử lý thủ công.
4. Nếu trang có bảng số liệu hoặc nút tải CSV/XLSX: ưu tiên gọi \\\`browser_extract_table_to_artifact\\\` hoặc \\\`browser_download_to_artifact\\\` (kèm \\\`turnId\\\`) để ghi thẳng vào \\\`/tmp/artifacts/{turnId}/\\\`, rồi gọi \\\`compute.run_python\\\` chuẩn hóa dữ liệu.`,
  },
];

const SKILLS = BASE_SKILLS.concat(DOMAIN_ETL_SKILLS);

async function main() {
  const prisma = new PrismaClient();
  try {
    for (const skill of SKILLS) {
      const saved = await prisma.skill.upsert({
        where: { tenantId_slug: { tenantId: TENANT_ID, slug: skill.slug } },
        create: { tenantId: TENANT_ID, ...skill },
        update: { ...skill, isActive: true },
      });
      console.log(`✔ ${saved.tenantId}/${saved.slug}`);
    }
    console.log(`Tổng cộng ${SKILLS.length} skill đã được đồng bộ.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error('seed:skills thất bại:', error.message);
  process.exit(1);
});
