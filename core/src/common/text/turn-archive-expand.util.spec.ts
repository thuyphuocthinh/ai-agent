import * as zlib from 'node:zlib';
import { ATTACHMENT_CONSTANTS } from '@agent/core/constants';
import {
  expandStagedPlans,
  expandZipBufferToPlans,
} from './turn-archive-expand.util';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: Record<string, Buffer | string>): Buffer {
  const localChunks: Buffer[] = [];
  const cdChunks: Buffer[] = [];
  let offset = 0;
  const names = Object.keys(entries);

  for (const name of names) {
    const val = entries[name]!;
    const rawBuf = Buffer.isBuffer(val) ? val : Buffer.from(val, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const compressedBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(localHeader, 30);

    const cdEntry = Buffer.alloc(46 + nameBuf.length);
    cdEntry.writeUInt32LE(0x02014b50, 0);
    cdEntry.writeUInt16LE(20, 4);
    cdEntry.writeUInt16LE(20, 6);
    cdEntry.writeUInt16LE(8, 10);
    cdEntry.writeUInt32LE(crc, 16);
    cdEntry.writeUInt32LE(compressedBuf.length, 20);
    cdEntry.writeUInt32LE(rawBuf.length, 24);
    cdEntry.writeUInt16LE(nameBuf.length, 28);
    cdEntry.writeUInt32LE(offset, 42);
    nameBuf.copy(cdEntry, 46);

    localChunks.push(localHeader, compressedBuf);
    cdChunks.push(cdEntry);
    offset += localHeader.length + compressedBuf.length;
  }

  const cdBuffer = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(names.length, 8);
  eocd.writeUInt16LE(names.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, cdBuffer, eocd]);
}

describe('turn-archive-expand.util', () => {
  it('extracts supported files, ignores macOS metadata, and skips unsafe or nested entries with warning', async () => {
    const zip = buildZipBuffer({
      '__MACOSX/._orders.csv': 'junk',
      'sub/.DS_Store': 'junk',
      '../../evil.csv': 'a,b\n1,2\n',
      'nested.zip': 'PK',
      'malware.exe': 'MZ',
      'folder/orders.csv': 'id,amt\n1,100\n',
      'folder/invoice.xml': '<HDon></HDon>',
    });
    const used = new Set<string>(['orders.csv']);

    const result = await expandZipBufferToPlans('bundle.zip', zip, used);

    expect(result.plans.map((p) => p.safeFilename)).toEqual([
      '2_orders.csv',
      'invoice.xml',
    ]);
    expect(result.plans[0]!.mimeType).toBe('text/csv');
    expect(result.plans[1]!.mimeType).toBe('application/xml');
    expect(result.skippedCount).toBe(3);
    expect(result.warning).toContain('bundle.zip');
  });

  it('caps extracted entries at MAX_ZIP_ENTRIES (20)', async () => {
    const entries: Record<string, string> = {};
    for (let i = 0; i < ATTACHMENT_CONSTANTS.MAX_ZIP_ENTRIES + 3; i += 1) {
      entries[`item_${i}.csv`] = 'id\n1\n';
    }

    const result = await expandZipBufferToPlans(
      'many.zip',
      buildZipBuffer(entries),
      new Set<string>(),
    );

    expect(result.plans).toHaveLength(ATTACHMENT_CONSTANTS.MAX_ZIP_ENTRIES);
    expect(result.skippedCount).toBe(3);
    expect(result.warning).toContain('20');
  });

  it('rejects high-ratio compressed entry (zip-bomb guard)', async () => {
    const bomb = Buffer.alloc(1024 * 1024, 0x41);
    const zip = buildZipBuffer({ 'bomb.csv': bomb });

    await expect(
      expandZipBufferToPlans('bomb.zip', zip, new Set<string>()),
    ).rejects.toThrow(/ZIP bomb/);
  });

  it('expandStagedPlans keeps normal files and expands archive entries inline', async () => {
    const zip = buildZipBuffer({ 'events.jsonl': '{"id":1}\n' });
    const result = await expandStagedPlans(
      [
        {
          originalName: 'base.csv',
          safeFilename: 'base.csv',
          buffer: Buffer.from('col\n1\n'),
          mimeType: 'text/csv',
        },
        {
          originalName: 'pkg.zip',
          safeFilename: 'pkg.zip',
          buffer: zip,
          mimeType: 'application/zip',
        },
      ],
      new Set<string>(['base.csv', 'pkg.zip']),
    );

    expect(result.plans.map((p) => p.safeFilename)).toEqual([
      'base.csv',
      'events.jsonl',
    ]);
    expect(result.skippedCount).toBe(0);
  });
});
