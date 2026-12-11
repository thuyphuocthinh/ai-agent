import { Readable } from 'stream';
import { Inject, Injectable } from '@nestjs/common';
import { ATTACHMENT_CONSTANTS } from '@agent/core/constants';
import {
  inferAttachmentExtension,
  sanitizeAttachmentFilename,
} from '../../../common/text/attachment-file.util';
import {
  STORAGE_SERVICE,
  type IStorageService,
  type TelegramMessage,
  type TelegramStagedAttachments,
} from '../../../contracts';
import { TelegramBotApiClient } from '../../../infrastructure/channels/telegram/telegram-bot-api.client';

const ATTACHMENT_BUCKETS = [
  {
    bucket: 'images' as const,
    mimeMap: ATTACHMENT_CONSTANTS.IMAGE_MIME_BY_EXTENSION,
  },
  {
    bucket: 'files' as const,
    mimeMap: ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION,
  },
] as const;

/**
 * Chịu trách nhiệm tải ảnh/tài liệu từ Telegram và lưu vào Storage dùng chung của Core.
 */
@Injectable()
export class TelegramAttachmentService {
  constructor(
    @Inject(STORAGE_SERVICE)
    private readonly storageService: IStorageService,
    private readonly telegramApi: TelegramBotApiClient,
  ) {}

  async stageMessageAttachments(
    botToken: string,
    msg: TelegramMessage,
  ): Promise<TelegramStagedAttachments> {
    const result: TelegramStagedAttachments = { images: [], files: [] };

    if (msg.photo?.length) {
      const largest = msg.photo[msg.photo.length - 1];
      const url = await this.storePhoto(botToken, largest.file_id);
      result.images.push(url);
    }

    if (msg.document) {
      const stored = await this.storeDocument(
        botToken,
        msg.document.file_id,
        msg.document.file_name || 'telegram_attachment',
        msg.document.mime_type,
      );
      if ('unsupportedError' in stored) {
        return { ...result, unsupportedError: stored.unsupportedError };
      }
      result[stored.bucket].push(stored.url);
    }

    return result;
  }

  private async storePhoto(botToken: string, fileId: string): Promise<string> {
    const downloaded = await this.telegramApi.downloadFile(botToken, fileId);
    const ext = inferAttachmentExtension(
      { url: downloaded.filePath },
      ATTACHMENT_CONSTANTS.IMAGE_MIME_BY_EXTENSION,
    );
    const safeExt =
      ext in ATTACHMENT_CONSTANTS.IMAGE_MIME_BY_EXTENSION ? ext : 'jpg';
    const contentType = ATTACHMENT_CONSTANTS.IMAGE_MIME_BY_EXTENSION[safeExt];
    return this.saveToStorage(
      `telegram_photo.${safeExt}`,
      contentType,
      downloaded.buffer,
    );
  }

  private async storeDocument(
    botToken: string,
    fileId: string,
    rawName: string,
    mimeType?: string,
  ): Promise<
    { bucket: 'images' | 'files'; url: string } | { unsupportedError: string }
  > {
    for (const spec of ATTACHMENT_BUCKETS) {
      const ext = inferAttachmentExtension(
        { url: rawName, name: rawName, mimeType },
        spec.mimeMap,
        mimeType,
      );
      if (!(ext in spec.mimeMap)) continue;

      const downloaded = await this.telegramApi.downloadFile(botToken, fileId);
      const safeName = sanitizeAttachmentFilename(rawName, ext);
      const url = await this.saveToStorage(
        safeName,
        spec.mimeMap[ext],
        downloaded.buffer,
      );
      return { bucket: spec.bucket, url };
    }

    return {
      unsupportedError: `Định dạng tệp "${rawName}" chưa hỗ trợ. Chỉ nhận ảnh (.jpg/.png/.webp/.gif) hoặc dữ liệu (.csv/.tsv/.xls/.xlsx).`,
    };
  }

  private async saveToStorage(
    filename: string,
    contentType: string,
    buffer: Buffer,
  ): Promise<string> {
    const presigned = await this.storageService.createPresignedUploadUrl({
      filename,
      contentType,
    });
    await this.storageService.saveStream(
      presigned.key,
      Readable.from([buffer]),
      contentType,
    );
    return presigned.publicUrl;
  }
}
