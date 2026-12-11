import { EVercelStreamChunkType } from '@agent/core/constants';
import type {
  TelegramStreamApprovalPayload,
  TelegramStreamState,
  TurnStream,
} from '../../contracts';

type StreamChunkHandler = (
  chunk: Record<string, unknown>,
  state: TelegramStreamState,
) => string | null;

const CHUNK_HANDLERS: Readonly<Record<string, StreamChunkHandler>> = {
  [EVercelStreamChunkType.DATA_STATUS]: (chunk, state) => {
    const label = (chunk.data as { label?: string } | undefined)?.label;
    return !state.accumulatedText && label ? `⏳ ${label}` : null;
  },
  [EVercelStreamChunkType.TEXT_DELTA]: (chunk, state) => {
    const piece =
      (chunk.delta as string | undefined) ??
      (chunk.text as string | undefined) ??
      '';
    if (!piece) return null;
    state.accumulatedText += piece;
    return `${state.accumulatedText} ▌`;
  },
  [EVercelStreamChunkType.DATA_REPLY]: (chunk, state) => {
    const text = (chunk.data as { text?: string } | undefined)?.text;
    if (text) state.finalReplyText = text;
    return null;
  },
  [EVercelStreamChunkType.DATA_RESYNC]: (chunk, state) => {
    const data = chunk.data as { partialText?: string; text?: string } | undefined;
    const partial = data?.partialText ?? data?.text;
    if (partial) state.finalReplyText = partial;
    return null;
  },
  [EVercelStreamChunkType.DATA_APPROVAL]: (chunk, state) => {
    state.approval = (chunk.data ?? {}) as TelegramStreamApprovalPayload;
    return null;
  },
  [EVercelStreamChunkType.DATA_CLARIFICATION]: (chunk, state) => {
    state.approval = (chunk.data ?? {}) as TelegramStreamApprovalPayload;
    return null;
  },
  [EVercelStreamChunkType.ERROR]: (chunk, state) => {
    state.errorText =
      (chunk.errorText as string | undefined) || 'Đã xảy ra lỗi không xác định';
    return null;
  },
};

/**
 * Đọc toàn bộ `TurnStream`, gom text trả lời / approval / lỗi vào một state thống nhất.
 * Hỗ trợ callback `onPreview` cho streamer UI (Telegram/Slack) cập nhật tiến độ theo nhịp.
 */
export async function collectTurnStreamState(
  turn: TurnStream,
  onPreview?: (previewText: string, state: TelegramStreamState) => Promise<void>,
): Promise<TelegramStreamState> {
  const state: TelegramStreamState = {
    accumulatedText: '',
    finalReplyText: '',
    approval: null,
    errorText: '',
    lastEditAt: 0,
  };

  const reader = turn.stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value as unknown as Record<string, unknown>;
      const handler = CHUNK_HANDLERS[String(chunk.type ?? '')];
      if (!handler) continue;

      const preview = handler(chunk, state);
      if (preview && onPreview) {
        await onPreview(preview, state);
      }
    }
  } finally {
    reader.releaseLock();
  }

  return state;
}
