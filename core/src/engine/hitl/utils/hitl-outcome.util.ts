import { EApprovalAction } from '@agent/core/constants';
import type {
  CheckpointResponseDto,
  ClaimCheckpointRequestDto,
} from '../../../contracts/dtos/checkpoint.dto';
import type { HitlOutcomeDto } from '../../../contracts/dtos/message-client.dto';
import type { ResolveApprovalRequestDto } from '../../../contracts/dtos/orchestration.dto';

function resolveClarifyCandidateLabel(
  checkpoint: CheckpointResponseDto,
  selectedId: string | undefined,
): string | undefined {
  if (!selectedId) return undefined;
  const matched = checkpoint.clarificationCandidates?.find(
    (c) => c.provider === selectedId,
  );
  if (matched?.label) return matched.label;
  return selectedId;
}

/**
 * Chuẩn hóa `HitlOutcomeDto` gắn vào `ConversationMessage.metadata` khi resolve/reject
 * checkpoint, giúp lịch sử F5 reload render lại card HITL ở trạng thái read-only.
 */
export function buildHitlOutcome(
  dto: ResolveApprovalRequestDto,
  checkpoint: CheckpointResponseDto,
  claimPayload: ClaimCheckpointRequestDto,
): HitlOutcomeDto {
  if (dto.action === EApprovalAction.REJECT) {
    return { status: 'rejected' };
  }

  if (dto.action === EApprovalAction.ELICIT) {
    const submittedValues =
      claimPayload.updatedElicitationSpec?.submittedValues ?? dto.editedArgs ?? {};
    return {
      status: 'submitted',
      submittedValues,
    };
  }

  if (dto.action === EApprovalAction.CLARIFY) {
    const selectedCandidate = resolveClarifyCandidateLabel(
      checkpoint,
      claimPayload.selectedProvider,
    );
    if (selectedCandidate) {
      return { status: 'approved', selectedCandidate };
    }
    return { status: 'approved' };
  }

  if (claimPayload.updatedPendingTool?.args) {
    return {
      status: 'approved',
      submittedValues: claimPayload.updatedPendingTool.args,
    };
  }

  return { status: 'approved' };
}
