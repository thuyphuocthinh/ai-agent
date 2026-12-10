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
    const method = options.method ?? 'GET';
    const targetUrl = buildUrlWithQuery(options.url, options.query);
    const maxAttempts =
      method === 'GET' ? Math.max(1, options.retryAttempts ?? 1) : 1;

    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.executeAttempt<TResponse>(targetUrl, method, options);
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

  private async executeAttempt<TResponse>(
    targetUrl: string,
    method: string,
    options: ExternalHttpRequestOptions,
  ): Promise<TResponse> {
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

    const rawText = await response.text();
    if (!response.ok) {
      throw new ExternalHttpError(
        `HTTP ${method} ${sanitizeUrlForLog(targetUrl)} trả về ${response.status} ${response.statusText}`,
        targetUrl,
        response.status,
        truncateErrorSnippet(rawText),
      );
    }

    return parseJsonResponseOrThrow<TResponse>(
      rawText,
      method,
      targetUrl,
      response.status,
    );
  }
}
