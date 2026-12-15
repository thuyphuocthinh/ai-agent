import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { pipeline } from 'stream/promises';
import { Readable } from 'stream';
import {
  ATTACHMENT_CONSTANTS,
  ORCHESTRATION_CONSTANTS,
} from '@agent/core/constants';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  IStorageService,
  PresignedUrlOptions,
  PresignedUrlResult,
  IStoredBinaryFile,
} from '../../contracts/storage/storage.interface';
import {
  createByteLimitTransform,
  removeExpiredFilesRecursively,
  signStorageAccessToken,
  verifyStorageAccessToken,
} from './utils/disk-storage-security.util';

/**
 * Tra cứu MIME type từ đuôi mở rộng phổ biến
 */
const COMMON_MIME_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  json: 'application/json',
  txt: 'text/plain',
  ...ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION,
};

@Injectable()
export class DiskStorageService implements IStorageService {
  private readonly logger = new Logger(DiskStorageService.name);
  private readonly baseDir: string;
  private readonly signingSecret: string;

  constructor() {
    this.baseDir = path.resolve(
      process.env.LOCAL_STORAGE_DIR ?? path.join(process.cwd(), 'data', 'storage'),
    );
    this.signingSecret =
      process.env.LOCAL_STORAGE_SIGNING_SECRET ||
      crypto.randomBytes(32).toString('hex');
    this.ensureDirectoryExists(this.baseDir);
  }

  async createPresignedUploadUrl(options: PresignedUrlOptions): Promise<PresignedUrlResult> {
    const ext = this.extractExtension(options.filename);
    const folder = options.folder ?? 'attachments';
    const key = `${folder}/${crypto.randomUUID()}.${ext}`;
    const expiresInSeconds = options.expiresInSeconds ?? 900;
    const expiresAtMs = Date.now() + expiresInSeconds * 1000;
    const token = signStorageAccessToken(key, expiresAtMs, this.signingSecret);

    const port = process.env.PORT ?? '3000';
    const host = process.env.APP_HOST ?? `http://localhost:${port}`;
    const localUrl = `${host}/api/storage/local/${key}?expires=${expiresAtMs}&token=${token}`;

    return {
      uploadUrl: localUrl,
      publicUrl: localUrl,
      key,
      expiresInSeconds,
    };
  }

  verifySignedAccess(key: string, token?: string, expires?: string): void {
    const result = verifyStorageAccessToken(
      key,
      token,
      expires,
      this.signingSecret,
    );
    if (!result.valid) {
      throw new ForbiddenException(result.reason);
    }
  }

  async saveStream(
    key: string,
    stream: AsyncIterable<Buffer | string>,
    contentType: string,
  ): Promise<{ status: string; key: string }> {
    const targetPath = this.resolveSafePath(key);
    this.ensureDirectoryExists(path.dirname(targetPath));

    const readable = Readable.from(stream);
    const byteLimiter = createByteLimitTransform(
      ATTACHMENT_CONSTANTS.MAX_FILE_BYTES,
    );
    const writeStream = fs.createWriteStream(targetPath);

    try {
      await pipeline(readable, byteLimiter, writeStream);
      this.logger.debug(`Đã lưu file thành công: ${key} -> ${targetPath}`);
      return { status: 'success', key };
    } catch (error) {
      await fs.promises.rm(targetPath, { force: true }).catch(() => undefined);
      this.logger.error(`Lỗi khi ghi file ${key}: ${(error as Error).message}`);
      throw error;
    }
  }

  async getFile(key: string): Promise<IStoredBinaryFile> {
    const targetPath = this.resolveSafePath(key);

    try {
      await fs.promises.access(targetPath, fs.constants.R_OK);
    } catch {
      throw new NotFoundException(`File không tồn tại: ${key}`);
    }

    const buffer = await fs.promises.readFile(targetPath);
    const ext = this.extractExtension(key);
    const contentType = COMMON_MIME_TYPES[ext] ?? 'application/octet-stream';

    return {
      buffer,
      contentType,
    };
  }

  /**
   * Xác thực và phân giải đường dẫn an toàn, ngăn chặn tấn công Path Traversal
   */
  private resolveSafePath(key: string): string {
    const resolved = path.resolve(this.baseDir, key);
    const relative = path.relative(this.baseDir, resolved);

    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new BadRequestException(`Đường dẫn tệp không hợp lệ: ${key}`);
    }

    return resolved;
  }

  private extractExtension(filename: string): string {
    const ext = path.extname(filename).replace('.', '').toLowerCase();
    return ext || 'png';
  }

  @Cron(CronExpression.EVERY_HOUR, { name: 'cleanup-expired-disk-storage' })
  async cleanExpiredFiles(
    ttlMs: number = ORCHESTRATION_CONSTANTS.DISK_STORAGE_TTL_HOURS * 60 * 60 * 1000,
  ): Promise<number> {
    const cutoffMs = Date.now() - ttlMs;
    const removed = await removeExpiredFilesRecursively(this.baseDir, cutoffMs);
    if (removed > 0) {
      this.logger.log(`Đã dọn ${removed} file hết hạn khỏi disk storage.`);
    }
    return removed;
  }

  private ensureDirectoryExists(dirPath: string): void {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
  }
}
