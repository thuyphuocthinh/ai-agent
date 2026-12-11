import { EApprovalAction, ECheckpointKind } from '@agent/core/constants';
import {
  buildTelegramApprovalPromptView,
  parseTelegramAllowedChatIds,
  resolveTelegramPrompt,
  splitTelegramMessage,
  TELEGRAM_CALLBACK_RESOLVERS,
  truncateTelegramText,
} from './telegram-message.util';

describe('telegram-message.util', () => {
  it('parses comma-separated chat IDs cleanly and ignores invalid entries', () => {
    const ids = parseTelegramAllowedChatIds(' 12345, -100999, abc, 0, 67890 ');
    expect(Array.from(ids)).toEqual([12345, -100999, 67890]);
    expect(parseTelegramAllowedChatIds('')).toEqual(new Set());
  });

  it('truncates long messages within maxLen preserving suffix', () => {
    const text = 'A'.repeat(100);
    const out = truncateTelegramText(text, 40);
    expect(out.length).toBeLessThanOrEqual(40);
    expect(out).toContain('...(tiếp tục)');
  });

  it('splits long messages across newline boundaries', () => {
    const line = 'x'.repeat(25);
    const text = `${line}\n${line}\n${line}`;
    const chunks = splitTelegramMessage(text, 55);
    expect(chunks.length).toBeGreaterThan(1);
    chunks.forEach((c) => expect(c.length).toBeLessThanOrEqual(55));
  });

  it('resolves fallback prompt based on attachment type when caption is empty', () => {
    expect(resolveTelegramPrompt('Lọc dữ liệu', { images: [], files: ['a.csv'] })).toBe('Lọc dữ liệu');
    expect(resolveTelegramPrompt('', { images: [], files: ['a.csv'] })).toContain('file dữ liệu');
    expect(resolveTelegramPrompt('', { images: ['a.png'], files: [] })).toContain('hình ảnh');
    expect(resolveTelegramPrompt('', { images: [], files: [] })).toBe('');
  });

  it('builds approval and clarification keyboards with callback_data <= 64 bytes', () => {
    const appr = buildTelegramApprovalPromptView(
      { messageId: 'msg-1', friendlySummary: 'Gửi email?' },
      'abc123',
    );
    expect(appr.view.keyboard[0][0].callback_data).toBe('appr:abc123:approve');
    expect(Buffer.byteLength(appr.view.keyboard[0][0].callback_data, 'utf8')).toBeLessThanOrEqual(64);

    const clar = buildTelegramApprovalPromptView(
      {
        messageId: 'msg-2',
        kind: ECheckpointKind.CLARIFICATION,
        preview: 'Chọn nguồn?',
        candidates: [{ id: 'sheet-1', label: 'Google Sheets' }],
      },
      'def456',
    );
    expect(clar.view.keyboard[0][0].callback_data).toBe('clar:def456:0');

    const auth = buildTelegramApprovalPromptView(
      {
        messageId: 'msg-3',
        kind: ECheckpointKind.AUTH_REQUIRED,
        provider: 'google_sheets',
        authUrl: 'https://accounts.google.com/o/oauth2/auth',
        friendlySummary: 'Cần kết nối Google Sheets',
      },
      'auth789',
    );
    expect(auth.view.header).toContain('OAuth2');
    expect(auth.view.summary).toContain('https://accounts.google.com/o/oauth2/auth');
    expect(auth.view.keyboard[0][0].callback_data).toBe('appr:auth789:approve');
  });

  it('resolves appr and clar callbacks via TELEGRAM_CALLBACK_RESOLVERS', () => {
    const pending = {
      chatId: 1,
      sessionId: 's1',
      messageId: 'm1',
      expiresAt: Date.now() + 10_000,
      candidates: [{ id: 'cand-1', provider: 'google_sheets', label: 'Sheets' }],
    };

    expect(TELEGRAM_CALLBACK_RESOLVERS.appr(pending, 'reject')).toEqual({
      action: EApprovalAction.REJECT,
      decisionLabel: '❌ Đã từ chối thực thi.',
    });
    expect(TELEGRAM_CALLBACK_RESOLVERS.clar(pending, '0')).toEqual({
      action: EApprovalAction.CLARIFY,
      selectedCandidateId: 'cand-1',
      decisionLabel: '✅ Đã chọn: Sheets. Đang tiếp tục...',
    });
    expect(TELEGRAM_CALLBACK_RESOLVERS.clar(pending, '99')).toBeNull();
  });
});
