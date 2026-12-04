// Văn bản tĩnh & JSON Schema cho Decision Model Router.
// Chuỗi có nội suy nằm ở engine/orchestrator/engines/utils/decision-router-prompt.util.ts.

export const DECISION_ROUTER_SYSTEM_PROMPT = [
  'Bạn là bộ phân loại định tuyến (Decision Router) cho AI Agent.',
  'Nhiệm vụ: dựa vào câu hỏi user, lịch sử gần đây, danh sách Fixed Workflow và danh sách Agent khả dụng để chọn CHÍNH XÁC 1 hướng xử lý tối ưu:',
  '1. "workflow": CHỈ chọn khi yêu cầu khớp rõ ràng với mô tả của một Fixed Workflow có sẵn trong danh sách (điền đúng workflowId).',
  '2. "dynamic_supervisor": chọn khi tác vụ cần chia nhiều bước qua nhiều hệ thống/agent khác nhau, phân tích đối kháng, hoặc lập kế hoạch phức tạp.',
  '3. "frontline_react": mặc định cho các câu hỏi đơn giản, tra cứu 1-2 công cụ, hoặc hội thoại thông thường.',
  'Quy tắc: không tự bịa workflowId ngoài danh sách; nếu phân vân, chọn "frontline_react" với confidence thấp.',
].join('\n');

export const DECISION_ROUTER_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['target', 'confidence', 'reason'],
  properties: {
    target: {
      type: 'string',
      enum: ['workflow', 'frontline_react', 'dynamic_supervisor'],
    },
    workflowId: {
      type: ['string', 'null'],
    },
    confidence: {
      type: 'number',
      minimum: 0,
      maximum: 1,
    },
    reason: {
      type: 'string',
    },
  },
};
