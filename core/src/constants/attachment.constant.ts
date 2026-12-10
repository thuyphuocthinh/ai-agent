export const ATTACHMENT_CONSTANTS = {
  MIME_BY_EXTENSION: {
    csv: 'text/csv',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  } as Readonly<Record<string, string>>,
  ALLOWED_FILE_MIME_TYPES: [
    'text/csv',
    'application/csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ] as const,
  TEXT_PREVIEW_MIME_PREFIXES: [
    'text/',
    'application/json',
    'application/csv',
  ] as const,
  MAX_FILE_BYTES: 10 * 1024 * 1024, // 10 MB — matches body parser ceiling
  MAX_FILES_PER_TURN: 5, // aligned with ChatRequestDto.images
  PROMPT_SECTION_HEADER: '[ATTACHED_FILES]',
  TEXT_PREVIEW_MAX_LINES: 5,
} as const;
