import { BadRequestException } from '@nestjs/common';
import {
  DEFAULT_DEV_USER_ID,
  ECheckpointKind,
  EHeadlessRunStatus,
  EHeadlessWebhookEvent,
  SKILL_LEARNING_CONSTANTS,
} from '@agent/core/constants';
import { assertHostnameNotLiteralPrivateIp } from '../../../common/network/safe-external-url.util';
import type {
  HeadlessRunOutcomeInput,
  HeadlessRunRecord,
  HeadlessRunWebhookPayload,
  StreamDeliveryOutcome,
} from '../../../contracts';
import type { CreateHeadlessRunDto } from '../../presentation/dtos/headless-run.dto';

const APPROVAL_DELIVERY_BY_KIND = new Map<string, StreamDeliveryOutcome>([
  [
    ECheckpointKind.AUTH_REQUIRED,
    {
      status: EHeadlessRunStatus.AWAITING_AUTH,
      webhookEvent: EHeadlessWebhookEvent.RUN_AUTH_REQUIRED,
    },
  ],
  [
    ECheckpointKind.ELICITATION,
    {
      status: EHeadlessRunStatus.AWAITING_ELICITATION,
      webhookEvent: EHeadlessWebhookEvent.RUN_ELICITATION_REQUIRED,
    },
  ],
]);

const DEFAULT_APPROVAL_DELIVERY: StreamDeliveryOutcome = {
  status: EHeadlessRunStatus.AWAITING_APPROVAL,
  webhookEvent: EHeadlessWebhookEvent.RUN_APPROVAL_REQUIRED,
};

/** Validates that a caller webhook callback URL is syntactically valid and not a literal private IP. */
export function assertSafeHeadlessCallbackUrl(rawUrl: string): void {
  try {
    const parsed = new URL(rawUrl);
    assertHostnameNotLiteralPrivateIp(parsed.hostname);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new BadRequestException(`callbackUrl không hợp lệ: ${msg}`);
  }
}

/** Creates the initial queued HeadlessRunRecord from a validated request DTO. */
export function buildInitialHeadlessRunRecord(
  runId: string,
  dto: CreateHeadlessRunDto,
  timestamp: string,
): HeadlessRunRecord {
  return {
    runId,
    sessionId: dto.sessionId ?? '',
    userId: dto.userId ?? DEFAULT_DEV_USER_ID,
    status: EHeadlessRunStatus.QUEUED,
    prompt: dto.prompt,
    workflowId: dto.workflowId,
    files: dto.files,
    allowedProviders: dto.allowedProviders,
    callbackUrl: dto.callbackUrl,
    notifyTelegramChatId: dto.notifyTelegramChatId,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

/** Maps a completed or paused TurnStream outcome into a typed run status and webhook event. */
export function mapHeadlessOutcomeToDelivery(
  outcome: HeadlessRunOutcomeInput,
): StreamDeliveryOutcome {
  if (outcome.errorText) {
    return {
      status: EHeadlessRunStatus.FAILED,
      webhookEvent: EHeadlessWebhookEvent.RUN_FAILED,
      error: outcome.errorText,
    };
  }
  if (outcome.hasApproval) {
    let baseDelivery = DEFAULT_APPROVAL_DELIVERY;
    if (outcome.approvalKind) {
      baseDelivery =
        APPROVAL_DELIVERY_BY_KIND.get(outcome.approvalKind) ??
        DEFAULT_APPROVAL_DELIVERY;
    }
    return {
      ...baseDelivery,
      replyMessageId: outcome.replyMessageId,
    };
  }
  return {
    status: EHeadlessRunStatus.COMPLETED,
    webhookEvent: EHeadlessWebhookEvent.RUN_COMPLETED,
    text: outcome.finalText ?? '',
  };
}

/** Builds the outbound webhook payload for a completed or paused run. */
export function buildHeadlessWebhookPayload(
  record: HeadlessRunRecord,
  delivered: StreamDeliveryOutcome,
): HeadlessRunWebhookPayload {
  const payload: HeadlessRunWebhookPayload = {
    event: delivered.webhookEvent,
    runId: record.runId,
    sessionId: record.sessionId,
    status: record.status,
    timestamp: record.updatedAt,
  };
  if (delivered.replyMessageId) {
    payload.replyMessageId = delivered.replyMessageId;
  }
  if (delivered.text) payload.text = delivered.text;
  if (delivered.error) payload.error = delivered.error;
  return payload;
}

/** Builds the outbound webhook payload for a failed headless run. */
export function buildFailedHeadlessWebhookPayload(
  record: HeadlessRunRecord,
  message: string,
): HeadlessRunWebhookPayload {
  return {
    event: EHeadlessWebhookEvent.RUN_FAILED,
    runId: record.runId,
    sessionId: record.sessionId,
    status: EHeadlessRunStatus.FAILED,
    error: message,
    timestamp: record.updatedAt,
  };
}

/** Stores a HeadlessRunRecord in the bounded in-memory map, evicting the oldest entry at capacity. */
export function retainHeadlessRunRecord(
  runs: Map<string, HeadlessRunRecord>,
  record: HeadlessRunRecord,
  maxRetained = SKILL_LEARNING_CONSTANTS.MAX_RETAINED_HEADLESS_RUNS,
): void {
  if (runs.size >= maxRetained) {
    const oldestKey = runs.keys().next().value;
    if (oldestKey) runs.delete(oldestKey);
  }
  runs.set(record.runId, record);
}
