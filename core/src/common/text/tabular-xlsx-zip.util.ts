import { promisify } from 'node:util';
import * as zlib from 'node:zlib';
import type { ZipEntrySlice } from '../../contracts/storage/tabular-manifest.interface';

const inflateRawAsync = promisify(zlib.inflateRaw);

export const MAX_XLSX_ZIP_ENTRY_BYTES = 4 * 1024 * 1024;
const MAX_ZIP_COMPRESSION_RATIO = 100;
const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CD_SIGNATURE = 0x02014b50;
const ZIP_LOCAL_SIGNATURE = 0x04034b50;
const ZIP_DATA_DESCRIPTOR_SIGNATURE = 0x08074b50;

function trimDataDescriptor(slice: Buffer): Buffer {
  if (
    slice.length >= 16 &&
    slice.readUInt32LE(slice.length - 16) === ZIP_DATA_DESCRIPTOR_SIGNATURE
  ) {
    return slice.subarray(0, slice.length - 16);
  }
  if (slice.length >= 12) {
    return slice.subarray(0, slice.length - 12);
  }
  return slice;
}

function locateZipEntries(
  buf: Buffer,
  matches: (entryName: string) => boolean,
  maxEntryBytes = MAX_XLSX_ZIP_ENTRY_BYTES,
): ZipEntrySlice[] {
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65_557);
  for (let offset = buf.length - 22; offset >= minOffset; offset -= 1) {
    if (buf.readUInt32LE(offset) === ZIP_EOCD_SIGNATURE) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) {
    return [];
  }

  const cdCount = buf.readUInt16LE(eocdOffset + 10);
  const cdStartOffset = buf.readUInt32LE(eocdOffset + 16);
  const rawRecords: Array<{
    entryName: string;
    method: number;
    flags: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
  }> = [];

  let cursor = cdStartOffset;
  for (let i = 0; i < cdCount && cursor + 46 <= buf.length; i += 1) {
    if (buf.readUInt32LE(cursor) !== ZIP_CD_SIGNATURE) {
      break;
    }
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    rawRecords.push({
      flags: buf.readUInt16LE(cursor + 8),
      method: buf.readUInt16LE(cursor + 10),
      compressedSize: buf.readUInt32LE(cursor + 20),
      uncompressedSize: buf.readUInt32LE(cursor + 24),
      localHeaderOffset: buf.readUInt32LE(cursor + 42),
      entryName: buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8'),
    });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  rawRecords.sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
  const slices: ZipEntrySlice[] = [];

  for (let idx = 0; idx < rawRecords.length; idx += 1) {
    const rec = rawRecords[idx];
    if (!matches(rec.entryName) || rec.uncompressedSize > maxEntryBytes) {
      continue;
    }
    if (
      rec.localHeaderOffset + 30 > buf.length ||
      buf.readUInt32LE(rec.localHeaderOffset) !== ZIP_LOCAL_SIGNATURE
    ) {
      continue;
    }

    const localNameLen = buf.readUInt16LE(rec.localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(rec.localHeaderOffset + 28);
    const dataStart = rec.localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart > buf.length) {
      continue;
    }

    if (rec.compressedSize > 0) {
      const dataEnd = dataStart + rec.compressedSize;
      if (dataEnd <= buf.length) {
        slices.push({
          entryName: rec.entryName,
          method: rec.method,
          compressedSlice: buf.subarray(dataStart, dataEnd),
        });
      }
      continue;
    }

    if ((rec.flags & 0x08) !== 0) {
      let nextBoundary = cdStartOffset;
      if (idx + 1 < rawRecords.length) {
        nextBoundary = rawRecords[idx + 1].localHeaderOffset;
      }
      if (nextBoundary > dataStart && nextBoundary <= buf.length) {
        slices.push({
          entryName: rec.entryName,
          method: rec.method,
          compressedSlice: trimDataDescriptor(buf.subarray(dataStart, nextBoundary)),
        });
      }
    } else {
      slices.push({
        entryName: rec.entryName,
        method: rec.method,
        compressedSlice: Buffer.alloc(0),
      });
    }
  }

  return slices;
}

function validateDecompressedEntry(
  spec: ZipEntrySlice,
  raw: Buffer | null,
  maxEntryBytes: number,
): Buffer | null {
  if (!raw) {
    return null;
  }
  if (raw.length > maxEntryBytes) {
    throw new Error('ZIP entry vượt quá giới hạn giải nén tối đa.');
  }
  const denominator = Math.max(spec.compressedSlice.length, 64);
  if (raw.length / denominator > MAX_ZIP_COMPRESSION_RATIO && raw.length > 65_536) {
    throw new Error('Phát hiện tỷ lệ nén bất thường (ZIP bomb guard).');
  }
  return raw;
}

export function extractZipEntriesSync(
  buf: Buffer,
  matches: (entryName: string) => boolean,
): Map<string, string> {
  const entries = new Map<string, string>();
  for (const spec of locateZipEntries(buf, matches, MAX_XLSX_ZIP_ENTRY_BYTES)) {
    let raw: Buffer | null = null;
    if (spec.method === 0) {
      raw = spec.compressedSlice;
    } else if (spec.method === 8) {
      raw = zlib.inflateRawSync(spec.compressedSlice, {
        maxOutputLength: MAX_XLSX_ZIP_ENTRY_BYTES,
      });
    }
    const validated = validateDecompressedEntry(spec, raw, MAX_XLSX_ZIP_ENTRY_BYTES);
    if (validated) {
      entries.set(spec.entryName, validated.toString('utf8'));
    }
  }
  return entries;
}

export async function extractZipBufferEntriesAsync(
  buf: Buffer,
  matches: (entryName: string) => boolean,
  maxEntryBytes = MAX_XLSX_ZIP_ENTRY_BYTES,
): Promise<Map<string, Buffer>> {
  const entries = new Map<string, Buffer>();
  for (const spec of locateZipEntries(buf, matches, maxEntryBytes)) {
    let raw: Buffer | null = null;
    if (spec.method === 0) {
      raw = spec.compressedSlice;
    } else if (spec.method === 8) {
      raw = (await inflateRawAsync(spec.compressedSlice, {
        maxOutputLength: maxEntryBytes,
      })) as Buffer;
    }
    const validated = validateDecompressedEntry(spec, raw, maxEntryBytes);
    if (validated) {
      entries.set(spec.entryName, validated);
    }
  }
  return entries;
}

export async function extractZipEntriesAsync(
  buf: Buffer,
  matches: (entryName: string) => boolean,
): Promise<Map<string, string>> {
  const bufferEntries = await extractZipBufferEntriesAsync(
    buf,
    matches,
    MAX_XLSX_ZIP_ENTRY_BYTES,
  );
  const textEntries = new Map<string, string>();
  for (const [name, raw] of bufferEntries) {
    textEntries.set(name, raw.toString('utf8'));
  }
  return textEntries;
}
