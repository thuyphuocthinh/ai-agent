import type { UIMessageChunk } from 'ai';
import {
  ECheckpointKind,
  EMessageContentType,
  EMessageEventType,
  EVercelStreamChunkType,
} from '@agent/core/constants';
import { MessageEvent } from './message-sink.interface';
import type {
  AgentStreamContext,
  AgentStreamStep,
  PubSubStreamEnvelope,
} from './stream-sink.interface';

type MessageCreatedChunkMapper = (
  eventId: string,
  content: Record<string, unknown>,
) => UIMessageChunk;

const CREATED_MESSAGE_MAPPERS: Readonly<Record<string, MessageCreatedChunkMapper>> = {
  [EMessageContentType.APPROVAL_REQUEST]: (eventId, content) => ({
    type: EVercelStreamChunkType.DATA_APPROVAL,
    data: {
      messageId: eventId,
      tool: content.tool,
      preview: content.preview,
      friendlySummary: content.friendlySummary,
    },
  }),
  [EMessageContentType.CLARIFICATION_REQUEST]: (eventId, content) => ({
    type: EVercelStreamChunkType.DATA_CLARIFICATION,
    data: {
      messageId: eventId,
      kind: ECheckpointKind.CLARIFICATION,
      preview: content.question,
      friendlySummary: content.question,
      candidates: content.candidates,
    },
  }),
  [EMessageContentType.AUTH_REQUIRED_REQUEST]: (eventId, content) => ({
    type: EVercelStreamChunkType.DATA_APPROVAL,
    data: {
      messageId: eventId,
      kind: ECheckpointKind.AUTH_REQUIRED,
      provider: content.provider,
      authUrl: content.authUrl,
      missingScopes: content.missingScopes,
      tool: content.tool,
      preview: content.friendlySummary,
      friendlySummary: content.friendlySummary,
    },
  }),
  [EMessageContentType.ELICITATION_REQUEST]: (eventId, content) => ({
    type: EVercelStreamChunkType.DATA_APPROVAL,
    data: {
      messageId: eventId,
      kind: ECheckpointKind.ELICITATION,
      tool: content.tool,
      elicitationSpec: content.elicitationSpec,
      preview: content.friendlySummary,
      friendlySummary: content.friendlySummary,
    },
  }),
};

/**
 * Chuyển event message (không đi qua step của engine) thành chunk UI:
 * yêu cầu duyệt, yêu cầu làm rõ, và câu trả lời cuối của reply đang theo dõi.
 * Dùng chung cho stream live (TurnStreamFactory) và bản ghi event log
 * (TurnEventRecorderService) để 2 đường cho ra đúng cùng 1 chunk.
 * Caller tự lọc role/conversation.
 */
export function messageEventToChunk(
  event: MessageEvent,
  replyMessageId?: string,
): UIMessageChunk | null {
  if (event.type === EMessageEventType.CREATED) {
    if (typeof event.content !== 'object') return null;
    const content = event.content as Record<string, unknown>;
    const mapper = CREATED_MESSAGE_MAPPERS[String(content.type ?? '')];
    return mapper ? mapper(event.id, content) : null;
  }

  if (event.id === replyMessageId && typeof event.content === 'string') {
    return {
      type: EVercelStreamChunkType.DATA_REPLY,
      data: { messageId: event.id, text: event.content },
    };
  }
  return null;
}

/**
 * Tách event step từ Redis Pub/Sub và lọc bỏ gói phản hồi từ chính tiến trình hiện tại
 * (đã được lắng nghe trực tiếp qua AgentStreamService cục bộ).
 */
export function extractRemotePubSubStep(
  payload: unknown,
  localOriginId?: string,
): { context: AgentStreamContext; step: AgentStreamStep } | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const envelope = payload as Partial<PubSubStreamEnvelope>;
  if (localOriginId && envelope.originId && envelope.originId === localOriginId) {
    return null;
  }
  if (!envelope.context || !envelope.step) {
    return null;
  }
  return { context: envelope.context, step: envelope.step };
}
