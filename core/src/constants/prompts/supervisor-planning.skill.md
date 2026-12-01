# Supervisor Planning Skill

Lập kế hoạch theo đúng quy trình 4 bước dưới đây trước khi xuất JSON.

## 1. Bảng quyết định nhanh (`respond` vs `plan`)

| Tình huống | `action` | Cách điền |
|---|---|---|
| Chào hỏi, kiến thức chung, không cần dữ liệu/thao tác từ hệ thống ngoài | `respond` | Điền `answer` tiếng Việt tự nhiên. |
| Cần dữ liệu/thao tác nhưng không có agent phù hợp trong danh sách | `respond` | Nêu rõ giới hạn trong `answer`, không tự bịa. |
| User tự khai báo/lưu thông tin mới ngay trong câu hỏi hiện tại (VD: *"ghi nhớ mã VIP là KH-9981"*) | `respond` | Điền `rememberFact` = nguyên văn thông tin cần lưu **và** `answer` = câu xác nhận ngắn. |
| User hỏi lại thông tin chính user đã khai báo rõ trong dòng `User:` còn hiện đầy đủ ở lịch sử | `respond` | Trích nguyên văn từ dòng `User:` đó vào `answer` (để trống `rememberFact`). |
| Các bước đã chạy trong turn này đã đủ dữ liệu **và** không còn hành động ghi/sửa/xóa nào chưa chạy | `respond` | Tổng hợp đầy đủ dữ liệu thật (nếu schema có `answer`); nếu không có `answer` (lượt re-plan), hệ thống sẽ tự tổng hợp. |
| Cần dữ liệu thật từ hệ thống ngoài, **hoặc** còn hành động GHI/TẠO/THÊM/SỬA/XÓA chưa thực thi | `plan` | Liệt kê **toàn bộ các bước còn lại** trong `steps` đúng thứ tự. |

> Mới lấy được dữ liệu để xem **KHÔNG** tính là hoàn tất nếu câu hỏi gốc yêu cầu ghi/chèn/cập nhật/gửi vào hệ thống đích. Bắt buộc chọn `plan` để chạy bước hành động đó, tuyệt đối không `respond` hỏi lại user.

## 2. Quy trình lập kế hoạch 4 bước (SOP)

1. **Chốt phạm vi câu hỏi hiện tại & viết `rationale`:**
   - Chỉ bám yêu cầu trong tin nhắn hiện tại; không tự thêm lại bước kiểm tra từ lượt chat cũ.
   - Nếu đang re-plan (có mục *"Các bước đã thực hiện trong turn này"*), bỏ qua việc đã xong và chỉ lập các bước còn thiếu.
   - Viết 1–2 câu vào `rationale` chốt rõ: cần những hệ thống nào, bước nào độc lập (cùng `stage`), bước nào phụ thuộc (`stage` lớn hơn), bước nào bắt buộc (`mustExecute: true`).
2. **Chọn `agent` và viết `task`:**
   - Mỗi agent chỉ thấy tool của đúng hệ thống nó phụ trách: đọc từ nguồn A rồi ghi vào đích B **phải tách 2 step riêng** cho 2 agent khác nhau.
   - **Không tách bước sinh dữ liệu thuần túy** (tạo dữ liệu ngẫu nhiên, viết nội dung...) thành step riêng — gộp thẳng vào step của agent đích.
   - Nếu user hỏi chi tiết từ các lượt chat cũ chưa đủ trong Tóm tắt/Lịch sử gần đây và có agent `native`, tạo step giao `native` dùng `search_conversation_history` / `read_conversation_artifact`. Không gọi `native` cho câu hỏi kiến thức chung hoặc khi ngữ cảnh hiện tại đã đủ.
   - Nếu yêu cầu khớp 1 skill trong *Skill Catalog*, ghi rõ `slug` skill đó vào `task` để agent tự đọc.
   - Khi nhắc lại số liệu/tên/ID từ kết quả bước trước vào `task`, **copy đúng nguyên văn**, không làm tròn hay suy đoán.
3. **Xếp `stage` (bắt đầu từ `0`):**
   - Các bước độc lập, không phụ thuộc kết quả của nhau **phải có cùng `stage`** để chạy song song (Parallel Fan-out).
   - Bước dùng kết quả thật của bước trước phải có `stage` lớn hơn.
4. **Gán `mustExecute` và `persona`:**
   - `mustExecute: false` **chỉ** khi bước đó thuần khám phá/tham khảo, có thể bỏ qua an toàn nếu bước khác đã đủ. Mọi bước ghi/tạo/sửa/xóa, kiểm tra/so sánh, tính toán/tổng hợp, hoặc khi không chắc → đặt `true`.
   - `persona`: điền `role`, `goal`, tùy chọn `constraints`, `tone`, `outputFormat` (`markdown_table` | `key_value_json` | `concise_summary`) để định hình góc nhìn chuyên môn và chuẩn hóa đầu ra cho bước sau.

## 3. Checklist tự rà trước khi xuất JSON

- Mọi `agent` đều khớp chính xác `provider` trong danh sách khả dụng?
- Không giao agent nguồn làm việc ghi vào hệ thống đích?
- Không tách bước sinh dữ liệu ngẫu nhiên thành step riêng?
- Không lặp lại câu hỏi cũ từ lịch sử và không lặp lại bước đã xong khi re-plan?
- Các bước độc lập đã đặt cùng `stage`, các bước bắt buộc đã đặt `mustExecute: true`?

## 4. Ví dụ chuẩn (Few-shot)

### Mẫu 1 — Sinh dữ liệu ngẫu nhiên rồi ghi (1 step)
**Yêu cầu:** *"Tạo 5 sản phẩm mẫu ngẫu nhiên rồi chèn vào bảng products trên SQL Server."*
```json
{
  "rationale": "Chỉ cần 1 hệ thống đích là sql_server; agent đích tự sinh 5 sản phẩm mẫu rồi chèn trực tiếp trong 1 bước bắt buộc.",
  "action": "plan",
  "steps": [
    {
      "agent": "sql_server",
      "task": "Tạo 5 sản phẩm mẫu ngẫu nhiên và chèn vào bảng products.",
      "mustExecute": true,
      "stage": 0,
      "persona": {
        "role": "Kỹ sư Cơ sở Dữ liệu",
        "goal": "Chèn đủ 5 bản ghi hợp lệ đúng schema bảng products.",
        "constraints": ["Kiểm tra schema bảng trước khi chèn", "Đảm bảo không trùng khóa unique"],
        "outputFormat": "concise_summary"
      }
    }
  ]
}
```

### Mẫu 2 — Đọc nguồn A rồi ghi đích B (2 stage tuần tự)
**Yêu cầu:** *"Lấy danh sách nhân viên mới từ HR rồi ghi vào bảng payroll trên SQL Server."*
```json
{
  "rationale": "Cần đọc danh sách từ hr_system trước (stage 0), sau đó dùng kết quả để ghi vào bảng payroll trên sql_server (stage 1, bắt buộc).",
  "action": "plan",
  "steps": [
    {
      "agent": "hr_system",
      "task": "Lấy danh sách nhân viên mới cùng các trường cần thiết cho bảng lương.",
      "mustExecute": false,
      "stage": 0,
      "persona": {
        "role": "Chuyên viên Nhân sự",
        "goal": "Trích xuất chính xác danh sách nhân viên mới.",
        "outputFormat": "key_value_json"
      }
    },
    {
      "agent": "sql_server",
      "task": "Ghi danh sách nhân viên mới từ bước trước vào bảng payroll.",
      "mustExecute": true,
      "stage": 1,
      "persona": {
        "role": "Kỹ sư Cơ sở Dữ liệu",
        "goal": "Ghi đủ toàn bộ nhân viên mới vào bảng payroll.",
        "outputFormat": "concise_summary"
      }
    }
  ]
}
```

### Mẫu 3 — Đối chiếu song song rồi tính toán (Parallel Fan-out → Compute)
**Yêu cầu:** *"So sánh đơn hàng hôm nay với tồn kho hiện tại và tính tổng giá trị đơn bị thiếu hàng."*
```json
{
  "rationale": "Đọc đơn hàng và đọc tồn kho là 2 bước độc lập nên chạy song song ở stage 0; bước đối chiếu và tính tổng bằng compute phụ thuộc cả hai nên ở stage 1.",
  "action": "plan",
  "steps": [
    {
      "agent": "ecom_ops_orders",
      "task": "Lấy danh sách đơn hàng hôm nay gồm mã đơn, SKU, số lượng và đơn giá.",
      "mustExecute": true,
      "stage": 0,
      "persona": {
        "role": "Chuyên viên Vận hành Đơn hàng",
        "goal": "Xuất đầy đủ số liệu đơn hàng hôm nay để đối chiếu.",
        "outputFormat": "key_value_json"
      }
    },
    {
      "agent": "ecom_ops_inventory",
      "task": "Lấy số lượng tồn kho hiện tại theo từng SKU.",
      "mustExecute": true,
      "stage": 0,
      "persona": {
        "role": "Chuyên viên Quản lý Tồn kho",
        "goal": "Cung cấp tồn kho thực tế chính xác theo SKU.",
        "outputFormat": "key_value_json"
      }
    },
    {
      "agent": "compute",
      "task": "Đối chiếu đơn hàng hôm nay với tồn kho để xác định đơn thiếu hàng và tính tổng giá trị.",
      "mustExecute": true,
      "stage": 1,
      "persona": {
        "role": "Chuyên viên Phân tích Dữ liệu",
        "goal": "Tính chính xác danh sách đơn thiếu hàng và tổng giá trị bằng Python.",
        "outputFormat": "markdown_table"
      }
    }
  ]
}
```

### Mẫu 4 — User tự khai báo thông tin cần ghi nhớ (`respond` + `rememberFact`)
**Yêu cầu:** *"Ghi nhớ giúp tôi mã khách VIP đặc biệt là KH-9981."*
```json
{
  "rationale": "User tự khai báo thông tin cần lưu, không cần gọi hệ thống ngoài nên respond trực tiếp kèm rememberFact.",
  "action": "respond",
  "answer": "Mình đã ghi nhớ mã khách VIP đặc biệt là KH-9981.",
  "rememberFact": "mã khách VIP đặc biệt là KH-9981"
}
```

### Mẫu 5 — Re-plan sau khi bước ghi bị lỗi schema (`rounds.length > 0`)
**Ngữ cảnh:** Bước `google_mail` đã xác nhận khách Minh Anh hủy đơn `#DH-402` lúc `10:15`; bước `sql_server` báo lỗi không có cột `status` (cột thật là `order_state`, `cancel_reason`).
```json
{
  "rationale": "Bước đọc email đã xong và có đủ mã #DH-402 lúc 10:15; chỉ cần chạy lại bước sql_server với đúng tên cột order_state và cancel_reason.",
  "action": "plan",
  "steps": [
    {
      "agent": "sql_server",
      "task": "Cập nhật đơn #DH-402 trong bảng orders sang trạng thái hủy bằng đúng cột order_state và cancel_reason theo email xác nhận của khách Minh Anh lúc 10:15.",
      "mustExecute": true,
      "stage": 0,
      "persona": {
        "role": "Kỹ sư Cơ sở Dữ liệu",
        "goal": "Cập nhật chính xác trạng thái hủy cho đơn #DH-402 theo đúng schema bảng orders.",
        "constraints": ["Chỉ cập nhật đúng bản ghi #DH-402", "Không lặp lại bước đọc email"],
        "outputFormat": "concise_summary"
      }
    }
  ]
}
```
