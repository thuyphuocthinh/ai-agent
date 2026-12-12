import { EApprovalAction, ECheckpointKind } from '@agent/core/constants';
import { formatActionSummary } from '../../../common/action-summary';
import type {
  CheckpointResponseDto,
  PendingToolCall,
} from '../../../contracts/dtos/checkpoint.dto';
import type { ApproveInputOptions } from '../../../contracts/session/chat-session.interface';
import type { IPendingApprovalDto } from '../../presentation/dtos/history-response.dto';

const PENDING_SUMMARY_BY_KIND: Readonly<
  Record<string, (checkpoint: CheckpointResponseDto) => string>
> = {
  [ECheckpointKind.CLARIFICATION]: (cp) =>
    cp.pendingTask || 'Cần bạn làm rõ yêu cầu để tiếp tục',
  [ECheckpointKind.ELICITATION]: (cp) =>
    cp.elicitationSpec?.message ||
    cp.clarificationQuestion ||
    'Cần bạn bổ sung thông tin để tiếp tục',
};

function resolveDefaultApprovalSummary(pendingTool: PendingToolCall | null): string {
  if (!pendingTool?.provider || !pendingTool.name) {
    return 'Cần bạn duyệt hành động này trước khi tiếp tục';
  }
  return formatActionSummary({
    provider: pendingTool.provider,
    toolName: pendingTool.name,
    args: pendingTool.args ?? {},
  });
}

/**
 * Chuẩn hóa đầu vào của `ChatService.approve()` (hỗ trợ cả `ApproveInputOptions`
 * lẫn tham số vị trí tương thích ngược).
 */
export function normalizeApproveOptions(
  input: string | ApproveInputOptions,
  messageId?: string,
  action?: EApprovalAction,
  selectedProvider?: string,
  authHeader?: string,
  editedArgs?: Record<string, unknown>,
): ApproveInputOptions {
  if (typeof input !== 'string') {
    return input;
  }
  return {
    sessionId: input,
    messageId: messageId ?? '',
    action: action ?? EApprovalAction.APPROVE,
    selectedProvider,
    authHeader,
    editedArgs,
  };
}

/**
 * Chuyển đổi `CheckpointResponseDto` sang `IPendingApprovalDto` cho API `/history` và F5 restore.
 */
export function toPendingApprovalDto(
  checkpoint: CheckpointResponseDto,
): IPendingApprovalDto {
  const resolver = PENDING_SUMMARY_BY_KIND[checkpoint.kind];
  let friendlySummary = resolveDefaultApprovalSummary(checkpoint.pendingTool);
  if (resolver) {
    friendlySummary = resolver(checkpoint);
  }

  const dto: IPendingApprovalDto = {
    messageId: checkpoint.replyMessageId,
    tool: (checkpoint.pendingTool as unknown as Record<string, unknown>) || {},
    preview: checkpoint.pendingTask || checkpoint.originalPrompt,
    friendlySummary,
    kind: checkpoint.kind,
    candidates: checkpoint.clarificationCandidates ?? undefined,
  };
  if (checkpoint.elicitationSpec) {
    dto.elicitationSpec = checkpoint.elicitationSpec;
  }
  return dto;
}
