import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { abortableSleep } from '../../common/async/abortable-sleep.util';
import { parsePositiveIntEnv } from '../../common/env.util';
import {
  advanceTelegramElicitationStep,
  parseTelegramAllowedChatIds,
  resolveTelegramPrompt,
  TELEGRAM_CALLBACK_RESOLVERS,
} from '../../common/text/telegram-message.util';
import {
  EApprovalAction,
  SKILL_LEARNING_CONSTANTS,
} from '@agent/core/constants';
import {
  type ISkillProposalReviewer,
  SKILL_PROPOSAL_REVIEWER,
  type TelegramCallbackQuery,
  type TelegramCommandHandler,
  type TelegramMessage,
  type TelegramPendingApproval,
  type TelegramUpdate,
} from '../../contracts';
import { TelegramBotApiClient } from '../../infrastructure/channels/telegram/telegram-bot-api.client';
import { ChatService } from './chat.service';
import { TelegramAttachmentService } from './telegram/telegram-attachment.service';
import { TelegramTurnStreamer } from './telegram/telegram-turn-streamer.service';
import {
  buildSkillProposalFeedback,
  parseSkillProposalDecision,
} from './utils/telegram-skill-proposal.util';

const POLL_TIMEOUT_SEC = 25;
const POLL_ERROR_BACKOFF_MS = 2000;

/**
 * Điều phối vòng đời long-polling và luồng hội thoại/HITL cho kênh Telegram.
 */
@Injectable()
export class TelegramBotService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelegramBotService.name);
  private readonly chatSessions = new Map<number, string>();
  private readonly commandHandlers: ReadonlyMap<string, TelegramCommandHandler>;
  private abortController: AbortController | null = null;
  private pollPromise: Promise<void> | null = null;

  constructor(
    private readonly chatService: ChatService,
    private readonly telegramApi: TelegramBotApiClient,
    private readonly attachments: TelegramAttachmentService,
    private readonly streamer: TelegramTurnStreamer,
    @Optional()
    @Inject(SKILL_PROPOSAL_REVIEWER)
    private readonly proposalReviewer?: ISkillProposalReviewer,
  ) {
    const sendHelp: TelegramCommandHandler = async (botToken, chatId) => {
      await this.telegramApi.sendMessage(
        botToken,
        chatId,
        [
          '🤖 Agent Assistant sẵn sàng!',
          '- Nhắn yêu cầu trực tiếp hoặc gửi kèm ảnh hóa đơn / file .csv, .tsv, .xls, .xlsx.',
          '- /new : mở phiên hội thoại mới',
          '- /status : xem session hiện tại',
        ].join('\n'),
      );
    };

    this.commandHandlers = new Map<string, TelegramCommandHandler>([
      ['/start', sendHelp],
      ['/help', sendHelp],
      [
        '/new',
        async (botToken, chatId) => {
          this.chatSessions.delete(chatId);
          this.streamer.clearActiveTextElicitation(chatId);
          await this.telegramApi.sendMessage(botToken, chatId, '🆕 Đã tạo phiên mới.');
        },
      ],
      [
        '/status',
        async (botToken, chatId) => {
          const sid = this.chatSessions.get(chatId);
          await this.telegramApi.sendMessage(
            botToken,
            chatId,
            sid ? `📌 Session hiện tại: ${sid}` : 'ℹ️ Chưa có phiên đang hoạt động.',
          );
        },
      ],
    ]);
  }

  onModuleInit(): void {
    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
    if (!botToken || process.env.NODE_ENV === 'test') return;

    const allowedChatIds = parseTelegramAllowedChatIds(
      process.env.TELEGRAM_ALLOWED_CHAT_IDS,
    );
    const pollTimeoutSec = parsePositiveIntEnv(
      process.env.TELEGRAM_POLL_TIMEOUT_SEC,
      POLL_TIMEOUT_SEC,
    );
    this.abortController = new AbortController();
    this.logger.log('Khởi động Telegram Bot long-polling adapter...');
    this.pollPromise = this.runPollingLoop(
      botToken,
      allowedChatIds,
      pollTimeoutSec,
      this.abortController.signal,
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.abortController) return;
    this.abortController.abort();
    await this.pollPromise?.catch(() => undefined);
    this.abortController = null;
    this.pollPromise = null;
  }

  async handleUpdate(
    botToken: string,
    update: TelegramUpdate,
    allowedChatIds: ReadonlySet<number>,
  ): Promise<void> {
    if (update.callback_query) {
      await this.handleCallbackQuery(botToken, update.callback_query, allowedChatIds);
      return;
    }
    if (update.message) {
      await this.handleMessage(botToken, update.message, allowedChatIds);
    }
  }

  private async runPollingLoop(
    botToken: string,
    allowedChatIds: ReadonlySet<number>,
    pollTimeoutSec: number,
    signal: AbortSignal,
  ): Promise<void> {
    let offset = 0;
    while (!signal.aborted) {
      try {
        const updates = await this.telegramApi.getUpdates(
          botToken,
          offset,
          pollTimeoutSec,
          signal,
        );
        for (const update of updates) {
          offset = Math.max(offset, update.update_id + 1);
          await this.handleUpdate(botToken, update, allowedChatIds);
        }
      } catch (error: unknown) {
        if (signal.aborted) break;
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Telegram polling lỗi: ${msg}`);
        await abortableSleep(POLL_ERROR_BACKOFF_MS, signal).catch(() => undefined);
      }
    }
  }

  private isChatAllowed(
    chatId: number,
    allowedChatIds: ReadonlySet<number>,
  ): boolean {
    return allowedChatIds.size === 0 || allowedChatIds.has(chatId);
  }

  private async handleMessage(
    botToken: string,
    msg: TelegramMessage,
    allowedChatIds: ReadonlySet<number>,
  ): Promise<void> {
    const chatId = msg.chat.id;
    if (!this.isChatAllowed(chatId, allowedChatIds)) {
      await this.telegramApi.sendMessage(
        botToken,
        chatId,
        `⛔ Chat ID ${chatId} chưa nằm trong TELEGRAM_ALLOWED_CHAT_IDS.`,
      );
      return;
    }

    const rawText = (msg.text ?? msg.caption ?? '').trim();
    const command = this.commandHandlers.get(rawText);
    if (command) {
      await command(botToken, chatId);
      return;
    }

    const activeElicitation = this.streamer.getActiveTextElicitation(chatId);
    if (activeElicitation && rawText) {
      await this.handleElicitationTextReply(
        botToken,
        chatId,
        rawText,
        activeElicitation.token,
        activeElicitation.pending,
      );
      return;
    }

    const staged = await this.attachments.stageMessageAttachments(botToken, msg);
    if (staged.unsupportedError) {
      await this.telegramApi.sendMessage(botToken, chatId, `⚠️ ${staged.unsupportedError}`);
      return;
    }

    const prompt = resolveTelegramPrompt(rawText, staged);
    if (!prompt) return;

    const statusMsg = await this.telegramApi.sendMessage(
      botToken,
      chatId,
      '⏳ Đang xử lý yêu cầu...',
    );

    const isGroup = msg.chat.type === 'group' || msg.chat.type === 'supergroup';
    await this.executeTurnAndDeliver(botToken, chatId, statusMsg.message_id, async () => {
      const turn = await this.chatService.chat({
        prompt,
        sessionId: this.chatSessions.get(chatId),
        images: staged.images.length > 0 ? staged.images : undefined,
        files: staged.files.length > 0 ? staged.files : undefined,
        channelType: 'telegram',
        sessionType: isGroup ? 'group' : 'direct',
      });
      this.chatSessions.set(chatId, turn.sessionId);
      return turn;
    });
  }

  private async handleElicitationTextReply(
    botToken: string,
    chatId: number,
    rawText: string,
    token: string,
    pending: TelegramPendingApproval,
  ): Promise<void> {
    const spec = pending.elicitationSpec;
    if (!spec) {
      this.streamer.consumePendingApproval(token, chatId);
      return;
    }
    const outcome = advanceTelegramElicitationStep(
      spec,
      pending.currentElicitationFieldIndex ?? 0,
      pending.collectedElicitationArgs ?? {},
      rawText,
    );
    if (outcome.status === 'invalid') {
      await this.telegramApi.sendMessage(botToken, chatId, outcome.replyText);
      return;
    }
    pending.collectedElicitationArgs = outcome.collectedArgs;
    if (outcome.status === 'next') {
      pending.currentElicitationFieldIndex = outcome.nextIndex;
      await this.telegramApi.sendMessage(botToken, chatId, outcome.replyText);
      return;
    }

    this.streamer.consumePendingApproval(token, chatId);
    const statusMsg = await this.telegramApi.sendMessage(
      botToken,
      chatId,
      '⏳ Đã nhận đủ thông tin, đang chạy tiếp...',
    );
    await this.executeTurnAndDeliver(botToken, chatId, statusMsg.message_id, () =>
      this.chatService.approve({
        sessionId: pending.sessionId,
        messageId: pending.messageId,
        action: EApprovalAction.ELICIT,
        editedArgs: outcome.collectedArgs,
      }),
    );
  }

  private async handleCallbackQuery(
    botToken: string,
    query: TelegramCallbackQuery,
    allowedChatIds: ReadonlySet<number>,
  ): Promise<void> {
    const chatId = query.message?.chat.id;
    const msgId = query.message?.message_id;
    if (!chatId || !msgId || !this.isChatAllowed(chatId, allowedChatIds)) {
      await this.telegramApi.answerCallbackQuery(botToken, query.id, 'Không có quyền thao tác.');
      return;
    }

    const [kind, token, arg = ''] = (query.data ?? '').split(':');
    if (kind === SKILL_LEARNING_CONSTANTS.TELEGRAM_CALLBACK_PREFIX) {
      await this.handleSkillProposalCallback(botToken, query.id, chatId, msgId, token, arg);
      return;
    }

    const pending = token
      ? this.streamer.peekPendingApproval(token)
      : undefined;
    if (!pending || pending.chatId !== chatId || pending.expiresAt <= Date.now()) {
      await this.telegramApi.answerCallbackQuery(
        botToken,
        query.id,
        'Yêu cầu duyệt đã hết hạn hoặc đã được xử lý.',
      );
      return;
    }

    const resolver = TELEGRAM_CALLBACK_RESOLVERS[kind];
    const resolved = resolver?.(pending, arg);
    if (!resolved) {
      await this.telegramApi.answerCallbackQuery(botToken, query.id, 'Lựa chọn không hợp lệ.');
      return;
    }
    this.streamer.consumePendingApproval(token, chatId);

    await this.telegramApi.answerCallbackQuery(botToken, query.id, resolved.decisionLabel);
    await this.telegramApi.editMessageText(botToken, chatId, msgId, resolved.decisionLabel, []);

    const statusMsg = await this.telegramApi.sendMessage(botToken, chatId, '⏳ Đang chạy tiếp...');
    await this.executeTurnAndDeliver(botToken, chatId, statusMsg.message_id, () =>
      this.chatService.approve({
        sessionId: pending.sessionId,
        messageId: pending.messageId,
        action: resolved.action,
        selectedProvider: resolved.selectedCandidateId,
        editedArgs: resolved.editedArgs,
      }),
    );
  }

  private async handleSkillProposalCallback(
    botToken: string,
    queryId: string,
    chatId: number,
    msgId: number,
    proposalId: string,
    arg: string,
  ): Promise<void> {
    const decision = parseSkillProposalDecision(arg);
    if (!decision || !proposalId) {
      await this.telegramApi.answerCallbackQuery(
        botToken,
        queryId,
        'Lựa chọn đề xuất không hợp lệ.',
      );
      return;
    }
    if (!this.proposalReviewer) {
      await this.telegramApi.answerCallbackQuery(
        botToken,
        queryId,
        'Tính năng duyệt Skill chưa được kích hoạt.',
      );
      return;
    }

    try {
      const outcome = await this.proposalReviewer.reviewProposal(proposalId, decision);
      const feedback = buildSkillProposalFeedback(outcome);
      if (!feedback) return;
      await this.telegramApi.answerCallbackQuery(botToken, queryId, feedback.answerText);
      if (feedback.editedText) {
        await this.telegramApi.editMessageText(botToken, chatId, msgId, feedback.editedText, []);
      }
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`handleSkillProposalCallback(${proposalId}) lỗi: ${msg}`);
      await this.telegramApi.answerCallbackQuery(
        botToken,
        queryId,
        '❌ Có lỗi xảy ra khi xử lý đề xuất.',
      );
    }
  }

  private async executeTurnAndDeliver(
    botToken: string,
    chatId: number,
    statusMsgId: number,
    runTurn: () => ReturnType<ChatService['chat']>,
  ): Promise<void> {
    try {
      const turn = await runTurn();
      await this.streamer.deliverTurn(botToken, chatId, statusMsgId, turn);
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : String(error);
      await this.telegramApi.editMessageText(botToken, chatId, statusMsgId, `❌ Lỗi: ${errMsg}`);
    }
  }
}
