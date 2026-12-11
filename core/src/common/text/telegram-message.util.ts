import { randomBytes } from 'crypto';
import { EApprovalAction, ECheckpointKind } from '@agent/core/constants';
import type {
  TelegramApprovalPromptView,
  TelegramCallbackResolution,
  TelegramInlineKeyboardButton,
  TelegramPendingApproval,
  TelegramStagedAttachments,
  TelegramStreamApprovalPayload,
} from '../../contracts/channels/telegram.interface';

export const TELEGRAM_MAX_MESSAGE_CHARS = 3900;
const TELEGRAM_TRUNCATE_SUFFIX = '\n...(tiếp tục)';

/**
 * Parse danh sách chatId được phép dùng Telegram bot từ biến môi trường.
 */
export function parseTelegramAllowedChatIds(raw?: string): Set<number> {
  if (!raw?.trim()) return new Set();
  const ids = raw
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((id) => Number.isInteger(id) && id !== 0);
  return new Set(ids);
}

/**
 * Rút gọn văn bản giữ trong giới hạn độ dài tin nhắn của Telegram Bot API.
 */
export function truncateTelegramText(
  text: string,
  maxLen = TELEGRAM_MAX_MESSAGE_CHARS,
): string {
  const normalized = text.trim() || '...';
  if (normalized.length <= maxLen) return normalized;
  if (maxLen <= TELEGRAM_TRUNCATE_SUFFIX.length) {
    return normalized.slice(0, maxLen);
  }
  return `${normalized.slice(0, maxLen - TELEGRAM_TRUNCATE_SUFFIX.length)}${TELEGRAM_TRUNCATE_SUFFIX}`;
}

/**
 * Chia phản hồi dài thành các đoạn nhỏ theo ranh giới dòng để gửi tuần tự lên Telegram.
 */
export function splitTelegramMessage(
  rawText: string,
  maxLen = TELEGRAM_MAX_MESSAGE_CHARS,
): string[] {
  const text = rawText.trim() || '(Không có nội dung)';
  if (text.length <= maxLen) return [text];

  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n', maxLen);
    if (splitIdx < Math.floor(maxLen * 0.5)) {
      splitIdx = maxLen;
    }
    chunks.push(remaining.slice(0, splitIdx).trimEnd());
    remaining = remaining.slice(splitIdx).trimStart();
  }
  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}

/**
 * Suy ra prompt gửi cho Core khi user chỉ gửi ảnh hoặc file không kèm caption.
 */
export function resolveTelegramPrompt(
  rawText: string,
  attachments: TelegramStagedAttachments,
): string {
  if (rawText) return rawText;
  if (attachments.files.length > 0 && attachments.images.length === 0) {
    return 'Phân tích và xử lý file dữ liệu đính kèm';
  }
  if (attachments.images.length > 0) {
    return 'Đọc và xử lý hình ảnh đính kèm';
  }
  return '';
}

/**
 * Dựng nội dung hiển thị + Inline Keyboard (< 64B callback_data) cho prompt HITL/Clarification.
 */
export function buildTelegramApprovalPromptView(
  approval: TelegramStreamApprovalPayload,
  token: string = randomBytes(5).toString('hex'),
): { token: string; view: TelegramApprovalPromptView } {
  const candidates = approval.candidates ?? [];
  const targetMessageId = approval.messageId ?? approval.id ?? '';
  const summary =
    approval.friendlySummary ??
    approval.summary ??
    approval.preview ??
    `Thao tác ${approval.toolName ?? approval.tool ?? ''} cần xác nhận.`;

  if (approval.kind === ECheckpointKind.CLARIFICATION && candidates.length > 0) {
    return {
      token,
      view: {
        header: '❓ Cần bạn chọn phương án:',
        summary,
        keyboard: candidates.slice(0, 5).map((candidate, idx) => [
          {
            text:
              candidate.label ||
              candidate.provider ||
              candidate.id ||
              `Phương án ${idx + 1}`,
            callback_data: `clar:${token}:${idx}`,
          },
        ]),
        targetMessageId,
        candidates,
      },
    };
  }

  if (approval.kind === ECheckpointKind.AUTH_REQUIRED) {
    const authSummary =
      approval.authUrl && !summary.includes(approval.authUrl)
        ? `${summary}\n\n🔗 Liên kết OAuth2: ${approval.authUrl}`
        : summary;
    return {
      token,
      view: {
        header: '🔐 Cần liên kết tài khoản OAuth2:',
        summary: authSummary,
        keyboard: [
          [
            {
              text: '▶️ Đã kết nối xong — Tiếp tục',
              callback_data: `appr:${token}:approve`,
            },
            { text: '❌ Hủy', callback_data: `appr:${token}:reject` },
          ],
        ],
        targetMessageId,
        candidates,
      },
    };
  }

  return {
    token,
    view: {
      header: '⏸️ Cần bạn phê duyệt thao tác:',
      summary,
      keyboard: [
        [
          {
            text: '✅ Duyệt thực thi',
            callback_data: `appr:${token}:approve`,
          },
          { text: '❌ Từ chối', callback_data: `appr:${token}:reject` },
        ],
      ],
      targetMessageId,
      candidates,
    },
  };
}

const APPROVAL_ACTION_LABELS: Readonly<
  Record<string, { action: EApprovalAction; label: string }>
> = {
  approve: {
    action: EApprovalAction.APPROVE,
    label: '✅ Đã phê duyệt! Đang tiếp tục thực thi...',
  },
  reject: {
    action: EApprovalAction.REJECT,
    label: '❌ Đã từ chối thực thi.',
  },
};

export const TELEGRAM_CALLBACK_RESOLVERS: Readonly<
  Record<
    string,
    (
      pending: TelegramPendingApproval,
      arg: string,
    ) => TelegramCallbackResolution | null
  >
> = {
  appr: (_pending, arg) => {
    const matched =
      APPROVAL_ACTION_LABELS[arg] ?? APPROVAL_ACTION_LABELS.approve;
    return {
      action: matched.action,
      decisionLabel: matched.label,
    };
  },
  clar: (pending, arg) => {
    const candidate = pending.candidates[Number(arg)];
    if (!candidate) return null;
    const label =
      candidate.label || candidate.id || candidate.provider || 'phương án';
    return {
      action: EApprovalAction.CLARIFY,
      selectedCandidateId: candidate.id ?? candidate.provider,
      decisionLabel: `✅ Đã chọn: ${label}. Đang tiếp tục...`,
    };
  },
};
