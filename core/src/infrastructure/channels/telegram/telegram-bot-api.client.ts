import { Inject, Injectable } from '@nestjs/common';
import { truncateTelegramText } from '../../../common/text/telegram-message.util';
import type {
  TelegramDownloadedFile,
  TelegramInlineKeyboardButton,
  TelegramUpdate,
} from '../../../contracts/channels/telegram.interface';
import {
  EXTERNAL_HTTP_CLIENT,
  ExternalHttpError,
  type IExternalHttpClient,
} from '../../../contracts/http/external-http-client.interface';

const TELEGRAM_API_ORIGIN = 'https://api.telegram.org';
const LONG_POLL_HTTP_SLACK_MS = 10_000;

interface TelegramApiEnvelope<T> {
  ok: boolean;
  result?: T;
  description?: string;
}

/**
 * Gateway gọi Telegram Bot API qua IExternalHttpClient dùng chung của hệ thống.
 */
@Injectable()
export class TelegramBotApiClient {
  constructor(
    @Inject(EXTERNAL_HTTP_CLIENT)
    private readonly httpClient: IExternalHttpClient,
  ) {}

  async getUpdates(
    botToken: string,
    offset: number,
    timeoutSec = 25,
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]> {
    return this.invokeMethod<TelegramUpdate[]>(
      botToken,
      'getUpdates',
      {
        offset,
        timeout: timeoutSec,
        allowed_updates: ['message', 'callback_query'],
      },
      timeoutSec * 1000 + LONG_POLL_HTTP_SLACK_MS,
      signal,
    );
  }

  async sendMessage(
    botToken: string,
    chatId: number,
    text: string,
    inlineKeyboard?: TelegramInlineKeyboardButton[][],
  ): Promise<{ message_id: number }> {
    const body: Record<string, unknown> = {
      chat_id: chatId,
      text: truncateTelegramText(text),
      disable_web_page_preview: true,
    };
    if (inlineKeyboard && inlineKeyboard.length > 0) {
      body.reply_markup = { inline_keyboard: inlineKeyboard };
    }
    return this.invokeMethod<{ message_id: number }>(
      botToken,
      'sendMessage',
      body,
    );
  }

  async editMessageText(
    botToken: string,
    chatId: number,
    messageId: number,
    text: string,
    inlineKeyboard?: TelegramInlineKeyboardButton[][],
  ): Promise<void> {
    const body: Record<string, unknown> = {
      chat_id: chatId,
      message_id: messageId,
      text: truncateTelegramText(text),
      disable_web_page_preview: true,
    };
    if (inlineKeyboard !== undefined) {
      body.reply_markup = { inline_keyboard: inlineKeyboard };
    }
    try {
      await this.invokeMethod(botToken, 'editMessageText', body);
    } catch (error: unknown) {
      if (this.isMessageNotModifiedError(error)) return;
      throw error;
    }
  }

  async answerCallbackQuery(
    botToken: string,
    callbackQueryId: string,
    text?: string,
  ): Promise<void> {
    await this.invokeMethod(botToken, 'answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      ...(text ? { text } : {}),
    });
  }

  async downloadFile(
    botToken: string,
    fileId: string,
  ): Promise<TelegramDownloadedFile> {
    const info = await this.invokeMethod<{ file_path?: string }>(
      botToken,
      'getFile',
      { file_id: fileId },
    );
    if (!info.file_path) {
      throw new Error(`Telegram getFile không trả về file_path cho ${fileId}`);
    }
    const buffer = await this.httpClient.requestBuffer({
      url: `${TELEGRAM_API_ORIGIN}/file/bot${botToken}/${info.file_path}`,
      timeoutMs: 30_000,
      retryAttempts: 2,
    });
    return { buffer, filePath: info.file_path };
  }

  private async invokeMethod<T>(
    botToken: string,
    method: string,
    body: Record<string, unknown>,
    timeoutMs = 15_000,
    signal?: AbortSignal,
  ): Promise<T> {
    const res = await this.httpClient.requestJson<TelegramApiEnvelope<T>>({
      url: `${TELEGRAM_API_ORIGIN}/bot${botToken}/${method}`,
      method: 'POST',
      body,
      timeoutMs,
      signal,
    });
    if (!res?.ok) {
      throw new Error(
        `Telegram API ${method} trả về lỗi: ${res?.description ?? 'unknown'}`,
      );
    }
    return res.result as T;
  }

  private isMessageNotModifiedError(error: unknown): boolean {
    if (error instanceof ExternalHttpError) {
      return (error.responseSnippet ?? error.message)
        .toLowerCase()
        .includes('message is not modified');
    }
    return (
      error instanceof Error &&
      error.message.toLowerCase().includes('message is not modified')
    );
  }
}
