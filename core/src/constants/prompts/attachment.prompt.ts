export const TURN_ATTACHMENT_PROMPT_INTRO =
  'Người dùng có đính kèm file đã lưu sẵn trong thư mục của turn hiện tại (`containerPath`), kèm sẵn `SqlTables`, `Columns` và `SampleRows` bên dưới. KHÔNG gọi công cụ chỉ để đọc lại `manifest.json` hoặc `SHOW TABLES` nếu thông tin bên dưới đã đủ; hãy chọn luôn công cụ xử lý phù hợp (`etl.etl_query`/`etl.etl_transform` truy vấn thẳng `SqlTables` không dùng `read_csv_auto` cho JOIN/đối soát/lọc SQL; hoặc `compute.run_python` cho chuẩn hóa đa schema/regex/ngày-tiền lộn xộn).';

export const ARTIFACT_CONTAINER_PATH_FORMAT_HINT =
  'phải có dạng /tmp/artifacts/{turnId}/{filename}.';

export const ARTIFACT_MISSING_INPUT_PREFIX = '[THIẾU ARTIFACT ĐẦU VÀO]:';

export const ARTIFACT_MISSING_INPUT_GUIDANCE =
  'KHÔNG gọi công cụ khi tệp chưa được tạo — hãy chạy etl.etl_transform hoặc compute.run_python để tạo tệp này trước rồi mới gọi lại.';
