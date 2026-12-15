import type { EApprovalAction } from '@agent/core/constants';
import type { ElicitationSpec } from '../engine/elicitation.types';

export interface TelegramUser {
  id: number;
  username?: string;
  first_name?: string;
}

export interface TelegramChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
}

export interface TelegramPhotoSize {
  file_id: string;
  width: number;
  height: number;
  file_size?: number;
}

export interface TelegramDocument {
  file_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface TelegramInlineKeyboardButton {
  text: string;
  callback_data: string;
}

export interface TelegramDownloadedFile {
  buffer: Buffer;
  filePath: string;
}

export interface TelegramPendingApproval {
  chatId: number;
  sessionId: string;
  messageId: string;
  expiresAt: number;
  candidates: Array<{
    id?: string;
    provider?: string;
    label?: string;
  }>;
  elicitationSpec?: ElicitationSpec;
  collectedElicitationArgs?: Record<string, unknown>;
  currentElicitationFieldIndex?: number;
}

export interface TelegramStreamApprovalPayload {
  messageId?: string;
  id?: string;
  kind?: string;
  provider?: string;
  authUrl?: string;
  missingScopes?: string[];
  toolName?: string;
  tool?: string;
  friendlySummary?: string;
  summary?: string;
  preview?: string;
  candidates?: Array<{ id?: string; provider?: string; label?: string }>;
  elicitationSpec?: ElicitationSpec;
}

export interface TelegramStagedAttachments {
  images: string[];
  files: string[];
  unsupportedError?: string;
}

export interface TelegramStreamState {
  accumulatedText: string;
  finalReplyText: string;
  approval: TelegramStreamApprovalPayload | null;
  errorText: string;
  lastEditAt: number;
}

export interface TelegramApprovalPromptView {
  header: string;
  summary: string;
  keyboard: TelegramInlineKeyboardButton[][];
  targetMessageId: string;
  candidates: Array<{ id?: string; provider?: string; label?: string }>;
}

export interface TelegramStreamDeliveryResult {
  approvalToken?: string;
  pendingApproval?: TelegramPendingApproval;
  approvalKind?: string;
  finalText?: string;
  errorText?: string;
}

export interface TelegramCallbackResolution {
  action: EApprovalAction;
  selectedCandidateId?: string;
  editedArgs?: Record<string, unknown>;
  decisionLabel: string;
}

export type TelegramCommandHandler = (
  botToken: string,
  chatId: number,
) => Promise<void>;

export interface ActiveTelegramTextElicitation {
  token: string;
  pending: TelegramPendingApproval;
}

export type ElicitationParseResult =
  | { ok: true; value: string | number | boolean }
  | { ok: false; error: string };

export type TelegramElicitationStepOutcome =
  | { status: 'invalid'; replyText: string }
  | {
      status: 'next';
      nextIndex: number;
      replyText: string;
      collectedArgs: Record<string, unknown>;
    }
  | { status: 'completed'; collectedArgs: Record<string, unknown> };

export interface TelegramSkillProposalView {
  text: string;
  keyboard: TelegramInlineKeyboardButton[][];
}

export interface TelegramSkillProposalFeedback {
  answerText: string;
  editedText?: string;
}

export interface TelegramNotifyTarget {
  botToken: string;
  chatId: number;
}
