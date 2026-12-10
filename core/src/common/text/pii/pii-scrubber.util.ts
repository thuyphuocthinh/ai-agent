import { regex } from '@agent/core/constants';
import { StrictJsonObject, StrictJsonValue } from '../../types';

export interface PiiScrubOptions {
  /** Khi true: chỉ che secret/key nhạy cảm, JWT, Private Key, thẻ tín dụng — giữ nguyên text dữ liệu làm việc. */
  secretsOnly?: boolean;
}

/**
 * Utility class to scrub Personally Identifiable Information (PII) and sensitive data
 * from objects and strings before they are sent to external LLMs.
 */
export class PiiScrubberUtil {
  private static readonly SENSITIVE_KEYS = new Set([
    'password',
    'secret',
    'token',
    'apikey',
    'api_key',
    'access_token',
    'refresh_token',
    'cvv',
    'credit_card',
    'ssn',
    'authorization',
    'auth',
    'cookie',
    'session',
    'private_key',
  ]);

  private static readonly TECHNICAL_METADATA_KEYS = new Set([
    'id',
    'sku',
    'index',
    'rowcount',
    'columncount',
    'startrow',
    'endrow',
    'startcol',
    'endcol',
    'bytesize',
    'sizebytes',
    'size',
  ]);

  static scrub(
    data: StrictJsonValue,
    options?: PiiScrubOptions,
  ): StrictJsonValue {
    if (data === null || data === undefined) {
      return data;
    }

    if (typeof data === 'string') {
      return this.scrubString(data, options);
    }

    if (Array.isArray(data)) {
      return data.map((item) => this.scrub(item, options));
    }

    if (typeof data === 'object') {
      const scrubbedObj: StrictJsonObject = {};
      for (const [key, value] of Object.entries(data)) {
        if (this.isSensitiveKey(key)) {
          scrubbedObj[key] = '[REDACTED_BY_SECURITY_GATE]';
        } else if (this.isTechnicalIdKey(key)) {
          scrubbedObj[key] = value;
        } else {
          scrubbedObj[key] = this.scrub(value, options);
        }
      }
      return scrubbedObj;
    }

    return data;
  }

  /**
   * Scrub chuỗi văn bản có nhận diện JSON: nếu là JSON hợp lệ, parse rồi scrub theo cấu trúc
   * để bảo toàn JSON numbers/IDs và không làm hỏng cú pháp JSON.
   */
  static scrubTextOrJson(text: string, options?: PiiScrubOptions): string {
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as StrictJsonValue;
        const scrubbed = this.scrub(parsed, options);
        return JSON.stringify(scrubbed);
      } catch {
        // Không phải JSON hợp lệ — scrub dạng plain text
      }
    }
    return this.scrubString(text, options);
  }

  private static isSensitiveKey(key: string): boolean {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const sensitiveKey of this.SENSITIVE_KEYS) {
      if (normalizedKey.includes(sensitiveKey.replace(/[^a-z0-9]/g, ''))) {
        return true;
      }
    }
    return false;
  }

  private static isTechnicalIdKey(key: string): boolean {
    const lower = key.toLowerCase();
    if (this.TECHNICAL_METADATA_KEYS.has(lower.replace(/[^a-z0-9]/g, ''))) {
      return true;
    }
    return lower.endsWith('_id') || (key.length > 2 && key.endsWith('Id'));
  }

  private static scrubString(text: string, options?: PiiScrubOptions): string {
    let scrubbed = text;

    scrubbed = scrubbed.replace(regex.PII_CREDIT_CARD, (match) => {
      return '****-****-****-' + match.replace(/[^0-9]/g, '').slice(-4);
    });

    scrubbed = scrubbed.replace(regex.PII_JWT, '[JWT_TOKEN_REDACTED]');
    scrubbed = scrubbed.replace(regex.PII_PRIVATE_KEY, '[PRIVATE_KEY_REDACTED]');

    if (options?.secretsOnly) {
      return scrubbed;
    }

    scrubbed = scrubbed.replace(regex.PII_EMAIL, (match) => {
      const [local, domain] = match.split('@');
      if (local.length > 2) {
        return `${local[0]}***${local[local.length - 1]}@${domain}`;
      }
      return `***@${domain}`;
    });

    scrubbed = scrubbed.replace(regex.PII_SSN, '***-**-****');
    scrubbed = scrubbed.replace(regex.PII_PHONE, '[PHONE_REDACTED]');

    return scrubbed;
  }
}
