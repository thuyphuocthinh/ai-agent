import {
  EApprovalAction,
  ECheckpointKind,
  ESkillProposalStatus,
} from '@agent/core/constants';
import {
  advanceTelegramElicitationStep,
  buildTelegramApprovalPromptView,
  buildTelegramElicitationStepPrompt,
  buildTelegramSkillProposalView,
  isSingleInlineEnumElicitation,
  parseTelegramAllowedChatIds,
  parseTelegramElicitationInput,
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

  it('TC-12: formats elicitation views, resolves inline enum callbacks, and parses sequential text inputs', () => {
    const enumSpec = {
      message: 'Chọn định dạng',
      source: 'schema' as const,
      fields: [
        {
          name: 'format',
          label: 'Định dạng',
          type: 'enum' as const,
          required: true,
          enumValues: ['csv', 'xlsx'],
        },
      ],
    };
    expect(isSingleInlineEnumElicitation(enumSpec)).toBe(true);

    const built = buildTelegramApprovalPromptView(
      { messageId: 'm-e1', kind: ECheckpointKind.ELICITATION, elicitationSpec: enumSpec },
      'tok123',
    );
    expect(built.view.keyboard[0][0].callback_data).toBe('elicit:tok123:0');
    expect(
      TELEGRAM_CALLBACK_RESOLVERS.elicit(
        {
          chatId: 1,
          sessionId: 's1',
          messageId: 'm-e1',
          expiresAt: Date.now() + 10_000,
          elicitationSpec: enumSpec,
        },
        '0',
      ),
    ).toEqual({
      action: EApprovalAction.ELICIT,
      editedArgs: { format: 'csv' },
      decisionLabel: '✅ Đã chọn Định dạng: csv. Đang tiếp tục...',
    });

    const seqSpec = {
      message: 'Nhập tham số',
      source: 'schema' as const,
      fields: [
        { name: 'count', label: 'Số lượng', type: 'integer' as const, required: true },
        { name: 'confirm', label: 'Xác nhận', type: 'boolean' as const, required: true },
      ],
    };
    expect(buildTelegramElicitationStepPrompt(seqSpec, 0)).toContain('(1/2)');
    expect(parseTelegramElicitationInput(seqSpec.fields[0], 'abc').ok).toBe(false);
    expect(parseTelegramElicitationInput(seqSpec.fields[0], '10')).toEqual({ ok: true, value: 10 });

    const stepResult = advanceTelegramElicitationStep(seqSpec, 0, {}, '10');
    expect(stepResult.status).toBe('next');
    expect(stepResult.collectedArgs).toEqual({ count: 10 });
  });

  it('builds skill proposal keyboard within Telegram 64-byte UTF-8 callback limit', () => {
    const view = buildTelegramSkillProposalView({
      id: '0195a7a0-1b2c-7000-8000-abcdef123456',
      tenantId: 'default',
      skillSlug: 'template-preserving-etl',
      provider: 'google_sheets',
      toolName: 'batch_update_values',
      fingerprint: 'fp-1',
      proposedRule: 'Khi gọi `google_sheets.batch_update_values`, ưu tiên sửa: sheetName="Tong_Hop".',
      sampleSummary: 'sheetName',
      evidenceCount: 3,
      status: ESkillProposalStatus.PENDING,
      notifiedAt: null,
      reviewedAt: null,
      createdAt: new Date('2026-12-13T00:00:00Z'),
      updatedAt: new Date('2026-12-13T00:00:00Z'),
    });

    expect(view.text).toContain('template-preserving-etl');
    expect(view.text).toContain('3 lần');
    const buttons = view.keyboard.flat();
    expect(buttons).toHaveLength(2);
    for (const btn of buttons) {
      expect(Buffer.byteLength(btn.callback_data, 'utf8')).toBeLessThanOrEqual(64);
    }
    expect(buttons[0].callback_data).toBe('skp:0195a7a0-1b2c-7000-8000-abcdef123456:approve');
    expect(buttons[1].callback_data).toBe('skp:0195a7a0-1b2c-7000-8000-abcdef123456:reject');
  });
});
