import { ExternalHttpError } from '../../../contracts/http/external-http-client.interface';

const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);
const MAX_ERROR_SNIPPET_CHARS = 300;

export function buildUrlWithQuery(
  rawUrl: string,
  query?: Record<string, string | number | boolean | undefined>,
): string {
  if (!query) return rawUrl;
  const parsed = new URL(rawUrl);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) {
      parsed.searchParams.set(key, String(value));
    }
  }
  return parsed.toString();
}

export function buildRequestHeaders(
  headers?: Record<string, string | undefined>,
  hasBody?: boolean,
): Record<string, string> {
  const normalized: Record<string, string> = { Accept: 'application/json' };
  if (hasBody) {
    normalized['Content-Type'] = 'application/json';
  }
  if (!headers) return normalized;
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) {
      normalized[key] = value;
    }
  }
  return normalized;
}

export function buildCombinedTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return externalSignal
    ? AbortSignal.any([externalSignal, timeoutSignal])
    : timeoutSignal;
}

export function isRetryableExternalHttpError(error: unknown): boolean {
  if (error instanceof ExternalHttpError) {
    return (
      error.statusCode === undefined ||
      RETRYABLE_HTTP_STATUSES.has(error.statusCode)
    );
  }
  return false;
}

export function sanitizeUrlForLog(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl;
  }
}

export function parseJsonResponseOrThrow<TResponse>(
  rawText: string,
  method: string,
  targetUrl: string,
  status: number,
): TResponse {
  if (!rawText.trim()) {
    return undefined as TResponse;
  }
  try {
    return JSON.parse(rawText) as TResponse;
  } catch {
    throw new ExternalHttpError(
      `HTTP ${method} ${sanitizeUrlForLog(targetUrl)} trả về JSON không hợp lệ`,
      targetUrl,
      status,
      rawText.slice(0, MAX_ERROR_SNIPPET_CHARS),
    );
  }
}

export function truncateErrorSnippet(rawText: string): string {
  return rawText.slice(0, MAX_ERROR_SNIPPET_CHARS);
}
