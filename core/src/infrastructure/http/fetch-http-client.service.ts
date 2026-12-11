import { Injectable, Logger } from '@nestjs/common';
import { abortableSleep } from '../../common/async/abortable-sleep.util';
import {
  ExternalHttpError,
  type ExternalHttpRequestOptions,
  type IExternalHttpClient,
} from '../../contracts/http/external-http-client.interface';
import {
  buildCombinedTimeoutSignal,
  buildRequestHeaders,
  buildUrlWithQuery,
  isRetryableExternalHttpError,
  parseJsonResponseOrThrow,
  sanitizeUrlForLog,
  truncateErrorSnippet,
} from './utils/fetch-http-client.util';

const DEFAULT_TIMEOUT_MS = 10_000;
const RETRY_BACKOFF_MS = 250;

/**
 * Adapter HTTP dùng native fetch của Node.js thay cho axios raw trong tầng service.
 */
@Injectable()
export class FetchHttpClientService implements IExternalHttpClient {
  private readonly logger = new Logger(FetchHttpClientService.name);

  async requestJson<TResponse>(
    options: ExternalHttpRequestOptions,
  ): Promise<TResponse> {
    const rawText = await this.executeWithRetry(options, (res) => res.text());
    return parseJsonResponseOrThrow<TResponse>(
      rawText,
      options.method ?? 'GET',
      buildUrlWithQuery(options.url, options.query),
      200,
    );
  }

  async requestBuffer(options: ExternalHttpRequestOptions): Promise<Buffer> {
    return this.executeWithRetry(
      {
        ...options,
        headers: { Accept: '*/*', ...options.headers },
      },
      async (res) => Buffer.from(await res.arrayBuffer()),
    );
  }

  private async executeWithRetry<T>(
    options: ExternalHttpRequestOptions,
    readBody: (res: Response) => Promise<T>,
  ): Promise<T> {
    const method = options.method ?? 'GET';
    const targetUrl = buildUrlWithQuery(options.url, options.query);
    const maxAttempts =
      method === 'GET' ? Math.max(1, options.retryAttempts ?? 1) : 1;

    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.executeAttempt(targetUrl, method, options, readBody);
      } catch (error: unknown) {
        lastError = error;
        if (attempt >= maxAttempts || !isRetryableExternalHttpError(error)) {
          throw error;
        }
        this.logger.warn(
          `HTTP ${method} ${sanitizeUrlForLog(targetUrl)} lỗi tạm thời (thử lại ${attempt}/${maxAttempts})`,
        );
        await abortableSleep(RETRY_BACKOFF_MS * attempt, options.signal);
      }
    }

    throw lastError;
  }

  private async executeAttempt<T>(
    targetUrl: string,
    method: string,
    options: ExternalHttpRequestOptions,
    readBody: (res: Response) => Promise<T>,
  ): Promise<T> {
    const headers = buildRequestHeaders(
      options.headers,
      options.body !== undefined,
    );
    const signal = buildCombinedTimeoutSignal(
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      options.signal,
    );

    let response: Response;
    try {
      response = await fetch(targetUrl, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ExternalHttpError(
        `HTTP ${method} ${sanitizeUrlForLog(targetUrl)} thất bại: ${message}`,
        targetUrl,
      );
    }

    if (!response.ok) {
      const rawText = await response.text().catch(() => '');
      throw new ExternalHttpError(
        `HTTP ${method} ${sanitizeUrlForLog(targetUrl)} trả về ${response.status} ${response.statusText}`,
        targetUrl,
        response.status,
        truncateErrorSnippet(rawText),
      );
    }

    return readBody(response);
  }
}
