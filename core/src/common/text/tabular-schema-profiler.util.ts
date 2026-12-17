import type {
  TabularFileFormat,
  TabularFileSchemaSummary,
  TabularSheetSchemaSummary,
} from '../../contracts/storage/tabular-manifest.interface';
import {
  countDelimitedDataLines,
  detectBestDelimiter,
  detectHeaderRowIndex,
  parseDelimitedRecords,
} from './tabular-delimited-parser.util';
import {
  extractZipEntriesAsync,
  extractZipEntriesSync,
} from './tabular-xlsx-zip.util';

const MAX_TEXT_SAMPLE_BYTES = 32_768;
const MAX_CELL_CHARS = 120;
const MAX_COLUMNS = 30;
const MAX_HEADER_SCAN_BUFFER_ROWS = 12;
const MAX_XLSX_PROFILE_SHEETS = 5;

function truncateCell(value: string): string {
  const cleaned = value.trim();
  if (cleaned.length <= MAX_CELL_CHARS) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_CELL_CHARS - 1)}…`;
}

function sanitizeDuckDbIdentifier(raw: string): string {
  let sanitized = raw.replace(/[^A-Za-z0-9_]/g, '_');
  if (!sanitized || /^[0-9]/.test(sanitized)) {
    sanitized = `t_${sanitized}`;
  }
  return sanitized;
}

/**
 * Suy ra danh sách tên bảng DuckDB khớp 1:1 với `loader.rs` của Rust ETL sidecar.
 */
export function deriveDuckDbTableNames(
  filename: string,
  sheetNames?: readonly string[],
): string[] {
  const baseName = filename.split(/[\\/]/).pop() ?? filename;
  const lastDot = baseName.lastIndexOf('.');
  const stem = (lastDot > 0 ? baseName.slice(0, lastDot) : baseName) || 'dataset';

  if (!sheetNames || sheetNames.length <= 1) {
    return [sanitizeDuckDbIdentifier(stem)];
  }
  const used = new Set<string>();
  return sheetNames.map((sheet) => {
    const base = sanitizeDuckDbIdentifier(`${stem}__${sheet}`);
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    return candidate;
  });
}

function profileDelimited(
  filename: string,
  buffer: Buffer,
  format: 'csv' | 'tsv',
  sampleLimit: number,
): TabularFileSchemaSummary {
  const sampleText = buffer
    .subarray(0, MAX_TEXT_SAMPLE_BYTES)
    .toString('utf8')
    .replace(/^\uFEFF/, '');

  const delimiter = detectBestDelimiter(
    sampleText,
    format,
    MAX_COLUMNS,
    MAX_CELL_CHARS,
  );
  const rows = parseDelimitedRecords(
    sampleText,
    delimiter,
    MAX_HEADER_SCAN_BUFFER_ROWS + sampleLimit,
    MAX_COLUMNS,
    MAX_CELL_CHARS,
  );
  if (rows.length === 0) {
    return { format, columns: [], rowCount: 0, sampleRows: [] };
  }

  const headerRowIndex = detectHeaderRowIndex(rows);
  const headerRow = rows[headerRowIndex] ?? [];
  const columns = headerRow.filter((col) => col.length > 0);
  const sampleRows = rows.slice(
    headerRowIndex + 1,
    headerRowIndex + 1 + sampleLimit,
  );
  const rowCount = countDelimitedDataLines(buffer, headerRowIndex);

  const summary: TabularFileSchemaSummary = {
    format,
    columns,
    rowCount,
    sampleRows,
    sqlTables: deriveDuckDbTableNames(filename),
  };
  const defaultDelimiter = format === 'tsv' ? '\t' : ',';
  if (delimiter !== defaultDelimiter) {
    summary.detectedDelimiter = delimiter;
  }
  if (headerRowIndex > 0) {
    summary.headerRowIndex = headerRowIndex;
  }
  return summary;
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
  if (!xml) {
    return [];
  }
  const items: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null = siRe.exec(xml);
  while (siMatch) {
    const inner = siMatch[1] ?? '';
    const tParts: string[] = [];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null = tRe.exec(inner);
    while (tMatch) {
      tParts.push(decodeXmlEntities(tMatch[1] ?? ''));
      tMatch = tRe.exec(inner);
    }
    items.push(truncateCell(tParts.join('')));
    siMatch = siRe.exec(xml);
  }
  return items;
}

function resolveWorkbookSheets(
  workbookXml: string | undefined,
  relsXml: string | undefined,
): Array<{ name: string; targetPath: string }> {
  if (!workbookXml) {
    return [];
  }
  const relTargets = new Map<string, string>();
  if (relsXml) {
    const relRe = /<Relationship\b([^>]+)\/?>/g;
    let relMatch: RegExpExecArray | null = relRe.exec(relsXml);
    while (relMatch) {
      const attrs = relMatch[1] ?? '';
      const idMatch = /\bId="([^"]+)"/.exec(attrs);
      const targetMatch = /\bTarget="([^"]+)"/.exec(attrs);
      if (idMatch && targetMatch) {
        let normalized = targetMatch[1].replace(/^\/+/, '');
        if (!normalized.startsWith('xl/')) {
          normalized = `xl/${normalized}`;
        }
        relTargets.set(idMatch[1], normalized);
      }
      relMatch = relRe.exec(relsXml);
    }
  }

  const sheets: Array<{ name: string; targetPath: string }> = [];
  const sheetRe = /<sheet\b([^>]+)\/?>/g;
  let match: RegExpExecArray | null = sheetRe.exec(workbookXml);
  let seqIndex = 1;
  while (match) {
    const attrs = match[1] ?? '';
    const nameMatch = /\bname="([^"]+)"/.exec(attrs);
    const ridMatch = /\br:id="([^"]+)"/.exec(attrs);
    if (nameMatch) {
      let resolvedPath = `xl/worksheets/sheet${seqIndex}.xml`;
      if (ridMatch) {
        const mapped = relTargets.get(ridMatch[1]);
        if (mapped) {
          resolvedPath = mapped;
        }
      }
      sheets.push({
        name: decodeXmlEntities(nameMatch[1]),
        targetPath: resolvedPath,
      });
      seqIndex += 1;
    }
    match = sheetRe.exec(workbookXml);
  }
  return sheets;
}

function columnLettersToIndex(letters: string): number {
  let colIndex = 0;
  for (let i = 0; i < letters.length; i += 1) {
    colIndex = colIndex * 26 + (letters.charCodeAt(i) - 64);
  }
  return colIndex - 1;
}

function extractXmlCellValue(
  attrs: string,
  body: string,
  sharedStrings: readonly string[],
): string {
  const typeMatch = /\bt="([^"]+)"/.exec(attrs);
  const cellType = typeMatch ? typeMatch[1] : '';
  if (cellType === 'inlineStr') {
    const inlineMatch = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(body);
    return inlineMatch ? decodeXmlEntities(inlineMatch[1]) : '';
  }
  const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
  const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : '';
  if (cellType === 's') {
    const idx = Number(rawV);
    if (Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length) {
      return sharedStrings[idx];
    }
    return '';
  }
  return rawV;
}

function parseXmlRowCells(
  rowBody: string,
  sharedStrings: readonly string[],
): string[] {
  const cells: string[] = [];
  const cellRe = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let cellMatch: RegExpExecArray | null = cellRe.exec(rowBody);
  let sequentialIndex = 0;

  while (cellMatch) {
    const attrs = cellMatch[1] ?? '';
    const body = cellMatch[2] ?? '';
    const refMatch = /\br="([A-Z]+)\d+"/.exec(attrs);
    let targetCol = sequentialIndex;
    if (refMatch) {
      targetCol = columnLettersToIndex(refMatch[1]);
    }
    sequentialIndex = targetCol + 1;

    if (targetCol >= 0 && targetCol < MAX_COLUMNS) {
      while (cells.length < targetCol) {
        cells.push('');
      }
      const val = extractXmlCellValue(attrs, body, sharedStrings);
      cells[targetCol] = truncateCell(val);
    }
    cellMatch = cellRe.exec(rowBody);
  }
  return cells;
}

function parseWorksheetSummary(
  sheetName: string,
  sheetXml: string | undefined,
  sharedStrings: readonly string[],
  sampleLimit: number,
): TabularSheetSchemaSummary {
  if (!sheetXml) {
    return { sheetName, columns: [], rowCount: 0, sampleRows: [] };
  }

  let totalRows = 0;
  const decodedRows: string[][] = [];
  const maxDecode = MAX_HEADER_SCAN_BUFFER_ROWS + sampleLimit;
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null = rowRe.exec(sheetXml);

  while (rowMatch) {
    totalRows += 1;
    if (decodedRows.length < maxDecode) {
      const cells = parseXmlRowCells(rowMatch[1] ?? '', sharedStrings);
      if (cells.some((c) => c.length > 0)) {
        decodedRows.push(cells);
      }
    }
    rowMatch = rowRe.exec(sheetXml);
  }

  const headerRowIndex = detectHeaderRowIndex(decodedRows);
  const headerRow = decodedRows[headerRowIndex] ?? [];
  const columns = headerRow.filter((col) => col.length > 0);
  const sampleRows = decodedRows.slice(
    headerRowIndex + 1,
    headerRowIndex + 1 + sampleLimit,
  );
  const rowCount = Math.max(0, totalRows - headerRowIndex - 1);

  const sheetSummary: TabularSheetSchemaSummary = {
    sheetName,
    columns,
    rowCount,
    sampleRows,
  };
  if (headerRowIndex > 0) {
    sheetSummary.headerRowIndex = headerRowIndex;
  }
  return sheetSummary;
}

function isWantedXlsxEntry(entryName: string): boolean {
  if (
    entryName === 'xl/workbook.xml' ||
    entryName === 'xl/_rels/workbook.xml.rels' ||
    entryName === 'xl/sharedStrings.xml'
  ) {
    return true;
  }
  return entryName.startsWith('xl/worksheets/') && entryName.endsWith('.xml');
}

function buildXlsxSummary(
  filename: string,
  entries: Map<string, string>,
  sampleLimit: number,
): TabularFileSchemaSummary {
  const workbookXml = entries.get('xl/workbook.xml');
  const relsXml = entries.get('xl/_rels/workbook.xml.rels');
  const resolvedSheets = resolveWorkbookSheets(workbookXml, relsXml);
  const fallbackSheetXml = entries.get('xl/worksheets/sheet1.xml');

  if (resolvedSheets.length === 0 && !fallbackSheetXml) {
    return {
      format: 'xlsx',
      parseWarning: 'Không đọc được metadata XML của file .xlsx',
    };
  }

  const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml'));
  const sheetNames = resolvedSheets.map((s) => s.name);
  const profiledSheets: TabularSheetSchemaSummary[] = [];

  for (const sheet of resolvedSheets.slice(0, MAX_XLSX_PROFILE_SHEETS)) {
    const xml = entries.get(sheet.targetPath);
    if (xml) {
      profiledSheets.push(
        parseWorksheetSummary(sheet.name, xml, sharedStrings, sampleLimit),
      );
    }
  }

  const primary =
    profiledSheets[0] ??
    parseWorksheetSummary('Sheet1', fallbackSheetXml, sharedStrings, sampleLimit);

  const summary: TabularFileSchemaSummary = {
    format: 'xlsx',
    sheetNames,
    columns: primary.columns,
    rowCount: primary.rowCount,
    sampleRows: primary.sampleRows,
    sqlTables: deriveDuckDbTableNames(filename, sheetNames),
  };
  if (primary.headerRowIndex && primary.headerRowIndex > 0) {
    summary.headerRowIndex = primary.headerRowIndex;
  }
  if (profiledSheets.length > 1) {
    summary.sheetSchemas = profiledSheets;
  }
  return summary;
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
  if (
    lowerName.endsWith('.jsonl') ||
    lowerName.endsWith('.ndjson') ||
    lowerMime.includes('ndjson')
  ) {
    return 'jsonl';
  }
  if (lowerName.endsWith('.json') || lowerMime.includes('application/json')) return 'json';
  if (lowerName.endsWith('.xml') || lowerMime.includes('xml')) return 'xml';
  if (lowerName.endsWith('.pdf') || lowerMime.includes('application/pdf')) return 'pdf';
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
    return profileDelimited(filename, buffer, format, sampleLimit);
  }
  if (format === 'xlsx') {
    try {
      const entries = extractZipEntriesSync(buffer, isWantedXlsxEntry);
      return buildXlsxSummary(filename, entries, sampleLimit);
    } catch (err: unknown) {
      return {
        format: 'xlsx',
        parseWarning: `Không giải nén được preview .xlsx: ${(err as Error).message}`,
      };
    }
  }
  if (format === 'xls') {
    return {
      format: 'xls',
      parseWarning: 'Định dạng .xls nhị phân cũ sẽ được đọc chi tiết bên trong Python sandbox',
    };
  }
  if (format === 'json' || format === 'jsonl' || format === 'xml' || format === 'pdf') {
    let sheets: string[] | undefined;
    if (format === 'xml') sheets = ['header', 'items'];
    if (format === 'pdf') sheets = ['table', 'lines'];
    return {
      format,
      sqlTables: deriveDuckDbTableNames(filename, sheets),
      parseWarning: `Định dạng .${format} được nạp trực tiếp bởi DuckDB ETL`,
    };
  }
  return undefined;
}

export async function profileTabularFileAsync(
  filename: string,
  mimeType: string,
  buffer: Buffer,
  sampleLimit = 3,
): Promise<TabularFileSchemaSummary | undefined> {
  const format = resolveTabularFormat(filename, mimeType);
  if (format === 'xlsx') {
    try {
      const entries = await extractZipEntriesAsync(buffer, isWantedXlsxEntry);
      return buildXlsxSummary(filename, entries, sampleLimit);
    } catch (err: unknown) {
      return {
        format: 'xlsx',
        parseWarning: `Không giải nén được preview .xlsx: ${(err as Error).message}`,
      };
    }
  }
  return profileTabularFile(filename, mimeType, buffer, sampleLimit);
}
