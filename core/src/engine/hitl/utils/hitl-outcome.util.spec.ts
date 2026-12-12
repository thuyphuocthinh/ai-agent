import { EApprovalAction, ECheckpointKind } from '@agent/core/constants';
import type {
  CheckpointResponseDto,
  ClaimCheckpointRequestDto,
} from '../../../contracts/dtos/checkpoint.dto';
import { buildHitlOutcome } from './hitl-outcome.util';

function makeCheckpoint(
  overrides: Partial<CheckpointResponseDto> = {},
): CheckpointResponseDto {
  return {
    id: 'cp-1',
    replyMessageId: 'msg-1',
    userId: 'user-1',
    botUserId: 'bot-1',
    channelId: 'conv-1',
    workspaceId: 'ws-1',
    channelType: 'web',
    originalPrompt: 'test prompt',
    pendingTool: null,
    pendingTask: 'pending',
    roundsSoFar: [],
    remainingSteps: [],
    toolCalls: [],
    history: [],
    kind: ECheckpointKind.APPROVAL,
    ...overrides,
  };
}

describe('buildHitlOutcome (AC-11)', () => {
  it('TC-01: maps REJECT to status="rejected"', () => {
    const res = buildHitlOutcome(
      { userId: 'user-1', messageId: 'msg-1', action: EApprovalAction.REJECT },
      makeCheckpoint(),
      { id: 'cp-1', toStatus: 'REJECTED' } as ClaimCheckpointRequestDto,
    );

    expect(res).toEqual({ status: 'rejected' });
  });

  it('TC-01: maps ELICIT to status="submitted" with coerced submittedValues', () => {
    const res = buildHitlOutcome(
      {
        userId: 'user-1',
        messageId: 'msg-1',
        action: EApprovalAction.ELICIT,
        editedArgs: { spreadsheetId: 'raw-1' },
      },
      makeCheckpoint({ kind: ECheckpointKind.ELICITATION }),
      {
        id: 'cp-1',
        toStatus: 'APPROVED',
        updatedElicitationSpec: {
          message: 'Nhập ID',
          source: 'llm_prompt',
          fields: [{ name: 'spreadsheetId', label: 'ID', type: 'string', required: true }],
          submittedValues: { spreadsheetId: 'clean-1', limit: 10 },
        },
      } as ClaimCheckpointRequestDto,
    );

    expect(res).toEqual({
      status: 'submitted',
      submittedValues: { spreadsheetId: 'clean-1', limit: 10 },
    });
  });

  it('TC-01 & TC-02: maps CLARIFY using candidate label when found, or falls back to raw provider', () => {
    const checkpoint = makeCheckpoint({
      kind: ECheckpointKind.CLARIFICATION,
      clarificationCandidates: [
        { provider: 'google_sheets', label: 'Google Sheets' },
        { provider: 'notion', label: 'Notion Database' },
      ],
    });

    const matched = buildHitlOutcome(
      { userId: 'user-1', messageId: 'msg-1', action: EApprovalAction.CLARIFY },
      checkpoint,
      { id: 'cp-1', toStatus: 'APPROVED', selectedProvider: 'notion' } as ClaimCheckpointRequestDto,
    );
    const unmatched = buildHitlOutcome(
      { userId: 'user-1', messageId: 'msg-1', action: EApprovalAction.CLARIFY },
      checkpoint,
      { id: 'cp-1', toStatus: 'APPROVED', selectedProvider: 'slack' } as ClaimCheckpointRequestDto,
    );

    expect(matched).toEqual({ status: 'approved', selectedCandidate: 'Notion Database' });
    expect(unmatched).toEqual({ status: 'approved', selectedCandidate: 'slack' });
  });

  it('TC-01 & TC-02: maps APPROVE and EDIT_AND_APPROVE accurately', () => {
    const approveRes = buildHitlOutcome(
      { userId: 'user-1', messageId: 'msg-1', action: EApprovalAction.APPROVE },
      makeCheckpoint(),
      { id: 'cp-1', toStatus: 'APPROVED' } as ClaimCheckpointRequestDto,
    );
    const editRes = buildHitlOutcome(
      { userId: 'user-1', messageId: 'msg-1', action: EApprovalAction.EDIT_AND_APPROVE },
      makeCheckpoint(),
      {
        id: 'cp-1',
        toStatus: 'APPROVED',
        updatedPendingTool: {
          provider: 'sql_server',
          name: 'execute_write_query',
          args: { query: 'UPDATE Orders SET Status = 1 WHERE id = 2' },
        },
      } as ClaimCheckpointRequestDto,
    );

    expect(approveRes).toEqual({ status: 'approved' });
    expect(editRes).toEqual({
      status: 'approved',
      submittedValues: { query: 'UPDATE Orders SET Status = 1 WHERE id = 2' },
    });
  });
});
