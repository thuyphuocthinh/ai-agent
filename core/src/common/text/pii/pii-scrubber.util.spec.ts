import { PiiScrubberUtil } from './pii-scrubber.util';

describe('PiiScrubberUtil', () => {
  it('should mask credit card numbers', () => {
    const data = {
      message: 'My card is 1234-5678-9012-3456 please use it.',
      nested: { card: '1234567890123456' },
    };
    const scrubbed = PiiScrubberUtil.scrub(data) as any;
    expect(scrubbed.message).toContain('****-****-****-3456');
    expect(scrubbed.nested.card).toBe('****-****-****-3456');
  });

  it('should mask emails', () => {
    const data = { email: 'john.doe@example.com' };
    const scrubbed = PiiScrubberUtil.scrub(data) as any;
    expect(scrubbed.email).toBe('j***e@example.com');
  });

  it('should redact sensitive keys entirely', () => {
    const data = {
      username: 'johndoe',
      password: 'MySecretPassword123!',
      api_key: 'sk-1234567890',
      authorization: 'Bearer 1234',
    };
    const scrubbed = PiiScrubberUtil.scrub(data) as any;
    expect(scrubbed.username).toBe('johndoe');
    expect(scrubbed.password).toBe('[REDACTED_BY_SECURITY_GATE]');
    expect(scrubbed.api_key).toBe('[REDACTED_BY_SECURITY_GATE]');
    expect(scrubbed.authorization).toBe('[REDACTED_BY_SECURITY_GATE]');
  });

  it('should mask phone numbers', () => {
    const data = { phone: '+1-800-555-1234' };
    const scrubbed = PiiScrubberUtil.scrub(data) as any;
    expect(scrubbed.phone).toBe('[PHONE_REDACTED]');
  });

  it('should mask JWT tokens', () => {
    const data = { message: 'Here is my token eyJhbGciOiJIUzI1NiIsInR5cCI.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c' };
    const scrubbed = PiiScrubberUtil.scrub(data) as any;
    expect(scrubbed.message).toBe('Here is my token [JWT_TOKEN_REDACTED]');
  });

  it('should mask Private Keys', () => {
    const data = {
      key: `-----BEGIN RSA PRIVATE KEY-----
MIIEpAIBAAKCAQEA3...
-----END RSA PRIVATE KEY-----`
    };
    const scrubbed = PiiScrubberUtil.scrub(data) as any;
    expect(scrubbed.key).toBe('[PRIVATE_KEY_REDACTED]');
  });

  it('preserves numeric IDs (sheetId 9-10 digits) and technical ID keys while parsing JSON cleanly', () => {
    const jsonPayload = JSON.stringify({
      tabs: [
        { sheetId: 705800044, title: 'Danh_Muc_SKU' },
        { sheetId: 1161824058, title: 'Bao_Cao_Doi_Soat' },
      ],
      turnId: '01a25f18-5788-712d-8936-37818b6ebcce',
      note: 'Call +84 912 345 678 or 123-45-6789',
    });

    const parsed = JSON.parse(PiiScrubberUtil.scrubTextOrJson(jsonPayload)) as {
      tabs: { sheetId: number; title: string }[];
      turnId: string;
      note: string;
    };

    expect(parsed.tabs[0].sheetId).toBe(705800044);
    expect(parsed.tabs[1].sheetId).toBe(1161824058);
    expect(parsed.turnId).toBe('01a25f18-5788-712d-8936-37818b6ebcce');
    expect(parsed.note).toBe('Call [PHONE_REDACTED] or ***-**-****');
    expect((PiiScrubberUtil.scrub({ mobile: '0912345678' }) as { mobile: string }).mobile).toBe('[PHONE_REDACTED]');
  });

  it('keeps working data strings intact under secretsOnly mode while still redacting credentials/tokens', () => {
    const payload = JSON.stringify({
      stdout: "('DH-2026-0001', '0826-441-582', '+84 929 218 732', 'john@a.com')",
      token: 'secret-token-value',
      apiKey: 'sk-abc',
    });

    const parsed = JSON.parse(
      PiiScrubberUtil.scrubTextOrJson(payload, { secretsOnly: true }),
    ) as Record<string, string>;

    expect(parsed.stdout).toContain('0826-441-582');
    expect(parsed.stdout).toContain('+84 929 218 732');
    expect(parsed.token).toBe('[REDACTED_BY_SECURITY_GATE]');
    expect(parsed.apiKey).toBe('[REDACTED_BY_SECURITY_GATE]');

    // Không match vắt ngang 2 cột trong bảng pandas (phone + 3 spaces + year) thành thẻ tín dụng giả
    const tableOut = JSON.stringify({
      stdout: '0 DH-2026-0001 HOANG AN 0826-441-582   2026-12-06 website',
    });
    const parsedTable = JSON.parse(
      PiiScrubberUtil.scrubTextOrJson(tableOut, { secretsOnly: true }),
    ) as { stdout: string };
    expect(parsedTable.stdout).toContain('0826-441-582   2026-12-06');
    expect(parsedTable.stdout).not.toContain('****-****-****');
  });
});
