import { randomBytes } from 'crypto';
import {
  EApprovalAction,
  ECheckpointKind,
  SKILL_LEARNING_CONSTANTS,
} from '@agent/core/constants';
import type {
  ElicitationFieldSpec,
  ElicitationFieldType,
  ElicitationSpec,
} from '../../contracts/engine/elicitation.types';
import type {
  ElicitationParseResult,
  TelegramApprovalPromptView,
  TelegramCallbackResolution,
  TelegramElicitationStepOutcome,
  TelegramInlineKeyboardButton,
  TelegramPendingApproval,
  TelegramSkillProposalView,
  TelegramStagedAttachments,
  TelegramStreamApprovalPayload,
} from '../../contracts/channels/telegram.interface';
import type { SkillLearningProposalRecord } from '../../contracts/skill/skill-learning.interface';

const MAX_INLINE_ENUM_BUTTONS = 5;
const BOOLEAN_TRUE_INPUTS = new Set(['true', '1', 'yes', 'có']);
const BOOLEAN_FALSE_INPUTS = new Set(['false', '0', 'no', 'không']);

function parseNumericInput(trimmed: string, integerOnly: boolean): ElicitationParseResult {
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { ok: false, error: 'Giá trị phải là một số hợp lệ.' };
  }
  if (integerOnly && !Number.isInteger(num)) {
    return { ok: false, error: 'Giá trị phải là số nguyên.' };
  }
  return { ok: true, value: num };
}

const TELEGRAM_FIELD_PARSERS: Readonly<
  Record<ElicitationFieldType, (field: ElicitationFieldSpec, trimmed: string) => ElicitationParseResult>
> = {
  boolean: (_field, trimmed) => {
    const lower = trimmed.toLowerCase();
    if (BOOLEAN_TRUE_INPUTS.has(lower)) return { ok: true, value: true };
    if (BOOLEAN_FALSE_INPUTS.has(lower)) return { ok: true, value: false };
    return { ok: false, error: 'Vui lòng trả lời "có" hoặc "không" (true/false).' };
  },
  number: (_field, trimmed) => parseNumericInput(trimmed, false),
  integer: (_field, trimmed) => parseNumericInput(trimmed, true),
  enum: (field, trimmed) => {
    if (field.enumValues && !field.enumValues.includes(trimmed)) {
      return {
        ok: false,
        error: `Vui lòng chọn một trong các giá trị: ${field.enumValues.join(', ')}.`,
      };
    }
    return { ok: true, value: trimmed };
  },
  string: (_field, trimmed) => ({ ok: true, value: trimmed }),
};

export function isSingleInlineEnumElicitation(spec?: ElicitationSpec): boolean {
  if (!spec || spec.fields.length !== 1) return false;
  const field = spec.fields[0];
  const count = field.enumValues?.length ?? 0;
  return field.type === 'enum' && count > 0 && count <= MAX_INLINE_ENUM_BUTTONS;
}

export function buildTelegramElicitationStepPrompt(
  spec: ElicitationSpec,
  fieldIndex: number,
): string {
  const field = spec.fields[fieldIndex];
  if (!field) return '';
  const total = spec.fields.length;
  const stepPrefix = total > 1 ? `(${fieldIndex + 1}/${total}) ` : '';
  let line = `✏️ ${stepPrefix}Nhập ${field.label}`;
  if (field.description) line = `${line} (${field.description})`;
  if (field.enumValues && field.enumValues.length > 0) {
    line = `${line} [${field.enumValues.join(' / ')}]`;
  }
  return `${line}:`;
}

export function parseTelegramElicitationInput(
  field: ElicitationFieldSpec,
  rawText: string,
): ElicitationParseResult {
  const trimmed = rawText.trim();
  if (!trimmed && field.required) {
    return { ok: false, error: 'Giá trị không được để trống.' };
  }
  return TELEGRAM_FIELD_PARSERS[field.type](field, trimmed);
}

export function advanceTelegramElicitationStep(
  spec: ElicitationSpec,
  fieldIndex: number,
  existingArgs: Record<string, unknown>,
  rawText: string,
): TelegramElicitationStepOutcome {
  const currentField = spec.fields[fieldIndex];
  if (!currentField) {
    return { status: 'completed', collectedArgs: existingArgs };
  }
  const parsed = parseTelegramElicitationInput(currentField, rawText);
  if (!parsed.ok) {
    return {
      status: 'invalid',
      replyText: `⚠️ ${parsed.error}\n${buildTelegramElicitationStepPrompt(spec, fieldIndex)}`,
    };
  }
  const collectedArgs: Record<string, unknown> = {
    ...existingArgs,
    [currentField.name]: parsed.value,
  };
  const nextIndex = fieldIndex + 1;
  if (nextIndex < spec.fields.length) {
    return {
      status: 'next',
      nextIndex,
      replyText: buildTelegramElicitationStepPrompt(spec, nextIndex),
      collectedArgs,
    };
  }
  return { status: 'completed', collectedArgs };
}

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

type PromptViewInput = {
  approval: TelegramStreamApprovalPayload;
  token: string;
  summary: string;
  targetMessageId: string;
  candidates: Array<{ id?: string; provider?: string; label?: string }>;
};

function buildElicitationPromptView(ctx: PromptViewInput): TelegramApprovalPromptView {
  const spec = ctx.approval.elicitationSpec;
  if (spec && isSingleInlineEnumElicitation(spec)) {
    const options = spec.fields[0].enumValues ?? [];
    const keyboard: TelegramInlineKeyboardButton[][] = options.map((opt, idx) => [
      { text: opt, callback_data: `elicit:${ctx.token}:${idx}` },
    ]);
    keyboard.push([{ text: '❌ Hủy', callback_data: `appr:${ctx.token}:reject` }]);
    return {
      header: '📝 Cần bổ sung lựa chọn:',
      summary: ctx.summary,
      keyboard,
      targetMessageId: ctx.targetMessageId,
      candidates: ctx.candidates,
    };
  }

  let summary = ctx.summary;
  if (spec && spec.fields.length > 0) {
    summary = `${ctx.summary}\n\n${buildTelegramElicitationStepPrompt(spec, 0)}`;
  } else if (spec?.url && !ctx.summary.includes(spec.url)) {
    summary = `${ctx.summary}\n\n🔗 Liên kết: ${spec.url}`;
  }
  return {
    header: '📝 Cần bạn bổ sung thông tin:',
    summary,
    keyboard: [[{ text: '❌ Hủy', callback_data: `appr:${ctx.token}:reject` }]],
    targetMessageId: ctx.targetMessageId,
    candidates: ctx.candidates,
  };
}

const PROMPT_VIEW_BUILDERS: Readonly<
  Record<string, (ctx: PromptViewInput) => TelegramApprovalPromptView | null>
> = {
  [ECheckpointKind.CLARIFICATION]: (ctx) => {
    if (ctx.candidates.length === 0) return null;
    return {
      header: '❓ Cần bạn chọn phương án:',
      summary: ctx.summary,
      keyboard: ctx.candidates.slice(0, MAX_INLINE_ENUM_BUTTONS).map((candidate, idx) => [
        {
          text: candidate.label || candidate.provider || candidate.id || `Phương án ${idx + 1}`,
          callback_data: `clar:${ctx.token}:${idx}`,
        },
      ]),
      targetMessageId: ctx.targetMessageId,
      candidates: ctx.candidates,
    };
  },
  [ECheckpointKind.AUTH_REQUIRED]: (ctx) => {
    const authUrl = ctx.approval.authUrl;
    let summary = ctx.summary;
    if (authUrl && !ctx.summary.includes(authUrl)) {
      summary = `${ctx.summary}\n\n🔗 Liên kết OAuth2: ${authUrl}`;
    }
    return {
      header: '🔐 Cần liên kết tài khoản OAuth2:',
      summary,
      keyboard: [
        [
          { text: '▶️ Đã kết nối xong — Tiếp tục', callback_data: `appr:${ctx.token}:approve` },
          { text: '❌ Hủy', callback_data: `appr:${ctx.token}:reject` },
        ],
      ],
      targetMessageId: ctx.targetMessageId,
      candidates: ctx.candidates,
    };
  },
  [ECheckpointKind.ELICITATION]: buildElicitationPromptView,
};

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

  const builder = approval.kind ? PROMPT_VIEW_BUILDERS[approval.kind] : undefined;
  const customView = builder?.({ approval, token, summary, targetMessageId, candidates });
  if (customView) {
    return { token, view: customView };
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
  elicit: (pending, arg) => {
    const field = pending.elicitationSpec?.fields[0];
    const choice = field?.enumValues?.[Number(arg)];
    if (!field || choice === undefined) return null;
    return {
      action: EApprovalAction.ELICIT,
      editedArgs: { [field.name]: choice },
      decisionLabel: `✅ Đã chọn ${field.label}: ${choice}. Đang tiếp tục...`,
    };
  },
};

/** Builds a Telegram approval prompt card and compact (< 64B) callback buttons for a skill learning proposal. */
export function buildTelegramSkillProposalView(
  proposal: SkillLearningProposalRecord,
): TelegramSkillProposalView {
  const prefix = SKILL_LEARNING_CONSTANTS.TELEGRAM_CALLBACK_PREFIX;
  return {
    text: [
      `💡 Đề xuất cập nhật Skill: ${proposal.skillSlug}`,
      `• Công cụ: ${proposal.provider}.${proposal.toolName}`,
      `• Số lần bạn đã sửa lặp: ${proposal.evidenceCount} lần`,
      `• Quy tắc dự kiến thêm:\n${proposal.proposedRule}`,
    ].join('\n'),
    keyboard: [
      [
        { text: '✅ Duyệt cập nhật Skill', callback_data: `${prefix}:${proposal.id}:approve` },
        { text: '❌ Bỏ qua', callback_data: `${prefix}:${proposal.id}:reject` },
      ],
    ],
  };
}
