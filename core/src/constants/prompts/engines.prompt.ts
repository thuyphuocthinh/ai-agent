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
