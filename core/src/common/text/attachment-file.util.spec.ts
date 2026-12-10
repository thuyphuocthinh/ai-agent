import { ATTACHMENT_CONSTANTS } from '@agent/core/constants';
import {
  buildTurnAttachmentRefs,
  deduplicateAttachmentFilename,
  extractTextPreviewLines,
  inferAttachmentExtension,
  isTextPreviewableMime,
  sanitizeAttachmentFilename,
} from './attachment-file.util';

describe('attachment-file.util', () => {
  it('builds ITurnAttachmentRef entries from URLs with inferred filename and MIME', () => {
    const refs = buildTurnAttachmentRefs(
      [
        'http://localhost:3000/api/storage/local/attachments/orders%20q4.xlsx?v=1',
        'https://cdn.example.com/raw/items.csv',
      ],
      ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION,
    );

    expect(refs).toEqual([
      {
        url: 'http://localhost:3000/api/storage/local/attachments/orders%20q4.xlsx?v=1',
        name: 'orders q4.xlsx',
        mimeType: ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION.xlsx,
      },
      {
        url: 'https://cdn.example.com/raw/items.csv',
        name: 'items.csv',
        mimeType: 'text/csv',
      },
    ]);
    expect(
      buildTurnAttachmentRefs(undefined, ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION),
    ).toEqual([]);
  });

  it('infers extension, sanitizes unsafe characters, and deduplicates colliding names', () => {
    const ext = inferAttachmentExtension(
      { url: 'http://localhost:3000/blob/123', mimeType: 'text/csv' },
      ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION,
    );
    expect(ext).toBe('csv');
    expect(sanitizeAttachmentFilename('../My Report (1).csv', 'csv')).toBe(
      'My_Report__1_.csv',
    );

    const used = new Set<string>();
    expect(deduplicateAttachmentFilename(used, 'data.csv')).toBe('data.csv');
    expect(deduplicateAttachmentFilename(used, 'data.csv')).toBe('2_data.csv');
    expect(deduplicateAttachmentFilename(used, 'data.csv')).toBe('3_data.csv');
  });

  it('detects text-previewable MIME types and extracts bounded non-empty lines', () => {
    expect(
      isTextPreviewableMime(
        'text/csv; charset=utf-8',
        ATTACHMENT_CONSTANTS.TEXT_PREVIEW_MIME_PREFIXES,
      ),
    ).toBe(true);
    expect(
      isTextPreviewableMime(
        ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION.xlsx!,
        ATTACHMENT_CONSTANTS.TEXT_PREVIEW_MIME_PREFIXES,
      ),
    ).toBe(false);

    const preview = extractTextPreviewLines(
      Buffer.from('a,b\n\n1,2\n3,4\n5,6\n7,8\n9,10\n'),
      3,
    );
    expect(preview).toEqual(['a,b', '1,2', '3,4']);
  });
});
