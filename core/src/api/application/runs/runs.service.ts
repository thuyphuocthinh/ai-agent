import { randomUUID } from 'crypto';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DEFAULT_DEV_USER_ID, ECheckpointKind } from '@agent/core/constants';
import { assertHostnameNotLiteralPrivateIp } from '../../../common/network/safe-external-url.util';
import { collectTurnStreamState } from '../../../common/text/turn-stream-collector.util';
import type {
  HeadlessRunRecord,
  HeadlessRunStatus,
  HeadlessRunWebhookPayload,
  HeadlessWebhookEventType,
  StreamDeliveryOutcome,
  TurnStream,
} from '../../../contracts';
import { TelegramBotApiClient } from '../../../infrastructure/channels/telegram/telegram-bot-api.client';
import { WebhookDispatcherService } from '../../../infrastructure/http/webhook-dispatcher.service';
import { CreateHeadlessRunDto } from '../../presentation/dtos/headless-run.dto';
import { ChatService } from '../chat.service';
import { TelegramTurnStreamer } from '../telegram/telegram-turn-streamer.service';

const MAX_RETAINED_RUNS = 200;

const APPROVAL_DELIVERY_BY_KIND: Readonly<Record<string, StreamDeliveryOutcome>> = {
  [ECheckpointKind.AUTH_REQUIRED]: {
    status: 'awaiting_auth',
    webhookEvent: 'run.auth_required',
  },
  [ECheckpointKind.ELICITATION]: {
    status: 'awaiting_elicitation',
    webhookEvent: 'run.elicitation_required',
  },
};

const DEFAULT_APPROVAL_DELIVERY: StreamDeliveryOutcome = {
  status: 'awaiting_approval',
  webhookEvent: 'run.approval_required',
};

/**
 * Điều phối các tác vụ chạy ngầm (`POST /api/runs`, Cron Briefing) tách khỏi SSE stream.
 * Đọc `TurnStream`, xuất sang Telegram hoặc gom text và bắn webhook callback khi hoàn tất/tạm dừng.
 */
@Injectable()
export class RunsService {
  private readonly logger = new Logger(RunsService.name);
  private readonly runs = new Map<string, HeadlessRunRecord>();

  constructor(
    private readonly chatService: ChatService,
    private readonly webhookDispatcher: WebhookDispatcherService,
    @Optional() private readonly telegramApi?: TelegramBotApiClient,
    @Optional() private readonly telegramStreamer?: TelegramTurnStreamer,
  ) {}

  async enqueue(dto: CreateHeadlessRunDto): Promise<HeadlessRunRecord> {
    if (dto.callbackUrl) {
      this.assertCallbackUrlSyntax(dto.callbackUrl);
    }

    const runId = randomUUID();
    const now = new Date().toISOString();
    const record: HeadlessRunRecord = {
      runId,
      sessionId: dto.sessionId ?? '',
      userId: dto.userId ?? DEFAULT_DEV_USER_ID,
      status: 'queued',
      prompt: dto.prompt,
      workflowId: dto.workflowId,
      callbackUrl: dto.callbackUrl,
      notifyTelegramChatId: dto.notifyTelegramChatId,
      createdAt: now,
      updatedAt: now,
    };
    this.saveRecord(record);

    const turn = await this.chatService.chat({
      prompt: dto.prompt,
      userId: record.userId,
      sessionId: dto.sessionId,
      workflowId: dto.workflowId,
      channelType: dto.notifyTelegramChatId ? 'telegram' : 'headless_run',
      sessionType: 'direct',
    });

    record.sessionId = turn.sessionId;
    record.status = 'running';
    record.updatedAt = new Date().toISOString();
    void this.consumeAndNotify(record, turn);
    return { ...record };
  }

  getRun(runId: string): HeadlessRunRecord {
    const found = this.runs.get(runId);
    if (!found) {
      throw new NotFoundException(`Không tìm thấy run "${runId}"`);
    }
    return { ...found };
  }

  private assertCallbackUrlSyntax(rawUrl: string): void {
    try {
      const parsed = new URL(rawUrl);
      assertHostnameNotLiteralPrivateIp(parsed.hostname);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new BadRequestException(`callbackUrl không hợp lệ: ${msg}`);
    }
  }

  private async consumeAndNotify(
    record: HeadlessRunRecord,
    turn: TurnStream,
  ): Promise<void> {
    try {
      const delivered = await this.deliverViaPreferredSink(record, turn);
      record.status = delivered.status;
      record.resultText = delivered.text;
      record.errorMessage = delivered.error;
      record.updatedAt = new Date().toISOString();

      await this.dispatchWebhookIfConfigured(record, {
        event: delivered.webhookEvent,
        runId: record.runId,
        sessionId: record.sessionId,
        status: record.status,
        ...(delivered.text ? { text: delivered.text } : {}),
        ...(delivered.error ? { error: delivered.error } : {}),
        timestamp: record.updatedAt,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      record.status = 'failed';
      record.errorMessage = message;
      record.updatedAt = new Date().toISOString();
      this.logger.warn(`Headless run=${record.runId} thất bại: ${message}`);

      await this.dispatchWebhookIfConfigured(record, {
        event: 'run.failed',
        runId: record.runId,
        sessionId: record.sessionId,
        status: 'failed',
        error: message,
        timestamp: record.updatedAt,
      });
    }
  }

  private async deliverViaPreferredSink(
    record: HeadlessRunRecord,
    turn: TurnStream,
  ): Promise<StreamDeliveryOutcome> {
    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
    if (
      record.notifyTelegramChatId &&
      botToken &&
      this.telegramApi &&
      this.telegramStreamer
    ) {
      const statusMsg = await this.telegramApi.sendMessage(
        botToken,
        record.notifyTelegramChatId,
        '⏰ Đang chạy tác vụ định kỳ...',
      );
      const outcome = await this.telegramStreamer.deliverTurn(
        botToken,
        record.notifyTelegramChatId,
        statusMsg.message_id,
        turn,
      );
      return this.mapOutcomeToDelivery({
        hasApproval: Boolean(outcome.pendingApproval),
        approvalKind: outcome.approvalKind,
        finalText: outcome.finalText,
        errorText: outcome.errorText,
      });
    }

    const state = await collectTurnStreamState(turn);
    return this.mapOutcomeToDelivery({
      hasApproval: Boolean(state.approval),
      approvalKind: state.approval?.kind,
      finalText: (state.finalReplyText || state.accumulatedText).trim(),
      errorText: state.errorText || undefined,
    });
  }

  private mapOutcomeToDelivery(outcome: {
    hasApproval: boolean;
    approvalKind?: string;
    finalText?: string;
    errorText?: string;
  }): StreamDeliveryOutcome {
    if (outcome.errorText) {
      return {
        status: 'failed',
        webhookEvent: 'run.failed',
        error: outcome.errorText,
      };
    }
    if (outcome.hasApproval) {
      if (!outcome.approvalKind) return DEFAULT_APPROVAL_DELIVERY;
      return APPROVAL_DELIVERY_BY_KIND[outcome.approvalKind] ?? DEFAULT_APPROVAL_DELIVERY;
    }
    return {
      status: 'completed',
      webhookEvent: 'run.completed',
      text: outcome.finalText ?? '',
    };
  }

  private async dispatchWebhookIfConfigured(
    record: HeadlessRunRecord,
    payload: HeadlessRunWebhookPayload,
  ): Promise<void> {
    if (!record.callbackUrl) return;
    await this.webhookDispatcher
      .dispatch(record.callbackUrl, payload)
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Webhook run=${record.runId} thất bại: ${msg}`);
      });
  }

  private saveRecord(record: HeadlessRunRecord): void {
    if (this.runs.size >= MAX_RETAINED_RUNS) {
      const oldestKey = this.runs.keys().next().value;
      if (oldestKey) this.runs.delete(oldestKey);
    }
    this.runs.set(record.runId, record);
  }
}
