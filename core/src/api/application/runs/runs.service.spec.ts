import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { UIMessageChunk } from 'ai';
import {
  ATTACHMENT_CONSTANTS,
  ECheckpointKind,
  EHeadlessRunStatus,
  EHeadlessWebhookEvent,
  EVercelStreamChunkType,
} from '@agent/core/constants';
import type { TurnStream } from '../../../contracts';
import type { TelegramBotApiClient } from '../../../infrastructure/channels/telegram/telegram-bot-api.client';
import type { WebhookDispatcherService } from '../../../infrastructure/http/webhook-dispatcher.service';
import { CreateHeadlessRunDto } from '../../presentation/dtos/headless-run.dto';
import type { ChatService } from '../chat.service';
import type { TelegramTurnStreamer } from '../telegram/telegram-turn-streamer.service';
import type {
  HeadlessRunRecord,
  IHeadlessRunRepository,
} from '../../../contracts';
import { RunsService } from './runs.service';

function createTurnStream(
  chunks: Array<Record<string, unknown>>,
  sessionId = 'sess-run-1',
): TurnStream {
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(c as unknown as UIMessageChunk);
      }
      controller.close();
    },
  });
  return {
    sessionId,
    stream,
    cancel: jest.fn().mockResolvedValue(undefined),
  };
}

describe('RunsService', () => {
  let chatService: jest.Mocked<Pick<ChatService, 'chat'>>;
  let webhookDispatcher: jest.Mocked<Pick<WebhookDispatcherService, 'dispatch'>>;
  let telegramApi: jest.Mocked<Pick<TelegramBotApiClient, 'sendMessage'>>;
  let telegramStreamer: jest.Mocked<Pick<TelegramTurnStreamer, 'deliverTurn'>>;
  let service: RunsService;

  beforeEach(() => {
    chatService = { chat: jest.fn() };
    webhookDispatcher = { dispatch: jest.fn().mockResolvedValue(undefined) };
    telegramApi = {
      sendMessage: jest.fn().mockResolvedValue({ message_id: 77 }),
    };
    telegramStreamer = {
      deliverTurn: jest.fn().mockResolvedValue({ finalText: 'Briefing OK' }),
    };
    service = new RunsService(
      chatService as unknown as ChatService,
      webhookDispatcher as unknown as WebhookDispatcherService,
      telegramApi as unknown as TelegramBotApiClient,
      telegramStreamer as unknown as TelegramTurnStreamer,
    );
  });

  afterEach(() => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    jest.clearAllMocks();
  });

  it('enqueues headless run, consumes TurnStream to completed, and dispatches webhook', async () => {
    chatService.chat.mockResolvedValueOnce(
      createTurnStream([
        { type: EVercelStreamChunkType.TEXT_DELTA, delta: 'Tổng hợp ' },
        {
          type: EVercelStreamChunkType.DATA_REPLY,
          data: { text: 'Tổng hợp báo cáo xong' },
        },
      ]),
    );

    const queued = await service.enqueue({
      prompt: 'Tổng hợp doanh thu',
      userId: 'user-99',
      callbackUrl: 'https://hooks.example.com/run-done',
    });

    expect(queued.status).toBe('running');
    expect(queued.sessionId).toBe('sess-run-1');

    // Chờ microtask tiêu thụ stream chạy xong
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const updated = await service.getRun(queued.runId);
    expect(updated.status).toBe('completed');
    expect(updated.resultText).toBe('Tổng hợp báo cáo xong');
    expect(webhookDispatcher.dispatch).toHaveBeenCalledWith(
      'https://hooks.example.com/run-done',
      expect.objectContaining({
        event: 'run.completed',
        runId: queued.runId,
        status: 'completed',
        text: 'Tổng hợp báo cáo xong',
      }),
    );
  });

  it('transitions to awaiting_auth and emits run.auth_required when stream pauses for AUTH_REQUIRED', async () => {
    chatService.chat.mockResolvedValueOnce(
      createTurnStream([
        {
          type: EVercelStreamChunkType.DATA_APPROVAL,
          data: {
            kind: ECheckpointKind.AUTH_REQUIRED,
            provider: 'google_sheets',
            authUrl: 'https://accounts.google.com/o/oauth2/auth',
          },
        },
      ]),
    );

    const run = await service.enqueue({
      prompt: 'Đọc sheet',
      callbackUrl: 'https://hooks.example.com/auth',
    });

    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const updated = await service.getRun(run.runId);
    expect(updated.status).toBe('awaiting_auth');
    expect(webhookDispatcher.dispatch).toHaveBeenCalledWith(
      'https://hooks.example.com/auth',
      expect.objectContaining({
        event: 'run.auth_required',
        status: 'awaiting_auth',
      }),
    );
  });

  it('TC-13: transitions to awaiting_elicitation and emits run.elicitation_required when stream pauses for ELICITATION', async () => {
    const elicitationSpec = {
      message: 'Nhập tên tab',
      source: 'schema' as const,
      fields: [{ name: 'sheetName', label: 'Tên tab', type: 'string' as const, required: true }],
    };
    chatService.chat.mockResolvedValueOnce(
      createTurnStream([
        {
          type: EVercelStreamChunkType.DATA_APPROVAL,
          data: {
            messageId: 'elicit-msg-1',
            kind: ECheckpointKind.ELICITATION,
            elicitationSpec,
          },
        },
      ]),
    );

    const run = await service.enqueue({
      prompt: 'Ghi dữ liệu vào sheet',
      callbackUrl: 'https://hooks.example.com/elicit',
    });

    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const updated = await service.getRun(run.runId);
    expect(updated.status).toBe('awaiting_elicitation');
    expect(webhookDispatcher.dispatch).toHaveBeenCalledWith(
      'https://hooks.example.com/elicit',
      expect.objectContaining({
        event: 'run.elicitation_required',
        status: 'awaiting_elicitation',
      }),
    );
  });

  it('delivers via TelegramTurnStreamer when notifyTelegramChatId and TELEGRAM_BOT_TOKEN are set', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'tg-token-123';
    chatService.chat.mockResolvedValueOnce(createTurnStream([]));

    const run = await service.enqueue({
      prompt: 'Bản tin sáng',
      notifyTelegramChatId: 123456,
    });

    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    expect(telegramApi.sendMessage).toHaveBeenCalledWith(
      'tg-token-123',
      123456,
      expect.any(String),
    );
    expect(telegramStreamer.deliverTurn).toHaveBeenCalled();
    expect((await service.getRun(run.runId)).status).toBe('completed');
  });

  it('rejects private callbackUrl literals synchronously with BadRequestException', async () => {
    await expect(
      service.enqueue({
        prompt: 'test',
        callbackUrl: 'http://127.0.0.1/hook',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(chatService.chat).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when runId does not exist', async () => {
    await expect(service.getRun('missing-id')).rejects.toThrow(NotFoundException);
  });

  it('forwards files & allowedProviders and surfaces replyMessageId on HITL pause record and webhook', async () => {
    const files = ['https://files.example.com/a.csv', 'https://files.example.com/b.xlsx'];
    const allowedProviders = ['compute', 'google_sheets'];
    chatService.chat.mockResolvedValueOnce(
      createTurnStream([
        {
          type: EVercelStreamChunkType.DATA_APPROVAL,
          data: {
            messageId: 'reply-hitl-99',
            kind: ECheckpointKind.APPROVAL,
          },
        },
      ]),
    );

    const run = await service.enqueue({
      prompt: 'Chạy ETL nhiều file',
      files,
      allowedProviders,
      callbackUrl: 'https://hooks.example.com/etl',
    });

    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    expect(chatService.chat).toHaveBeenCalledWith(
      expect.objectContaining({ files, allowedProviders }),
    );
    const updated = await service.getRun(run.runId);
    expect(updated.status).toBe(EHeadlessRunStatus.AWAITING_APPROVAL);
    expect(updated.replyMessageId).toBe('reply-hitl-99');
    expect(webhookDispatcher.dispatch).toHaveBeenCalledWith(
      'https://hooks.example.com/etl',
      expect.objectContaining({
        event: EHeadlessWebhookEvent.RUN_APPROVAL_REQUIRED,
        replyMessageId: 'reply-hitl-99',
      }),
    );
  });

  it('validates CreateHeadlessRunDto files cap (10 HTTP/HTTPS) and non-empty allowedProviders', async () => {
    const validUrls = Array.from(
      { length: ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN },
      (_, idx) => `https://cdn.example.com/file-${idx}.csv`,
    );
    const okDto = plainToInstance(CreateHeadlessRunDto, {
      prompt: 'ETL batch',
      files: validUrls,
      allowedProviders: ['compute'],
    });
    await expect(validate(okDto)).resolves.toHaveLength(0);

    const badDto = plainToInstance(CreateHeadlessRunDto, {
      prompt: 'ETL batch',
      files: [...validUrls, 'ftp://bad.example.com/extra.csv'],
      allowedProviders: [],
    });
    const errors = await validate(badDto);
    const propNames = errors.map((e) => e.property);
    expect(propNames).toContain('files');
    expect(propNames).toContain('allowedProviders');
  });

  describe('PostgreSQL persistence via IHeadlessRunRepository', () => {
    it('persists QUEUED -> RUNNING -> COMPLETED and falls back to DB after cache eviction', async () => {
      const store = new Map<string, HeadlessRunRecord>();
      const runRepo: jest.Mocked<IHeadlessRunRepository> = {
        create: jest.fn(async (record) => {
          store.set(record.runId, { ...record });
          return record;
        }),
        update: jest.fn(async (runId, patch) => {
          const existing = store.get(runId);
          if (!existing) return null;
          const next = { ...existing, ...patch, updatedAt: new Date().toISOString() };
          store.set(runId, next);
          return next;
        }),
        findById: jest.fn(async (runId) => store.get(runId) ?? null),
      };

      const persistentService = new RunsService(
        chatService as unknown as ChatService,
        webhookDispatcher as unknown as WebhookDispatcherService,
        telegramApi as unknown as TelegramBotApiClient,
        telegramStreamer as unknown as TelegramTurnStreamer,
        undefined,
        runRepo,
      );
      chatService.chat.mockResolvedValueOnce(
        createTurnStream([{ type: 'text-delta', delta: 'Hoàn tất DB persist' }]),
      );

      const created = await persistentService.enqueue({
        prompt: 'Chạy ETL qua DB',
        userId: 'user-db-1',
      });
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));

      expect(runRepo.create).toHaveBeenCalledTimes(1);
      expect(runRepo.update).toHaveBeenCalledWith(
        created.runId,
        expect.objectContaining({ status: EHeadlessRunStatus.RUNNING }),
      );
      expect(runRepo.update).toHaveBeenCalledWith(
        created.runId,
        expect.objectContaining({
          status: EHeadlessRunStatus.COMPLETED,
          resultText: 'Hoàn tất DB persist',
        }),
      );

      const coldRestartService = new RunsService(
        chatService as unknown as ChatService,
        webhookDispatcher as unknown as WebhookDispatcherService,
        undefined,
        undefined,
        undefined,
        runRepo,
      );
      const reloaded = await coldRestartService.getRun(created.runId);
      expect(reloaded.status).toBe(EHeadlessRunStatus.COMPLETED);
      expect(reloaded.resultText).toBe('Hoàn tất DB persist');
    });
  });
});
