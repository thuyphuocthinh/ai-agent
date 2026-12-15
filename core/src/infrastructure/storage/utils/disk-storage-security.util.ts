import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Transform, type TransformCallback } from 'stream';
import { PayloadTooLargeException } from '@nestjs/common';
import { constantTimeEqual } from '../../../common/constant-time-equal.util';

export function signStorageAccessToken(
  key: string,
  expiresAtMs: number,
  secret: string,
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${key}:${expiresAtMs}`)
    .digest('hex');
}

export function verifyStorageAccessToken(
  key: string,
  token: string | undefined,
  expires: string | undefined,
  secret: string,
  nowMs: number = Date.now(),
): { valid: boolean; reason?: string } {
  if (!token || !expires) {
    return { valid: false, reason: 'Thiếu chữ ký xác thực truy cập storage.' };
  }
  const expiresAtMs = Number(expires);
  if (!Number.isFinite(expiresAtMs) || nowMs >= expiresAtMs) {
    return { valid: false, reason: 'URL truy cập storage đã hết hạn.' };
  }
  const expected = signStorageAccessToken(key, expiresAtMs, secret);
  if (!constantTimeEqual(expected, token)) {
    return { valid: false, reason: 'Chữ ký truy cập storage không hợp lệ.' };
  }
  return { valid: true };
}

export function createByteLimitTransform(maxBytes: number): Transform {
  let receivedBytes = 0;
  return new Transform({
    transform(
      chunk: Buffer | string,
      _encoding: BufferEncoding,
      callback: TransformCallback,
    ): void {
      const byteLength =
        typeof chunk === 'string'
          ? Buffer.byteLength(chunk)
          : chunk.byteLength;
      receivedBytes += byteLength;
      if (receivedBytes > maxBytes) {
        callback(
          new PayloadTooLargeException(
            `Dung lượng tệp tải lên vượt quá giới hạn ${Math.floor(maxBytes / (1024 * 1024))}MB.`,
          ),
        );
        return;
      }
      callback(null, chunk);
    },
  });
}

export async function removeExpiredFilesRecursively(
  dirPath: string,
  cutoffMs: number,
): Promise<number> {
  if (!fs.existsSync(dirPath)) {
    return 0;
  }
  let removed = 0;
  const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      removed += await removeExpiredFilesRecursively(fullPath, cutoffMs);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const stats = await fs.promises.stat(fullPath);
    if (stats.mtimeMs < cutoffMs) {
      await fs.promises.rm(fullPath, { force: true });
      removed += 1;
    }
  }
  return removed;
}
