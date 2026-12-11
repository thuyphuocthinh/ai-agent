import type { PendingAuthRequest } from '../../../contracts';
import type { ToolCallTraceDto } from '../../../contracts/dtos/react-loop.dto';

/**
 * Tín hiệu tạm dừng vòng lặp ReAct khi gặp tool OAuth chưa kết nối hoặc hết hạn (401/403).
 * Cho phép CheckpointPauseService đóng băng trạng thái kèm OAuth URL để resume.
 */
export class AuthRequiredError extends Error {
  constructor(
    public readonly authRequest: PendingAuthRequest,
    public readonly toolCalls: ToolCallTraceDto[] = [],
    message?: string,
  ) {
    super(
      message ??
        `Cần kết nối hoặc cấp lại quyền cho "${authRequest.provider}" trước khi chạy "${authRequest.toolName}".`,
    );
    this.name = 'AuthRequiredError';
  }
}
