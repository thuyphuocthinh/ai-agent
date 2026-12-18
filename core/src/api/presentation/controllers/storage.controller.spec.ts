import { ForbiddenException } from '@nestjs/common';
import { StorageController } from './storage.controller';
import { IStorageService } from '../../../contracts';
import { BYPASS_TRANSFORM_KEY } from '../decorators/bypass-transform.decorator';
import type { IncomingMessage, ServerResponse } from 'http';

describe('StorageController', () => {
  let controller: StorageController;
  let mockStorageService: jest.Mocked<IStorageService>;

  beforeEach(() => {
    mockStorageService = {
      createPresignedUploadUrl: jest.fn().mockResolvedValue({
        uploadUrl: 'https://storage.example.com/upload/photo.png',
        publicUrl: 'https://storage.example.com/photo.png',
        key: 'attachments/photo.png',
        expiresInSeconds: 900,
      }),
      saveStream: jest.fn().mockResolvedValue({
        status: 'success',
        key: 'attachments/local-test.png',
      }),
      getFile: jest.fn().mockResolvedValue({
        buffer: Buffer.from('fake-image-bytes'),
        contentType: 'image/png',
      }),
    };

    controller = new StorageController(mockStorageService);
  });

  it('gọi storageService.createPresignedUploadUrl với DTO hợp lệ', async () => {
    const dto = {
      filename: 'photo.png',
      contentType: 'image/png',
      expiresInSeconds: 600,
    };

    const result = await controller.createPresignedUrl(dto);

    expect(mockStorageService.createPresignedUploadUrl).toHaveBeenCalledWith(dto);
    expect(result.uploadUrl).toBe('https://storage.example.com/upload/photo.png');
    expect(result.publicUrl).toBe('https://storage.example.com/photo.png');
  });

  it('ủy quyền lưu stream cho storageService.saveStream với params chuẩn', async () => {
    const mockPutReq = {} as unknown as IncomingMessage;

    const putResult = await controller.uploadLocalFile(
      'attachments',
      'local-test.png',
      'image/png',
      mockPutReq,
    );

    expect(mockStorageService.saveStream).toHaveBeenCalledWith(
      'attachments/local-test.png',
      mockPutReq,
      'image/png',
    );
    expect(putResult.status).toBe('success');
    expect(putResult.key).toBe('attachments/local-test.png');
  });

  it('ủy quyền đọc file cho storageService.getFile và trả về StreamableFile', async () => {
    const mockRes = {
      setHeader: jest.fn(),
    } as unknown as ServerResponse;

    const streamable = await controller.getLocalFile('attachments', 'local-test.png', mockRes);

    expect(mockStorageService.getFile).toHaveBeenCalledWith('attachments/local-test.png');
    expect(mockRes.setHeader).toHaveBeenCalledWith('Content-Type', 'image/png');
    expect(streamable.getStream()).toBeDefined();
  });

  it('phải gắn decorator @BypassTransform() trên getLocalFile để tránh bị bọc JSON', () => {
    const isBypass = Reflect.getMetadata(BYPASS_TRANSFORM_KEY, controller.getLocalFile);
    expect(isBypass).toBe(true);
  });

  it('ủy quyền createPresignedUrl và upload/get cho file .csv', async () => {
    const dto = { filename: 'orders.csv', contentType: 'text/csv' };
    await controller.createPresignedUrl(dto);
    expect(mockStorageService.createPresignedUploadUrl).toHaveBeenCalledWith(dto);

    const mockRes = { setHeader: jest.fn() } as unknown as ServerResponse;
    mockStorageService.getFile.mockResolvedValueOnce({
      buffer: Buffer.from('a,b\n1,2\n'),
      contentType: 'text/csv',
    });
    await controller.getLocalFile('attachments', 'orders.csv', mockRes);
    expect(mockRes.setHeader).toHaveBeenCalledWith('Content-Type', 'text/csv');
  });

  it('kiểm tra verifySignedAccess trên PUT và GET khi storageService cung cấp cơ chế xác thực chữ ký', async () => {
    const verifySignedAccess = jest
      .fn()
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new ForbiddenException('Chữ ký truy cập storage không hợp lệ.');
      });
    mockStorageService.verifySignedAccess = verifySignedAccess;

    const mockPutReq = {} as unknown as IncomingMessage;
    await controller.uploadLocalFile(
      'attachments',
      'signed.csv',
      'text/csv',
      mockPutReq,
      'valid-sig',
      '9999999999999',
    );
    expect(verifySignedAccess).toHaveBeenCalledWith(
      'attachments/signed.csv',
      'valid-sig',
      '9999999999999',
    );

    const mockRes = { setHeader: jest.fn() } as unknown as ServerResponse;
    await expect(
      controller.getLocalFile(
        'attachments',
        'signed.csv',
        mockRes,
        'bad-sig',
        '9999999999999',
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(mockStorageService.getFile).not.toHaveBeenCalled();
  });

  describe('turn artifact download endpoints', () => {
    it('liệt kê chỉ các file kết quả đầu ra hợp lệ của turn', async () => {
      const mockTmpManager = {
        listTurnFiles: jest.fn().mockResolvedValue([
          '5a081dfe-2b25-44b6-be53-dca2ef7f09a5.csv',
          'error_rows.csv',
          'manifest.json',
          'run_transform.py',
          'transformed_matrix.json',
        ]),
      };
      const controllerWithTmp = new StorageController(
        mockStorageService,
        mockTmpManager as never,
      );

      const listed = await controllerWithTmp.listTurnArtifacts('turn-123');
      expect(listed.turnId).toBe('turn-123');
      expect(listed.files).toEqual([
        {
          filename: 'error_rows.csv',
          contentType: 'text/csv; charset=utf-8',
          downloadUrl: '/api/storage/artifacts/turn-123/error_rows.csv',
        },
        {
          filename: 'transformed_matrix.json',
          contentType: 'application/json; charset=utf-8',
          downloadUrl: '/api/storage/artifacts/turn-123/transformed_matrix.json',
        },
      ]);
    });

    it('tải trực tiếp error_rows.csv kèm header bảo mật và @BypassTransform()', async () => {
      const mockTmpManager = {
        readRawFile: jest.fn().mockResolvedValue(Buffer.from('source_file,err\na.csv,neg\n')),
      };
      const controllerWithTmp = new StorageController(
        mockStorageService,
        mockTmpManager as never,
      );
      const isBypass = Reflect.getMetadata(
        BYPASS_TRANSFORM_KEY,
        controllerWithTmp.downloadTurnArtifact,
      );
      expect(isBypass).toBe(true);

      const mockRes = { setHeader: jest.fn() } as unknown as ServerResponse;
      const streamable = await controllerWithTmp.downloadTurnArtifact(
        'turn-abc',
        'error_rows.csv',
        mockRes,
      );
      expect(mockTmpManager.readRawFile).toHaveBeenCalledWith('turn-abc', 'error_rows.csv');
      expect(mockRes.setHeader).toHaveBeenCalledWith('Content-Type', 'text/csv; charset=utf-8');
      expect(mockRes.setHeader).toHaveBeenCalledWith(
        'Content-Disposition',
        'attachment; filename="error_rows.csv"',
      );
      expect(mockRes.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
      expect(mockRes.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
      expect(streamable.getStream()).toBeDefined();
    });

    it('chặn tên tệp nội bộ hoặc path traversal và trả 404 nếu tệp không tồn tại', async () => {
      const mockTmpManager = {
        readRawFile: jest.fn().mockRejectedValue(new Error('File không tồn tại')),
      };
      const controllerWithTmp = new StorageController(
        mockStorageService,
        mockTmpManager as never,
      );
      const mockRes = { setHeader: jest.fn() } as unknown as ServerResponse;

      await expect(
        controllerWithTmp.downloadTurnArtifact('turn-abc', 'manifest.json', mockRes),
      ).rejects.toThrow('Tên tệp artifact không hợp lệ');
      await expect(
        controllerWithTmp.downloadTurnArtifact('turn-abc', '../secret.csv', mockRes),
      ).rejects.toThrow('Tên tệp artifact không hợp lệ');
      await expect(
        controllerWithTmp.downloadTurnArtifact('turn-abc', 'error_rows.csv', mockRes),
      ).rejects.toThrow('Không tìm thấy tệp');
    });
  });
});
