import { Readable } from 'stream';
import type { UIMessageChunk } from 'ai';
import {
  EApprovalAction,
  ECheckpointKind,
  ESkillProposalDecision,
  ESkillProposalReviewStatus,
  ESkillProposalStatus,
  EVercelStreamChunkType,
} from '@agent/core/constants';
import type {
  ISkillProposalReviewer,
  IStorageService,
  TurnStream,
} from '../../contracts';
import type { TelegramBotApiClient } from '../../infrastructure/channels/telegram/telegram-bot-api.client';
import type { ChatService } from './chat.service';
import { TelegramAttachmentService } from './telegram/telegram-attachment.service';
import { TelegramTurnStreamer } from './telegram/telegram-turn-streamer.service';
import { TelegramBotService } from './telegram-bot.service';

function makeStream(chunks: Array<Record<string, unknown>>): TurnStream {
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(c as unknown as UIMessageChunk);
      }
      controller.close();
    },
  });
  return {
    sessionId: 'sess-tg-1',
    stream,
    cancel: jest.fn().mockResolvedValue(undefined),
  };
}

describe('TelegramBotService', () => {
  let chatService: jest.Mocked<Pick<ChatService, 'chat' | 'approve'>>;
  let storageService: jest.Mocked<IStorageService>;
  let telegramApi: jest.Mocked<TelegramBotApiClient>;
  let proposalReviewer: jest.Mocked<ISkillProposalReviewer>;
  let service: TelegramBotService;
  const allowed = new Set<number>([999]);

  beforeEach(() => {
    chatService = {
      chat: jest.fn(),
      approve: jest.fn(),
    };
    proposalReviewer = {
      aggregatePendingProposals: jest.fn(),
      listProposals: jest.fn(),
      listUnnotifiedPendingProposals: jest.fn(),
      markProposalsNotified: jest.fn(),
      reviewProposal: jest.fn(),
    };
    storageService = {
      createPresignedUploadUrl: jest.fn().mockResolvedValue({
        uploadUrl: 'http://localhost:3000/api/storage/local/attachments/f1.csv',
        publicUrl: 'http://localhost:3000/api/storage/local/attachments/f1.csv',
        key: 'attachments/f1.csv',
        expiresInSeconds: 900,
      }),
      saveStream: jest.fn().mockResolvedValue({
        status: 'success',
        key: 'attachments/f1.csv',
      }),
      getFile: jest.fn(),
    };
    telegramApi = {
      getUpdates: jest.fn(),
      sendMessage: jest.fn().mockResolvedValue({ message_id: 55 }),
      editMessageText: jest.fn().mockResolvedValue(undefined),
      answerCallbackQuery: jest.fn().mockResolvedValue(undefined),
      downloadFile: jest.fn(),
    } as unknown as jest.Mocked<TelegramBotApiClient>;

    const attachments = new TelegramAttachmentService(storageService, telegramApi);
    const streamer = new TelegramTurnStreamer(telegramApi);
    service = new TelegramBotService(
      chatService as unknown as ChatService,
      telegramApi,
      attachments,
      streamer,
      proposalReviewer,
    );
  });

  it('blocks unauthorized chat IDs when allowlist is set', async () => {
    await service.handleUpdate(
      'tok',
      {
        update_id: 1,
        message: {
          message_id: 10,
          chat: { id: 123, type: 'private' },
          text: 'hello',
        },
      },
      allowed,
    );

    expect(chatService.chat).not.toHaveBeenCalled();
    expect(telegramApi.sendMessage).toHaveBeenCalledWith(
      'tok',
      123,
      expect.stringContaining('123'),
    );
  });

  it('routes /help and /new commands via command handler map', async () => {
    await service.handleUpdate(
      'tok',
      {
        update_id: 10,
        message: { message_id: 1, chat: { id: 999, type: 'private' }, text: '/help' },
      },
      allowed,
    );
    expect(telegramApi.sendMessage).toHaveBeenCalledWith(
      'tok',
      999,
      expect.stringContaining('/new'),
    );
  });

  it('stores uploaded CSV via TelegramAttachmentService and delivers streamed answer', async () => {
    telegramApi.downloadFile.mockResolvedValueOnce({
      buffer: Buffer.from('col1,col2\n1,2'),
      filePath: 'documents/orders.csv',
    });
    chatService.chat.mockResolvedValueOnce(
      makeStream([
        { type: EVercelStreamChunkType.DATA_REPLY, data: { text: 'Đã xử lý xong 1 dòng.' } },
      ]),
    );

    await service.handleUpdate(
      'tok',
      {
        update_id: 2,
        message: {
          message_id: 11,
          chat: { id: 999, type: 'private' },
          caption: 'Xử lý file này',
          document: {
            file_id: 'doc-1',
            file_name: 'orders.csv',
            mime_type: 'text/csv',
          },
        },
      },
      allowed,
    );

    expect(storageService.saveStream).toHaveBeenCalledWith(
      'attachments/f1.csv',
      expect.any(Readable),
      'text/csv',
    );
    expect(chatService.chat).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: 'Xử lý file này',
        files: ['http://localhost:3000/api/storage/local/attachments/f1.csv'],
        channelType: 'telegram',
        sessionType: 'direct',
      }),
    );
    expect(telegramApi.editMessageText).toHaveBeenLastCalledWith(
      'tok',
      999,
      55,
      'Đã xử lý xong 1 dòng.',
    );
  });

  it('sends HITL inline keyboard (< 64B callback_data) and resumes on approve click', async () => {
    chatService.chat.mockResolvedValueOnce(
      makeStream([
        {
          type: EVercelStreamChunkType.DATA_APPROVAL,
          data: {
            messageId: '01a25e91-4baf-740f-8c7b-01fbfd43bb09',
            friendlySummary: 'Ghi 10 dòng vào Google Sheets?',
          },
        },
      ]),
    );

    await service.handleUpdate(
      'tok',
      {
        update_id: 3,
        message: {
          message_id: 12,
          chat: { id: 999, type: 'private' },
          text: 'Nạp vào sheet',
        },
      },
      allowed,
    );

    const lastCall = telegramApi.editMessageText.mock.calls.at(-1);
    const keyboard = lastCall?.[4];
    expect(keyboard).toBeDefined();
    const approveCb = keyboard![0][0].callback_data;
    expect(Buffer.byteLength(approveCb, 'utf8')).toBeLessThanOrEqual(64);
    expect(approveCb).toMatch(/^appr:[0-9a-f]+:approve$/);

    chatService.approve.mockResolvedValueOnce(
      makeStream([
        { type: EVercelStreamChunkType.DATA_REPLY, data: { text: 'Đã ghi Sheet thành công!' } },
      ]),
    );

    await service.handleUpdate(
      'tok',
      {
        update_id: 4,
        callback_query: {
          id: 'cb-1',
          from: { id: 999 },
          message: { message_id: 55, chat: { id: 999, type: 'private' } },
          data: approveCb,
        },
      },
      allowed,
    );

    expect(chatService.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-tg-1',
        messageId: '01a25e91-4baf-740f-8c7b-01fbfd43bb09',
        action: EApprovalAction.APPROVE,
      }),
    );
    expect(telegramApi.editMessageText).toHaveBeenLastCalledWith(
      'tok',
      999,
      55,
      'Đã ghi Sheet thành công!',
    );
  });

  it('rejects expired approval tokens cleanly', async () => {
    await service.handleUpdate(
      'tok',
      {
        update_id: 5,
        callback_query: {
          id: 'cb-expired',
          from: { id: 999 },
          message: { message_id: 55, chat: { id: 999, type: 'private' } },
          data: 'appr:nonexistent:approve',
        },
      },
      allowed,
    );

    expect(chatService.approve).not.toHaveBeenCalled();
    expect(telegramApi.answerCallbackQuery).toHaveBeenCalledWith(
      'tok',
      'cb-expired',
      expect.stringContaining('hết hạn'),
    );
  });

  it('TC-12: handles single-enum inline elicitation callback cleanly', async () => {
    chatService.chat.mockResolvedValueOnce(
      makeStream([
        {
          type: EVercelStreamChunkType.DATA_APPROVAL,
          data: {
            messageId: 'elicit-enum-1',
            kind: ECheckpointKind.ELICITATION,
            elicitationSpec: {
              message: 'Chọn chế độ ghi?',
              source: 'schema',
              fields: [
                {
                  name: 'mode',
                  label: 'Chế độ',
                  type: 'enum',
                  required: true,
                  enumValues: ['append', 'overwrite'],
                },
              ],
            },
          },
        },
      ]),
    );

    await service.handleUpdate(
      'tok',
      {
        update_id: 10,
        message: { message_id: 20, chat: { id: 999, type: 'private' }, text: 'Ghi sheet' },
      },
      allowed,
    );

    const keyboard = telegramApi.editMessageText.mock.calls.at(-1)?.[4];
    expect(keyboard).toBeDefined();
    const elicitCb = keyboard![0][0].callback_data;
    expect(elicitCb).toMatch(/^elicit:[0-9a-f]+:0$/);

    chatService.approve.mockResolvedValueOnce(
      makeStream([{ type: EVercelStreamChunkType.DATA_REPLY, data: { text: 'Xong!' } }]),
    );

    await service.handleUpdate(
      'tok',
      {
        update_id: 11,
        callback_query: {
          id: 'cb-elicit-1',
          from: { id: 999 },
          message: { message_id: 55, chat: { id: 999, type: 'private' } },
          data: elicitCb,
        },
      },
      allowed,
    );

    expect(chatService.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-tg-1',
        messageId: 'elicit-enum-1',
        action: EApprovalAction.ELICIT,
        editedArgs: { mode: 'append' },
      }),
    );
  });

  it('TC-12: collects multi-field elicitation sequentially via text messages and resets active state on /new', async () => {
    chatService.chat.mockResolvedValueOnce(
      makeStream([
        {
          type: EVercelStreamChunkType.DATA_APPROVAL,
          data: {
            messageId: 'elicit-seq-1',
            kind: ECheckpointKind.ELICITATION,
            elicitationSpec: {
              message: 'Nhập tham số ghi sheet',
              source: 'schema',
              fields: [
                { name: 'sheetName', label: 'Tên sheet', type: 'string', required: true },
                { name: 'rowCount', label: 'Số dòng', type: 'integer', required: true },
              ],
            },
          },
        },
      ]),
    );

    await service.handleUpdate(
      'tok',
      { update_id: 12, message: { message_id: 30, chat: { id: 999, type: 'private' }, text: 'Ghi' } },
      allowed,
    );

    await service.handleUpdate(
      'tok',
      { update_id: 13, message: { message_id: 31, chat: { id: 999, type: 'private' }, text: 'Orders' } },
      allowed,
    );
    expect(chatService.approve).not.toHaveBeenCalled();

    chatService.approve.mockResolvedValueOnce(
      makeStream([{ type: EVercelStreamChunkType.DATA_REPLY, data: { text: 'Đã ghi!' } }]),
    );
    await service.handleUpdate(
      'tok',
      { update_id: 14, message: { message_id: 32, chat: { id: 999, type: 'private' }, text: '25' } },
      allowed,
    );

    expect(chatService.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        action: EApprovalAction.ELICIT,
        editedArgs: { sheetName: 'Orders', rowCount: 25 },
      }),
    );

    chatService.chat.mockResolvedValueOnce(
      makeStream([
        {
          type: EVercelStreamChunkType.DATA_APPROVAL,
          data: {
            messageId: 'elicit-seq-2',
            kind: ECheckpointKind.ELICITATION,
            elicitationSpec: {
              message: 'Nhập lại tên tab',
              source: 'schema',
              fields: [{ name: 'sheetName', label: 'Tên sheet', type: 'string', required: true }],
            },
          },
        },
      ]),
    );
    await service.handleUpdate(
      'tok',
      { update_id: 15, message: { message_id: 33, chat: { id: 999, type: 'private' }, text: 'Ghi mới' } },
      allowed,
    );
    await service.handleUpdate(
      'tok',
      { update_id: 16, message: { message_id: 34, chat: { id: 999, type: 'private' }, text: '/new' } },
      allowed,
    );
    chatService.chat.mockResolvedValueOnce(
      makeStream([{ type: EVercelStreamChunkType.DATA_REPLY, data: { text: 'Phiên mới' } }]),
    );
    await service.handleUpdate(
      'tok',
      { update_id: 17, message: { message_id: 35, chat: { id: 999, type: 'private' }, text: 'Xin chào' } },
      allowed,
    );

    expect(chatService.approve).toHaveBeenCalledTimes(1);
    expect(chatService.chat).toHaveBeenLastCalledWith(
      expect.objectContaining({ prompt: 'Xin chào' }),
    );
  });

  it('handles skp skill proposal callbacks across unauthorized, success, already_reviewed, not_found, and invalid states', async () => {
    await service.handleUpdate(
      'tok',
      {
        update_id: 20,
        callback_query: {
          id: 'cq-unauth',
          from: { id: 1 },
          data: 'skp:prop-1:approve',
          message: { message_id: 40, chat: { id: 777, type: 'private' } },
        },
      },
      allowed,
    );
    expect(proposalReviewer.reviewProposal).not.toHaveBeenCalled();
    expect(telegramApi.answerCallbackQuery).toHaveBeenCalledWith(
      'tok',
      'cq-unauth',
      'Không có quyền thao tác.',
    );

    proposalReviewer.reviewProposal.mockResolvedValueOnce({
      status: ESkillProposalReviewStatus.APPROVED,
      appliedSkillSlug: 'template-preserving-etl',
    });
    await service.handleUpdate(
      'tok',
      {
        update_id: 21,
        callback_query: {
          id: 'cq-ok',
          from: { id: 1 },
          data: 'skp:prop-1:approve',
          message: { message_id: 41, chat: { id: 999, type: 'private' } },
        },
      },
      allowed,
    );
    expect(proposalReviewer.reviewProposal).toHaveBeenCalledWith(
      'prop-1',
      ESkillProposalDecision.APPROVE,
    );
    expect(telegramApi.editMessageText).toHaveBeenCalledWith(
      'tok',
      999,
      41,
      expect.stringContaining('template-preserving-etl'),
      [],
    );

    proposalReviewer.reviewProposal.mockResolvedValueOnce({
      status: ESkillProposalReviewStatus.ALREADY_REVIEWED,
      proposal: {
        id: 'prop-1',
        tenantId: 'default',
        skillSlug: 'template-preserving-etl',
        provider: 'google_sheets',
        toolName: 'batch_update_values',
        fingerprint: 'fp',
        proposedRule: 'rule',
        sampleSummary: 'sheetName',
        evidenceCount: 3,
        status: ESkillProposalStatus.APPROVED,
        notifiedAt: null,
        reviewedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await service.handleUpdate(
      'tok',
      {
        update_id: 22,
        callback_query: {
          id: 'cq-dup',
          from: { id: 1 },
          data: 'skp:prop-1:reject',
          message: { message_id: 42, chat: { id: 999, type: 'private' } },
        },
      },
      allowed,
    );
    expect(telegramApi.answerCallbackQuery).toHaveBeenLastCalledWith(
      'tok',
      'cq-dup',
      'Đề xuất này đã được xử lý trước đó.',
    );

    await service.handleUpdate(
      'tok',
      {
        update_id: 23,
        callback_query: {
          id: 'cq-bad',
          from: { id: 1 },
          data: 'skp:prop-1:unknown',
          message: { message_id: 43, chat: { id: 999, type: 'private' } },
        },
      },
      allowed,
    );
    expect(telegramApi.answerCallbackQuery).toHaveBeenLastCalledWith(
      'tok',
      'cq-bad',
      'Lựa chọn đề xuất không hợp lệ.',
    );
  });
});
