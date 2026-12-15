import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { ATTACHMENT_CONSTANTS } from '@agent/core/constants';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { DiskStorageService } from './disk-storage.service';

describe('DiskStorageService', () => {
  let service: DiskStorageService;
  let testDir: string;

  beforeEach(() => {
    testDir = path.join(os.tmpdir(), `disk-storage-test-${Date.now()}`);
    process.env.LOCAL_STORAGE_DIR = testDir;
    service = new DiskStorageService();
  });

  afterEach(async () => {
    delete process.env.LOCAL_STORAGE_DIR;
    if (fs.existsSync(testDir)) {
      await fs.promises.rm(testDir, { recursive: true, force: true });
    }
  });

  it('sinh presigned upload URL chuẩn theo cấu trúc folder/uuid.ext', async () => {
    const result = await service.createPresignedUploadUrl({
      filename: 'invoice.pdf',
      contentType: 'application/pdf',
      folder: 'docs',
    });

    expect(result.uploadUrl).toContain('/api/storage/local/docs/');
    expect(result.publicUrl).toContain('/api/storage/local/docs/');
    expect(result.key).toMatch(/^docs\/[0-9a-f-]+\.pdf$/);
    expect(result.expiresInSeconds).toBe(900);
  });

  it('stream dữ liệu trực tiếp vào file vật lý và đọc lại đúng nội dung', async () => {
    const binaryData = Buffer.from('test-binary-stream-payload');
    const asyncIterable = {
      async *[Symbol.asyncIterator]() {
        yield binaryData;
      },
    };

    const saveResult = await service.saveStream('attachments/image.png', asyncIterable, 'image/png');
    expect(saveResult.status).toBe('success');
    expect(saveResult.key).toBe('attachments/image.png');

    // Xác nhận file thực tế đã được ghi xuống ổ đĩa
    const actualFilePath = path.join(testDir, 'attachments', 'image.png');
    expect(fs.existsSync(actualFilePath)).toBe(true);

    const file = await service.getFile('attachments/image.png');
    expect(file.contentType).toBe('image/png');
    expect(file.buffer.equals(binaryData)).toBe(true);
  });

  it('ném NotFoundException khi file không tồn tại', async () => {
    await expect(service.getFile('attachments/not-found.png')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('chặn tấn công Path Traversal bằng BadRequestException', async () => {
    await expect(
      service.getFile('../../secret.env'),
    ).rejects.toThrow(BadRequestException);
  });

  it('phục vụ đúng MIME type cho file .csv và .xlsx từ ATTACHMENT_CONSTANTS', async () => {
    const csvStream = {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from('id,total\n1,100\n');
      },
    };
    await service.saveStream('attachments/orders.csv', csvStream, 'text/csv');
    const csvFile = await service.getFile('attachments/orders.csv');
    expect(csvFile.contentType).toBe('text/csv');

    const xlsxStream = {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from([0x50, 0x4b, 0x03, 0x04]);
      },
    };
    await service.saveStream(
      'attachments/ledger.xlsx',
      xlsxStream,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    const xlsxFile = await service.getFile('attachments/ledger.xlsx');
    expect(xlsxFile.contentType).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
  });

  it('ký và xác thực HMAC token hợp lệ, chặn token sai hoặc đã hết hạn bằng ForbiddenException', async () => {
    process.env.LOCAL_STORAGE_SIGNING_SECRET = 'test-hmac-secret-key';
    const signedService = new DiskStorageService();
    try {
      const presigned = await signedService.createPresignedUploadUrl({
        filename: 'report.csv',
        contentType: 'text/csv',
        folder: 'attachments',
        expiresInSeconds: 600,
      });

      const parsedUrl = new URL(presigned.uploadUrl);
      const token = parsedUrl.searchParams.get('token') ?? undefined;
      const expires = parsedUrl.searchParams.get('expires') ?? undefined;
      expect(token).toBeDefined();
      expect(expires).toBeDefined();

      expect(() =>
        signedService.verifySignedAccess(presigned.key, token, expires),
      ).not.toThrow();

      expect(() =>
        signedService.verifySignedAccess(presigned.key, 'forged-token', expires),
      ).toThrow(ForbiddenException);

      const expiredMs = String(Date.now() - 1000);
      expect(() =>
        signedService.verifySignedAccess(presigned.key, token, expiredMs),
      ).toThrow(ForbiddenException);
    } finally {
      delete process.env.LOCAL_STORAGE_SIGNING_SECRET;
    }
  });

  it('ngắt stream vượt 10MB bằng PayloadTooLargeException và xóa file tạm ghi dở', async () => {
    const oversizedChunk = Buffer.alloc(ATTACHMENT_CONSTANTS.MAX_FILE_BYTES + 128);
    const oversizedStream = {
      async *[Symbol.asyncIterator]() {
        yield oversizedChunk;
      },
    };

    await expect(
      service.saveStream('attachments/too-big.csv', oversizedStream, 'text/csv'),
    ).rejects.toThrow(PayloadTooLargeException);

    const partialPath = path.join(testDir, 'attachments', 'too-big.csv');
    expect(fs.existsSync(partialPath)).toBe(false);
  });

  it('cleanExpiredFiles chỉ xóa file quá hạn TTL và giữ file mới', async () => {
    const okStream = {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from('ok');
      },
    };
    await service.saveStream('attachments/old.csv', okStream, 'text/csv');
    await service.saveStream('attachments/fresh.csv', okStream, 'text/csv');

    const oldPath = path.join(testDir, 'attachments', 'old.csv');
    const freshPath = path.join(testDir, 'attachments', 'fresh.csv');
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000);
    fs.utimesSync(oldPath, threeHoursAgo, threeHoursAgo);

    const removedCount = await service.cleanExpiredFiles(60 * 60 * 1000);
    expect(removedCount).toBe(1);
    expect(fs.existsSync(oldPath)).toBe(false);
    expect(fs.existsSync(freshPath)).toBe(true);
  });
});
