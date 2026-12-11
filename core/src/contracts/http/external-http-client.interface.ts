export const EXTERNAL_HTTP_CLIENT = Symbol.for('EXTERNAL_HTTP_CLIENT');

export type ExternalHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ExternalHttpRequestOptions {
  url: string;
  method?: ExternalHttpMethod;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string | undefined>;
  body?: unknown;
  timeoutMs?: number;
  /** Số lần thử tối đa (chỉ áp dụng retry cho GET khi lỗi mạng/429/5xx). */
  retryAttempts?: number;
  signal?: AbortSignal;
}

export class ExternalHttpError extends Error {
  constructor(
    message: string,
    public readonly url: string,
    public readonly statusCode?: number,
    public readonly responseSnippet?: string,
  ) {
    super(message);
    this.name = 'ExternalHttpError';
  }
}

export interface IExternalHttpClient {
  requestJson<TResponse>(options: ExternalHttpRequestOptions): Promise<TResponse>;
  requestBuffer(options: ExternalHttpRequestOptions): Promise<Buffer>;
}
