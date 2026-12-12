import type { ToolCallTraceDto } from '../dtos/react-loop.dto';
import type { PendingElicitationRequest } from './elicitation.types';

/**
 * Tín hiệu tạm dừng vòng lặp khi thiếu tham số đầu vào từ người dùng hoặc MCP server
 * gửi yêu cầu `elicitation/create` / mã lỗi `-32042`. Đặt tại `contracts/` để cả
 * `infrastructure/` và `engine/` cùng dùng mà không vi phạm thứ tự lớp.
 */
export class ElicitationRequiredError extends Error {
  constructor(
    public readonly elicitationRequest: PendingElicitationRequest,
    public readonly toolCalls: ToolCallTraceDto[] = [],
    message?: string,
  ) {
    super(
      message ??
        (elicitationRequest.spec.message ||
          `Cần bổ sung thông tin cho "${elicitationRequest.provider}.${elicitationRequest.toolName}".`),
    );
    this.name = 'ElicitationRequiredError';
  }
}
