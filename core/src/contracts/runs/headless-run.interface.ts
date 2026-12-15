import {
  EHeadlessRunStatus,
  EHeadlessWebhookEvent,
} from '@agent/core/constants';

export type HeadlessRunStatus = `${EHeadlessRunStatus}`;

export type HeadlessWebhookEventType = `${EHeadlessWebhookEvent}`;

export interface HeadlessRunRecord {
  runId: string;
  sessionId: string;
  userId: string;
  status: HeadlessRunStatus;
  prompt: string;
  workflowId?: string;
  files?: string[];
  allowedProviders?: string[];
  replyMessageId?: string;
  callbackUrl?: string;
  notifyTelegramChatId?: number;
  resultText?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface HeadlessRunWebhookPayload {
  event: HeadlessWebhookEventType;
  runId: string;
  sessionId: string;
  status: HeadlessRunStatus;
  replyMessageId?: string;
  text?: string;
  error?: string;
  timestamp: string;
}

export interface StreamDeliveryOutcome {
  status: HeadlessRunStatus;
  webhookEvent: HeadlessWebhookEventType;
  replyMessageId?: string;
  text?: string;
  error?: string;
}

export interface HeadlessRunOutcomeInput {
  hasApproval: boolean;
  approvalKind?: string;
  replyMessageId?: string;
  finalText?: string;
  errorText?: string;
}

export interface DailyEtlRunInput {
  prompt: string;
  allowedProviders: string[];
  files?: string[];
}

export interface HeadlessRunUpdateInput {
  sessionId?: string;
  status?: HeadlessRunStatus;
  replyMessageId?: string;
  resultText?: string;
  errorMessage?: string;
}

export const HEADLESS_RUN_REPOSITORY = Symbol.for('HEADLESS_RUN_REPOSITORY');

export interface IHeadlessRunRepository {
  create(record: HeadlessRunRecord): Promise<HeadlessRunRecord>;
  update(runId: string, patch: HeadlessRunUpdateInput): Promise<HeadlessRunRecord | null>;
  findById(runId: string): Promise<HeadlessRunRecord | null>;
}
