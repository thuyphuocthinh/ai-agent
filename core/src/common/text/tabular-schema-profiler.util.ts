import * as zlib from 'node:zlib';
import type {
  TabularFileFormat,
  TabularFileSchemaSummary,
} from '../../contracts/storage/tabular-manifest.interface';

const MAX_TEXT_SAMPLE_BYTES = 16_384;
const MAX_CELL_CHARS = 120;
const MAX_COLUMNS = 30;
const MAX_ZIP_ENTRY_BYTES = 2 * 1024 * 1024;
const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CD_SIGNATURE = 0x02014b50;
const ZIP_LOCAL_SIGNATURE = 0x04034b50;

function truncateCell(value: string): string {
  const cleaned = value.trim();
  if (cleaned.length <= MAX_CELL_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_CELL_CHARS - 1)}…`;
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const cols: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      cols.push(truncateCell(current));
      current = '';
      if (cols.length >= MAX_COLUMNS) return cols;
      continue;
    }
    current += ch;
  }
  if (cols.length < MAX_COLUMNS) cols.push(truncateCell(current));
  return cols;
}

function countNonEmptyDataLines(buffer: Buffer): number {
  let newlines = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] === 0x0a) newlines += 1;
  }
  if (buffer.length === 0) return 0;
  const endsWithNewline = buffer[buffer.length - 1] === 0x0a;
  const totalLines = endsWithNewline ? newlines : newlines + 1;
  return Math.max(0, totalLines - 1);
}

function profileDelimited(
  buffer: Buffer,
  format: 'csv' | 'tsv',
  sampleLimit: number,
): TabularFileSchemaSummary {
  const delimiter = format === 'tsv' ? '\t' : ',';
  const text = buffer
    .subarray(0, MAX_TEXT_SAMPLE_BYTES)
    .toString('utf8')
    .replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    return { format, columns: [], rowCount: 0, sampleRows: [] };
  }

  const columns = splitDelimitedLine(lines[0]!, delimiter).filter(Boolean);
  const sampleRows = lines
    .slice(1, 1 + sampleLimit)
    .map((line) => splitDelimitedLine(line, delimiter));
  const rowCount = countNonEmptyDataLines(buffer);

  return { format, columns, rowCount, sampleRows };
}

function findZipEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65_557);
  for (let offset = buf.length - 22; offset >= minOffset; offset -= 1) {
    if (buf.readUInt32LE(offset) === ZIP_EOCD_SIGNATURE) return offset;
  }
  return -1;
}

function extractZipEntries(
  buf: Buffer,
  wantedNames: ReadonlySet<string>,
): Map<string, string> {
  const entries = new Map<string, string>();
  const eocdOffset = findZipEocdOffset(buf);
  if (eocdOffset < 0) return entries;

  const cdCount = buf.readUInt16LE(eocdOffset + 10);
  let cursor = buf.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < cdCount && cursor + 46 <= buf.length; i += 1) {
    if (buf.readUInt32LE(cursor) !== ZIP_CD_SIGNATURE) break;
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const entryName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (!wantedNames.has(entryName)) continue;
    if (uncompressedSize > MAX_ZIP_ENTRY_BYTES) continue;
    if (localHeaderOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localHeaderOffset) !== ZIP_LOCAL_SIGNATURE) continue;

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) continue;

    const slice = buf.subarray(dataStart, dataEnd);
    let raw: Buffer | null = null;
    if (method === 0) {
      raw = slice;
    } else if (method === 8) {
      raw = zlib.inflateRawSync(slice);
    }
    if (raw) entries.set(entryName, raw.toString('utf8'));
  }

  return entries;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const items: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null = siRe.exec(xml);
  while (siMatch) {
    const tParts: string[] = [];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null = tRe.exec(siMatch[1]!);
    while (tMatch) {
      tParts.push(decodeXmlEntities(tMatch[1]!));
      tMatch = tRe.exec(siMatch[1]!);
    }
    items.push(truncateCell(tParts.join('')));
    siMatch = siRe.exec(xml);
  }
  return items;
}

function parseSheetNames(workbookXml: string | undefined): string[] {
  if (!workbookXml) return [];
  const names: string[] = [];
  const re = /<sheet\b[^>]*\bname="([^"]+)"/g;
  let match: RegExpExecArray | null = re.exec(workbookXml);
  while (match) {
    names.push(decodeXmlEntities(match[1]!));
    match = re.exec(workbookXml);
  }
  return names;
}

function parseXmlRowCells(
  rowBody: string,
  sharedStrings: readonly string[],
): string[] {
  const cells: string[] = [];
  const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
  let cellMatch: RegExpExecArray | null = cellRe.exec(rowBody);
  while (cellMatch && cells.length < MAX_COLUMNS) {
    const attrs = cellMatch[1] ?? '';
    const body = cellMatch[2] ?? '';
    const typeMatch = /\bt="([^"]+)"/.exec(attrs);
    const cellType = typeMatch?.[1] ?? '';
    let val = '';
    if (cellType === 'inlineStr') {
      const inlineMatch = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(body);
      val = inlineMatch ? decodeXmlEntities(inlineMatch[1]!) : '';
    } else {
      const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
      const rawV = vMatch ? decodeXmlEntities(vMatch[1]!) : '';
      if (cellType === 's') {
        const idx = Number(rawV);
        val = Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx]! : '';
      } else {
        val = rawV;
      }
    }
    cells.push(truncateCell(val));
    cellMatch = cellRe.exec(rowBody);
  }
  return cells;
}

function parseFirstWorksheetRows(
  sheetXml: string | undefined,
  sharedStrings: readonly string[],
  maxRowsToDecode: number,
): { rowCount: number; decodedRows: string[][] } {
  if (!sheetXml) return { rowCount: 0, decodedRows: [] };

  let rowCount = 0;
  const decodedRows: string[][] = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null = rowRe.exec(sheetXml);

  while (rowMatch) {
    rowCount += 1;
    if (decodedRows.length < maxRowsToDecode) {
      const cells = parseXmlRowCells(rowMatch[1]!, sharedStrings);
      if (cells.some((c) => c.length > 0)) decodedRows.push(cells);
    }
    rowMatch = rowRe.exec(sheetXml);
  }

  return { rowCount: Math.max(0, rowCount - 1), decodedRows };
}

function profileXlsx(buffer: Buffer, sampleLimit: number): TabularFileSchemaSummary {
  try {
    const entries = extractZipEntries(
      buffer,
      new Set(['xl/workbook.xml', 'xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml']),
    );
    const sheetNames = parseSheetNames(entries.get('xl/workbook.xml'));
    const sheetXml = entries.get('xl/worksheets/sheet1.xml');
    if (sheetNames.length === 0 && !sheetXml) {
      return { format: 'xlsx', parseWarning: 'Không đọc được metadata XML của file .xlsx' };
    }

    const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml'));
    const { rowCount, decodedRows } = parseFirstWorksheetRows(
      sheetXml,
      sharedStrings,
      1 + sampleLimit,
    );
    const columns = (decodedRows[0] ?? []).filter(Boolean);
    const sampleRows = decodedRows.slice(1, 1 + sampleLimit);

    return { format: 'xlsx', sheetNames, columns, rowCount, sampleRows };
  } catch (err: unknown) {
    return {
      format: 'xlsx',
      parseWarning: `Không giải nén được preview .xlsx: ${(err as Error).message}`,
    };
  }
}

export function resolveTabularFormat(
  filename: string,
  mimeType: string,
): TabularFileFormat {
  const lowerName = filename.toLowerCase();
  const lowerMime = mimeType.toLowerCase();
  if (lowerName.endsWith('.csv') || lowerMime.includes('csv')) return 'csv';
  if (lowerName.endsWith('.tsv') || lowerMime.includes('tab-separated')) return 'tsv';
  if (lowerName.endsWith('.xlsx') || lowerMime.includes('spreadsheetml')) return 'xlsx';
  if (lowerName.endsWith('.xls') || lowerMime.includes('ms-excel')) return 'xls';
  return 'other';
}

export function profileTabularFile(
  filename: string,
  mimeType: string,
  buffer: Buffer,
  sampleLimit = 3,
): TabularFileSchemaSummary | undefined {
  const format = resolveTabularFormat(filename, mimeType);
  if (format === 'csv' || format === 'tsv') {
    return profileDelimited(buffer, format, sampleLimit);
  }
  if (format === 'xlsx') {
    return profileXlsx(buffer, sampleLimit);
  }
  if (format === 'xls') {
    return {
      format: 'xls',
      parseWarning: 'Định dạng .xls nhị phân cũ sẽ được đọc chi tiết bên trong Python sandbox',
    };
  }
  return undefined;
}
