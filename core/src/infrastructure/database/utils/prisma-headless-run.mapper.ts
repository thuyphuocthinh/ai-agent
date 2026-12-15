import type { HeadlessRun, Prisma } from '@prisma/client';
import type {
  HeadlessRunRecord,
  HeadlessRunStatus,
  HeadlessRunUpdateInput,
} from '../../../contracts';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidHeadlessRunUuid(runId: string): boolean {
  return UUID_PATTERN.test(runId);
}

export function mapHeadlessRunRowToRecord(row: HeadlessRun): HeadlessRunRecord {
  const record: HeadlessRunRecord = {
    runId: row.id,
    sessionId: row.sessionId,
    userId: row.userId,
    status: row.status as HeadlessRunStatus,
    prompt: row.prompt,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
  if (row.workflowId) {
    record.workflowId = row.workflowId;
  }
  if (row.files.length > 0) {
    record.files = [...row.files];
  }
  if (row.allowedProviders.length > 0) {
    record.allowedProviders = [...row.allowedProviders];
  }
  if (row.replyMessageId) {
    record.replyMessageId = row.replyMessageId;
  }
  if (row.callbackUrl) {
    record.callbackUrl = row.callbackUrl;
  }
  if (row.notifyTelegramChatId !== null) {
    record.notifyTelegramChatId = Number(row.notifyTelegramChatId);
  }
  if (row.resultText !== null) {
    record.resultText = row.resultText;
  }
  if (row.errorMessage !== null) {
    record.errorMessage = row.errorMessage;
  }
  return record;
}

export function buildHeadlessRunUpdateData(
  patch: HeadlessRunUpdateInput,
): Prisma.HeadlessRunUpdateInput {
  const data: Prisma.HeadlessRunUpdateInput = {};
  if (patch.sessionId !== undefined) {
    data.sessionId = patch.sessionId;
  }
  if (patch.status !== undefined) {
    data.status = patch.status;
  }
  if (patch.replyMessageId !== undefined) {
    data.replyMessageId = patch.replyMessageId;
  }
  if (patch.resultText !== undefined) {
    data.resultText = patch.resultText;
  }
  if (patch.errorMessage !== undefined) {
    data.errorMessage = patch.errorMessage;
  }
  return data;
}
