import * as crypto from 'node:crypto';
import * as zlib from 'node:zlib';
import { ATTACHMENT_CONSTANTS } from '@agent/core/constants';
import type { IArtifactTmpManager } from '../../../contracts/storage/artifact-tmp.interface';
import type { IStorageService } from '../../../contracts/storage/storage.interface';
import type { ITabularProfiler } from '../../../contracts/storage/tabular-profiler.interface';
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

  it('writes omittedFileCount warning to manifest and prompt block when exceeding 10 files', async () => {
    storageService.getFile.mockResolvedValue({
      buffer: Buffer.from('id,val\n1,ok\n'),
      contentType: 'text/csv',
    });

    const twelveRefs = Array.from({ length: 12 }, (_, idx) => ({
      url: `http://localhost:3000/api/storage/local/attachments/f-${idx}.csv`,
      name: `f-${idx}.csv`,
    }));

    const promptBlock = await service.stageAndBuildPromptBlock(
      'turn-overflow-1',
      twelveRefs,
    );

    expect(promptBlock).toContain('Warning: Đã bỏ qua 2 file vượt giới hạn 10 file/lượt.');
    expect(tmpManager.saveJsonToFile).toHaveBeenCalledWith(
      'turn-overflow-1',
      ATTACHMENT_CONSTANTS.MANIFEST_FILENAME,
      expect.objectContaining({
        totalFiles: 10,
        omittedFileCount: 2,
      }),
    );
  });

  it('uses ITabularProfiler for tabular files, skips non-tabular files, and falls back to TS profiler on null', async () => {
    const mockProfiler: jest.Mocked<ITabularProfiler> = {
      profileFile: jest
        .fn()
        .mockResolvedValueOnce({
          format: 'xls',
          sheetNames: ['Ledger'],
          columns: ['code', 'total'],
          rowCount: 42,
          sampleRows: [['A01', '9000']],
        })
        .mockResolvedValueOnce(null),
    };
    const stagedService = new TurnArtifactStagingService(
      tmpManager,
      storageService,
      mockProfiler,
    );
    storageService.getFile
      .mockResolvedValueOnce({
        buffer: Buffer.from('fake-xls-binary'),
        contentType: 'application/vnd.ms-excel',
      })
      .mockResolvedValueOnce({
        buffer: Buffer.from('colA,colB\n1,2\n'),
        contentType: 'text/csv',
      })
      .mockResolvedValueOnce({
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        contentType: 'image/png',
      });

    const staged = await stagedService.stageFilesForTurn('turn-sidecar-1', [
      { url: 'http://localhost:3000/api/storage/local/attachments/old.xls', name: 'old.xls' },
      { url: 'http://localhost:3000/api/storage/local/attachments/fallback.csv', name: 'fallback.csv' },
      { url: 'http://localhost:3000/api/storage/local/attachments/photo.png', name: 'photo.png' },
    ]);

    expect(mockProfiler.profileFile).toHaveBeenCalledTimes(2);
    expect(staged[0].schema?.format).toBe('xls');
    expect(staged[0].schema?.columns).toEqual(['code', 'total']);
    expect(staged[1].schema?.columns).toEqual(['colA', 'colB']);
    expect(staged[2].schema).toBeUndefined();
  });

  it('auto-extracts .zip attachments, stages inner .jsonl/.xml/.csv files, and reports archive warning in [ATTACHED_FILES]', async () => {
    const zipBuf = buildTestDeflateZip({
      '__MACOSX/._skip.csv': Buffer.from('junk'),
      'bad/../../escape.csv': Buffer.from('x,y\n1,2\n'),
      'sub/orders.csv': Buffer.from('id,amount\n1,100\n'),
      'sub/events.jsonl': Buffer.from('{"mst":"0312345678","total":50}\n'),
      'sub/einvoice.xml': Buffer.from('<HDon><DLHDon><TTChung><SHDon>001</SHDon></TTChung></DLHDon></HDon>'),
      'sub/statement.pdf': Buffer.from('%PDF-1.4\n'),
    });
    storageService.getFile.mockResolvedValueOnce({
      buffer: zipBuf,
      contentType: 'application/zip',
    });

    const block = await service.stageAndBuildPromptBlock('turn-zip-1', [
      { url: 'http://localhost:3000/api/storage/local/attachments/bundle.zip', name: 'bundle.zip' },
    ]);

    expect(tmpManager.saveBinaryFile).toHaveBeenCalledTimes(4);
    expect(block).toContain('/tmp/artifacts/turn-zip-1/orders.csv');
    expect(block).toContain('/tmp/artifacts/turn-zip-1/events.jsonl');
    expect(block).toContain('/tmp/artifacts/turn-zip-1/einvoice.xml');
    expect(block).toContain('/tmp/artifacts/turn-zip-1/statement.pdf');
    expect(block).toContain('bundle.zip');
  });

  it('rejects .zip archive whose extracted payload exceeds 50MB turn limit', async () => {
    const nineMb = buildPartiallyCompressiblePayload(9 * 1024 * 1024);
    const bigZip = buildTestDeflateZip({
      'p1.csv': nineMb,
      'p2.csv': nineMb,
      'p3.csv': nineMb,
      'p4.csv': nineMb,
      'p5.csv': nineMb,
      'p6.csv': nineMb,
    });
    storageService.getFile.mockResolvedValueOnce({
      buffer: bigZip,
      contentType: 'application/zip',
    });

    await expect(
      service.stageFilesForTurn('turn-zip-bomb', [
        { url: 'http://localhost:3000/api/storage/local/attachments/big.zip', name: 'big.zip' },
      ]),
    ).rejects.toThrow(/50MB/);
  }, 15_000);
});

function buildPartiallyCompressiblePayload(totalBytes: number): Buffer {
  const buf = Buffer.alloc(totalBytes, 0x30);
  crypto.randomBytes(Math.min(200_000, totalBytes)).copy(buf, 0);
  return buf;
}

function buildTestDeflateZip(entries: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = [];
  const cds: Buffer[] = [];
  let offset = 0;
  const names = Object.keys(entries);

  for (const name of names) {
    const raw = entries[name]!;
    const comp = zlib.deflateRawSync(raw);
    const nameBuf = Buffer.from(name, 'utf8');

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    locals.push(local, comp);
    cds.push(cd);
    offset += local.length + comp.length;
  }

  const cdBuf = Buffer.concat(cds);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(names.length, 8);
  eocd.writeUInt16LE(names.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}
