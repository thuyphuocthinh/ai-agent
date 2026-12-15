import { ATTACHMENT_CONSTANTS } from '@agent/core/constants';
import type { IArtifactTmpManager } from '../../../contracts/storage/artifact-tmp.interface';
import type { IStorageService } from '../../../contracts/storage/storage.interface';
import * as ssrfReader from '../../../infrastructure/tools/openapi/ssrf-safe-http-reader.util';
import { TurnArtifactStagingService } from './turn-artifact-staging.service';

describe('TurnArtifactStagingService', () => {
  let tmpManager: jest.Mocked<IArtifactTmpManager>;
  let storageService: jest.Mocked<IStorageService>;
  let service: TurnArtifactStagingService;

  beforeEach(() => {
    jest.restoreAllMocks();
    tmpManager = {
      getBaseDir: jest.fn().mockReturnValue('/tmp/artifacts'),
      getTurnDir: jest.fn((turnId: string) => `/tmp/artifacts/${turnId}`),
      saveJsonToFile: jest.fn(),
      readJsonFromFile: jest.fn(),
      saveBinaryFile: jest.fn(async (turnId, filename) => `/tmp/artifacts/${turnId}/${filename}`),
      readRawFile: jest.fn(),
      pinTurnDir: jest.fn().mockResolvedValue(undefined),
      cleanTurnDirIfUnpinned: jest.fn().mockResolvedValue(undefined),
      listTurnFiles: jest.fn().mockResolvedValue([]),
      cleanTurnDir: jest.fn(),
      cleanExpiredDirs: jest.fn(),
    };
    storageService = {
      createPresignedUploadUrl: jest.fn(),
      saveStream: jest.fn(),
      getFile: jest.fn(),
    };
    service = new TurnArtifactStagingService(tmpManager, storageService);
  });

  it('stages local CSV + XLSX files via IStorageService, deduplicates names, and builds [ATTACHED_FILES] block', async () => {
    storageService.getFile
      .mockResolvedValueOnce({
        buffer: Buffer.from('order_id,amount\nDH01,100000\n'),
        contentType: 'text/csv',
      })
      .mockResolvedValueOnce({
        buffer: Buffer.from('order_id,amount\nDH02,200000\n'),
        contentType: 'text/csv',
      })
      .mockResolvedValueOnce({
        buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        contentType: ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION.xlsx!,
      });

    const block = await service.stageAndBuildPromptBlock('turn-101', [
      { url: 'http://localhost:3000/api/storage/local/attachments/orders.csv', name: 'orders.csv' },
      { url: 'http://localhost:3000/api/storage/local/attachments/copy.csv', name: 'orders.csv' },
      { url: 'http://localhost:3000/api/storage/local/attachments/ledger.xlsx', name: 'ledger.xlsx' },
    ]);

    expect(storageService.getFile).toHaveBeenCalledWith('attachments/orders.csv');
    expect(tmpManager.saveBinaryFile).toHaveBeenCalledTimes(3);
    expect(block).toContain(ATTACHMENT_CONSTANTS.PROMPT_SECTION_HEADER);
    expect(block).toContain('turnId=turn-101');
    expect(block).toContain('/tmp/artifacts/turn-101/orders.csv');
    expect(block).toContain('/tmp/artifacts/turn-101/2_orders.csv');
    expect(block).toContain('/tmp/artifacts/turn-101/ledger.xlsx');
    expect(block).toContain('manifestPath=/tmp/artifacts/turn-101/manifest.json');
    expect(block).toContain('Columns: order_id | amount');
    expect(tmpManager.saveJsonToFile).toHaveBeenCalledWith(
      'turn-101',
      ATTACHMENT_CONSTANTS.MANIFEST_FILENAME,
      expect.objectContaining({
        turnId: 'turn-101',
        totalFiles: 3,
      }),
    );
  });

  it('falls back to SSRF-safe reader for remote URLs, enforces max 10 cap and rejects >10MB files', async () => {
    const ssrfSpy = jest
      .spyOn(ssrfReader, 'readUrlSafely')
      .mockResolvedValue(Buffer.from('a,b\n1,2\n'));

    const twelveRefs = Array.from(
      { length: ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN + 2 },
      (_, i) => ({
        url: `https://files.example.com/chunk-${i}.csv`,
        name: `chunk-${i}.csv`,
      }),
    );

    const staged = await service.stageFilesForTurn('turn-102', twelveRefs);
    expect(staged).toHaveLength(ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN);
    expect(ssrfSpy).toHaveBeenCalledTimes(ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN);

    ssrfSpy.mockResolvedValueOnce(Buffer.alloc(ATTACHMENT_CONSTANTS.MAX_FILE_BYTES + 1));
    await expect(
      service.stageFilesForTurn('turn-102', [{ url: 'https://files.example.com/huge.xlsx', name: 'huge.xlsx' }]),
    ).rejects.toThrow(/10MB/);
  });

  it('rejects batch exceeding 50MB total even when every individual file is <= 10MB', async () => {
    const nineMb = Buffer.alloc(9 * 1024 * 1024);
    storageService.getFile.mockResolvedValue({
      buffer: nineMb,
      contentType: 'text/csv',
    });

    const sixRefs = Array.from({ length: 6 }, (_, i) => ({
      url: `http://localhost:3000/api/storage/local/attachments/chunk-${i}.csv`,
      name: `chunk-${i}.csv`,
    }));

    await expect(service.stageFilesForTurn('turn-103', sixRefs)).rejects.toThrow(/50MB/);
    expect(tmpManager.saveBinaryFile).not.toHaveBeenCalled();
  });

  it('strips signed query parameters when resolving /api/storage/local/ keys and bounds staging concurrency to 2', async () => {
    let activeFetches = 0;
    let maxObservedConcurrency = 0;

    storageService.getFile.mockImplementation(async (key: string) => {
      activeFetches += 1;
      maxObservedConcurrency = Math.max(maxObservedConcurrency, activeFetches);
      await new Promise((r) => setTimeout(r, 15));
      activeFetches -= 1;
      return {
        buffer: Buffer.from(`col\n${key}\n`),
        contentType: 'text/csv',
      };
    });

    const signedRefs = Array.from({ length: 6 }, (_, i) => ({
      url: `http://localhost:3000/api/storage/local/attachments/file-${i}.csv?expires=9999999999999&token=sig${i}`,
      name: `file-${i}.csv`,
    }));

    const staged = await service.stageFilesForTurn('turn-bounded-2', signedRefs);
    expect(staged).toHaveLength(6);
    expect(maxObservedConcurrency).toBeLessThanOrEqual(2);
    expect(storageService.getFile).toHaveBeenCalledWith('attachments/file-0.csv');
    expect(storageService.getFile).toHaveBeenCalledWith('attachments/file-5.csv');
  });
});
