export const ATTACHMENT_CONSTANTS = {
  IMAGE_MIME_BY_EXTENSION: {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
  } as Readonly<Record<string, string>>,
  ALLOWED_IMAGE_MIME_TYPES: [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
  ] as const,
  MIME_BY_EXTENSION: {
    csv: 'text/csv',
    tsv: 'text/tab-separated-values',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    json: 'application/json',
    jsonl: 'application/x-ndjson',
    ndjson: 'application/x-ndjson',
    xml: 'application/xml',
    zip: 'application/zip',
    pdf: 'application/pdf',
  } as Readonly<Record<string, string>>,
  ALLOWED_FILE_MIME_TYPES: [
    'text/csv',
    'application/csv',
    'text/tab-separated-values',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/json',
    'application/x-ndjson',
    'application/jsonl',
    'application/xml',
    'text/xml',
    'application/zip',
    'application/x-zip-compressed',
    'application/pdf',
  ] as const,
  TEXT_PREVIEW_MIME_PREFIXES: [
    'text/',
    'application/json',
    'application/x-ndjson',
    'application/jsonl',
    'application/xml',
    'application/csv',
  ] as const,
  MAX_FILE_BYTES: 10 * 1024 * 1024, // 10 MB — matches body parser ceiling
  MAX_FILES_PER_TURN: 10, // Batch ETL multi-file cap (AC-17 Target 2)
  MAX_ZIP_ENTRIES: 20, // Giới hạn số file trích xuất từ 1 gói .zip (AC-30)
  MAX_TOTAL_FILE_BYTES_PER_TURN: 50 * 1024 * 1024, // 50 MB tổng dung lượng batch/turn
  PROMPT_SECTION_HEADER: '[ATTACHED_FILES]',
  MANIFEST_FILENAME: 'manifest.json',
  TEXT_PREVIEW_MAX_LINES: 5,
  SCHEMA_PREVIEW_SAMPLE_ROWS: 3,
} as const;
