const CANDIDATE_DELIMITERS = [',', ';', '\t', '|'] as const;
const MAX_SAMPLE_RECORDS_FOR_DETECTION = 15;
const MAX_HEADER_SCAN_ROWS = 10;

export function parseDelimitedRecords(
  text: string,
  delimiter: string,
  maxRecords: number,
  maxColumns: number,
  maxCellChars: number,
): string[][] {
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const commitCell = () => {
    if (row.length < maxColumns) {
      const cleaned = field.trim();
      if (cleaned.length <= maxCellChars) {
        row.push(cleaned);
      } else {
        row.push(`${cleaned.slice(0, maxCellChars - 1)}…`);
      }
    }
    field = '';
  };

  const commitRow = () => {
    commitCell();
    if (row.some((cell) => cell.length > 0)) {
      records.push(row);
    }
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes && ch === delimiter) {
      commitCell();
      continue;
    }
    if (!inQuotes && (ch === '\n' || ch === '\r')) {
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 1;
      }
      commitRow();
      if (records.length >= maxRecords) {
        return records;
      }
      continue;
    }
    field += ch;
  }

  if ((field.length > 0 || row.length > 0) && records.length < maxRecords) {
    commitRow();
  }
  return records;
}

export function detectBestDelimiter(
  sampleText: string,
  format: 'csv' | 'tsv',
  maxColumns: number,
  maxCellChars: number,
): string {
  let bestDelimiter = format === 'tsv' ? '\t' : ',';
  let bestScore = 0;

  let candidates: readonly string[] = CANDIDATE_DELIMITERS;
  if (format === 'tsv') {
    candidates = ['\t', ',', ';', '|'];
  }

  for (const candidate of candidates) {
    const rows = parseDelimitedRecords(
      sampleText,
      candidate,
      MAX_SAMPLE_RECORDS_FOR_DETECTION,
      maxColumns,
      maxCellChars,
    );
    const widthCounts = new Map<number, number>();
    for (const r of rows) {
      if (r.length >= 2) {
        widthCounts.set(r.length, (widthCounts.get(r.length) ?? 0) + 1);
      }
    }
    for (const [colCount, freq] of widthCounts.entries()) {
      const score = freq * 100 + colCount;
      if (score > bestScore) {
        bestScore = score;
        bestDelimiter = candidate;
      }
    }
    if (format === 'tsv' && candidate === '\t' && bestScore > 0) {
      return '\t';
    }
  }
  return bestDelimiter;
}

export function detectHeaderRowIndex(rows: readonly (readonly string[])[]): number {
  if (rows.length <= 1) {
    return 0;
  }
  const scanLimit = Math.min(rows.length, MAX_HEADER_SCAN_ROWS);
  const widths = rows
    .slice(0, scanLimit)
    .map((r) => r.filter((c) => c.trim().length > 0).length);

  let targetWidth = 0;
  for (let i = 0; i < widths.length - 1; i += 1) {
    if (widths[i] >= 2 && widths[i + 1] >= 2) {
      targetWidth = Math.max(targetWidth, Math.min(widths[i], widths[i + 1]));
    }
  }
  if (targetWidth < 2) {
    targetWidth = Math.max(...widths);
  }

  const foundIdx = widths.findIndex((w) => w >= targetWidth && w > 0);
  return foundIdx >= 0 ? foundIdx : 0;
}

export function countDelimitedDataLines(
  buffer: Buffer,
  headerRowIndex: number,
): number {
  if (buffer.length === 0) {
    return 0;
  }
  let newlines = 0;
  let inQuotes = false;
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    if (byte === 0x22) {
      inQuotes = !inQuotes;
    } else if (!inQuotes && byte === 0x0a) {
      newlines += 1;
    }
  }
  const endsWithNewline = buffer[buffer.length - 1] === 0x0a;
  const totalLines = endsWithNewline ? newlines : newlines + 1;
  return Math.max(0, totalLines - headerRowIndex - 1);
}
