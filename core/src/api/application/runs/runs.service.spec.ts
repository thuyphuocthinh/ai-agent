import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { UIMessageChunk } from 'ai';
import { ECheckpointKind, EVercelStreamChunkType } from '@agent/core/constants';
import type { TurnStream } from '../../../contracts';
import type { TelegramBotApiClient } from '../../../infrastructure/channels/telegram/telegram-bot-api.client';
import type { WebhookDispatcherService } from '../../../infrastructure/http/webhook-dispatcher.service';
import type { ChatService } from '../chat.service';
import type { TelegramTurnStreamer } from '../telegram/telegram-turn-streamer.service';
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

    const updated = service.getRun(queued.runId);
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

    const updated = service.getRun(run.runId);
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

    const updated = service.getRun(run.runId);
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
    expect(service.getRun(run.runId).status).toBe('completed');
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

  it('throws NotFoundException when runId does not exist', () => {
    expect(() => service.getRun('missing-id')).toThrow(NotFoundException);
  });
});
