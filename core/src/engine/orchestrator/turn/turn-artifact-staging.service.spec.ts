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
    expect(block).toContain('order_id,amount');
  });

  it('falls back to SSRF-safe reader for remote URLs, enforces max 5 cap and rejects >10MB files', async () => {
    const ssrfSpy = jest
      .spyOn(ssrfReader, 'readUrlSafely')
      .mockResolvedValue(Buffer.from('a,b\n1,2\n'));

    const sevenRefs = Array.from({ length: 7 }, (_, i) => ({
      url: `https://files.example.com/chunk-${i}.csv`,
      name: `chunk-${i}.csv`,
    }));

    const staged = await service.stageFilesForTurn('turn-102', sevenRefs);
    expect(staged).toHaveLength(5);
    expect(ssrfSpy).toHaveBeenCalledTimes(5);

    ssrfSpy.mockResolvedValueOnce(Buffer.alloc(ATTACHMENT_CONSTANTS.MAX_FILE_BYTES + 1));
    await expect(
      service.stageFilesForTurn('turn-102', [{ url: 'https://files.example.com/huge.xlsx', name: 'huge.xlsx' }]),
    ).rejects.toThrow(/10MB/);
  });
});
