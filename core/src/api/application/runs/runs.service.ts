import { randomUUID } from 'crypto';
import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  EChannelType,
  EHeadlessRunStatus,
  ESessionType,
} from '@agent/core/constants';
import { collectTurnStreamState } from '../../../common/text/turn-stream-collector.util';
import {
  HEADLESS_RUN_REPOSITORY,
  HeadlessRunRecord,
  HeadlessRunUpdateInput,
  HeadlessRunWebhookPayload,
  IHeadlessRunRepository,
  StreamDeliveryOutcome,
  TurnStream,
} from '../../../contracts';
import { TelegramBotApiClient } from '../../../infrastructure/channels/telegram/telegram-bot-api.client';
import { WebhookDispatcherService } from '../../../infrastructure/http/webhook-dispatcher.service';
import { CreateHeadlessRunDto } from '../../presentation/dtos/headless-run.dto';
import { ChatService } from '../chat.service';
import { TelegramTurnStreamer } from '../telegram/telegram-turn-streamer.service';
import { resolveTelegramBotToken } from '../utils/cron-config.util';
import {
  assertSafeHeadlessCallbackUrl,
  buildFailedHeadlessWebhookPayload,
  buildHeadlessWebhookPayload,
  buildInitialHeadlessRunRecord,
  mapHeadlessOutcomeToDelivery,
  retainHeadlessRunRecord,
} from '../utils/runs-delivery.util';

/**
 * Điều phối các tác vụ chạy ngầm (`POST /api/runs`, Cron) tách khỏi SSE stream.
 * Đọc `TurnStream`, xuất sang Telegram hoặc gom text/HITL checkpoint và bắn webhook callback.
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
    @Optional() private readonly config?: ConfigService,
    @Optional()
    @Inject(HEADLESS_RUN_REPOSITORY)
    private readonly runRepo?: IHeadlessRunRepository,
  ) {}

  async enqueue(dto: CreateHeadlessRunDto): Promise<HeadlessRunRecord> {
    if (dto.callbackUrl) assertSafeHeadlessCallbackUrl(dto.callbackUrl);

    const record = buildInitialHeadlessRunRecord(
      randomUUID(),
      dto,
      new Date().toISOString(),
    );
    retainHeadlessRunRecord(this.runs, record);
    await this.persistRunCreated(record);

    let channelType = EChannelType.HEADLESS_RUN;
    if (dto.notifyTelegramChatId) channelType = EChannelType.TELEGRAM;

    const turn = await this.chatService.chat({
      prompt: dto.prompt,
      userId: record.userId,
      sessionId: dto.sessionId,
      workflowId: dto.workflowId,
      files: dto.files,
      allowedProviders: dto.allowedProviders,
      channelType,
      sessionType: ESessionType.DIRECT,
    });

    record.sessionId = turn.sessionId;
    record.status = EHeadlessRunStatus.RUNNING;
    record.updatedAt = new Date().toISOString();
    await this.persistRunUpdate(record.runId, {
      sessionId: record.sessionId,
      status: record.status,
    });
    void this.consumeAndNotify(record, turn);
    return { ...record };
  }

  async getRun(runId: string): Promise<HeadlessRunRecord> {
    const found = this.runs.get(runId);
    if (found) {
      return { ...found };
    }
    if (this.runRepo) {
      const persisted = await this.runRepo.findById(runId);
      if (persisted) {
        retainHeadlessRunRecord(this.runs, persisted);
        return { ...persisted };
      }
    }
    throw new NotFoundException(`Không tìm thấy run "${runId}"`);
  }

  private async consumeAndNotify(
    record: HeadlessRunRecord,
    turn: TurnStream,
  ): Promise<void> {
    try {
      const delivered = await this.deliverViaPreferredSink(record, turn);
      record.status = delivered.status;
      record.replyMessageId = delivered.replyMessageId;
      record.resultText = delivered.text;
      record.errorMessage = delivered.error;
      record.updatedAt = new Date().toISOString();
      await this.persistRunUpdate(record.runId, {
        status: record.status,
        replyMessageId: record.replyMessageId,
        resultText: record.resultText,
        errorMessage: record.errorMessage,
      });
      await this.dispatchWebhookIfConfigured(
        record,
        buildHeadlessWebhookPayload(record, delivered),
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      record.status = EHeadlessRunStatus.FAILED;
      record.errorMessage = message;
      record.updatedAt = new Date().toISOString();
      this.logger.warn(`Headless run=${record.runId} thất bại: ${message}`);
      await this.persistRunUpdate(record.runId, {
        status: record.status,
        errorMessage: record.errorMessage,
      });
      await this.dispatchWebhookIfConfigured(
        record,
        buildFailedHeadlessWebhookPayload(record, message),
      );
    }
  }

  private async deliverViaPreferredSink(
    record: HeadlessRunRecord,
    turn: TurnStream,
  ): Promise<StreamDeliveryOutcome> {
    const botToken = resolveTelegramBotToken(this.config);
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
      return mapHeadlessOutcomeToDelivery({
        hasApproval: Boolean(outcome.pendingApproval),
        approvalKind: outcome.approvalKind,
        replyMessageId: outcome.pendingApproval?.messageId || undefined,
        finalText: outcome.finalText,
        errorText: outcome.errorText,
      });
    }

    const state = await collectTurnStreamState(turn);
    return mapHeadlessOutcomeToDelivery({
      hasApproval: Boolean(state.approval),
      approvalKind: state.approval?.kind,
      replyMessageId: (state.approval?.messageId ?? state.approval?.id) || undefined,
      finalText: (state.finalReplyText || state.accumulatedText).trim(),
      errorText: state.errorText || undefined,
    });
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

  private async persistRunCreated(record: HeadlessRunRecord): Promise<void> {
    if (!this.runRepo) {
      return;
    }
    try {
      await this.runRepo.create(record);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Không thể lưu run=${record.runId} xuống DB: ${msg}`);
    }
  }

  private async persistRunUpdate(
    runId: string,
    patch: HeadlessRunUpdateInput,
  ): Promise<void> {
    if (!this.runRepo) {
      return;
    }
    try {
      await this.runRepo.update(runId, patch);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Không thể cập nhật run=${runId} xuống DB: ${msg}`);
    }
  }
}
