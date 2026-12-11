import { Injectable } from '@nestjs/common';
import {
  buildTelegramApprovalPromptView,
  splitTelegramMessage,
} from '../../../common/text/telegram-message.util';
import { collectTurnStreamState } from '../../../common/text/turn-stream-collector.util';
import type {
  TelegramPendingApproval,
  TelegramStreamApprovalPayload,
  TelegramStreamDeliveryResult,
  TelegramStreamState,
  TurnStream,
} from '../../../contracts';
import { TelegramBotApiClient } from '../../../infrastructure/channels/telegram/telegram-bot-api.client';

const STREAM_EDIT_INTERVAL_MS = 450;
const APPROVAL_TTL_MS = 15 * 60 * 1000;

/**
 * Đọc `TurnStream` từ `ChatService`, cập nhật preview theo nhịp throttle,
 * lưu pending approval dùng chung cho cả chat reactive lẫn cron/headless,
 * và xuất kết quả cuối (text, error hoặc HITL inline keyboard) lên Telegram.
 */
@Injectable()
export class TelegramTurnStreamer {
  private readonly pendingApprovals = new Map<string, TelegramPendingApproval>();

  constructor(private readonly telegramApi: TelegramBotApiClient) {}

  consumePendingApproval(
    token: string,
    chatId: number,
  ): TelegramPendingApproval | undefined {
    this.pruneExpiredApprovals();
    const pending = this.pendingApprovals.get(token);
    if (!pending || pending.chatId !== chatId || pending.expiresAt <= Date.now()) {
      return undefined;
    }
    this.pendingApprovals.delete(token);
    return pending;
  }

  peekPendingApproval(token: string): TelegramPendingApproval | undefined {
    this.pruneExpiredApprovals();
    return this.pendingApprovals.get(token);
  }

  async deliverTurn(
    botToken: string,
    chatId: number,
    messageId: number,
    turn: TurnStream,
  ): Promise<TelegramStreamDeliveryResult> {
    const state = await collectTurnStreamState(turn, async (preview, current) => {
      await this.maybeEditProgress(botToken, chatId, messageId, current, preview);
    });

    if (state.approval) {
      return this.publishApprovalPrompt(
        botToken,
        chatId,
        messageId,
        turn.sessionId,
        state.approval,
      );
    }

    if (state.errorText) {
      await this.telegramApi.editMessageText(
        botToken,
        chatId,
        messageId,
        `❌ ${state.errorText}`,
      );
      return { errorText: state.errorText };
    }

    const finalText = (state.finalReplyText || state.accumulatedText).trim();
    await this.publishFinalText(botToken, chatId, messageId, finalText);
    return { finalText };
  }

  private async maybeEditProgress(
    botToken: string,
    chatId: number,
    messageId: number,
    state: TelegramStreamState,
    previewText: string,
  ): Promise<void> {
    const now = Date.now();
    if (now - state.lastEditAt < STREAM_EDIT_INTERVAL_MS) return;
    state.lastEditAt = now;
    await this.telegramApi.editMessageText(botToken, chatId, messageId, previewText);
  }

  private async publishFinalText(
    botToken: string,
    chatId: number,
    messageId: number,
    finalText: string,
  ): Promise<void> {
    if (!finalText) {
      await this.telegramApi.editMessageText(
        botToken,
        chatId,
        messageId,
        '✅ Đã hoàn tất xử lý.',
      );
      return;
    }

    const parts = splitTelegramMessage(finalText);
    await this.telegramApi.editMessageText(botToken, chatId, messageId, parts[0]);
    for (let i = 1; i < parts.length; i += 1) {
      await this.telegramApi.sendMessage(botToken, chatId, parts[i]);
    }
  }

  private async publishApprovalPrompt(
    botToken: string,
    chatId: number,
    messageId: number,
    sessionId: string,
    approval: TelegramStreamApprovalPayload,
  ): Promise<TelegramStreamDeliveryResult> {
    const { token, view } = buildTelegramApprovalPromptView(approval);
    await this.telegramApi.editMessageText(
      botToken,
      chatId,
      messageId,
      `${view.header}\n\n${view.summary}`,
      view.keyboard,
    );

    const pendingApproval: TelegramPendingApproval = {
      chatId,
      sessionId,
      messageId: view.targetMessageId,
      expiresAt: Date.now() + APPROVAL_TTL_MS,
      candidates: view.candidates,
    };
    this.pruneExpiredApprovals();
    this.pendingApprovals.set(token, pendingApproval);

    return {
      approvalToken: token,
      pendingApproval,
      approvalKind: approval.kind,
    };
  }

  private pruneExpiredApprovals(): void {
    const now = Date.now();
    for (const [key, item] of this.pendingApprovals.entries()) {
      if (item.expiresAt <= now) {
        this.pendingApprovals.delete(key);
      }
    }
  }
}
