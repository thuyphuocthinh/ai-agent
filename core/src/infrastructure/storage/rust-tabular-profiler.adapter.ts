import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  EXTERNAL_HTTP_CLIENT,
  type IExternalHttpClient,
} from '../../contracts/http/external-http-client.interface';
import type {
  ITabularProfiler,
  TabularProfileRequest,
} from '../../contracts/storage/tabular-profiler.interface';
import type { TabularFileSchemaSummary } from '../../contracts/storage/tabular-manifest.interface';

const DEFAULT_PROFILE_TIMEOUT_MS = 5000;
const PDF_PROFILE_TIMEOUT_MS = 25000;

@Injectable()
export class RustTabularProfilerAdapter implements ITabularProfiler {
  private readonly logger = new Logger(RustTabularProfilerAdapter.name);

  constructor(
    @Optional()
    @Inject(EXTERNAL_HTTP_CLIENT)
    private readonly httpClient?: IExternalHttpClient,
  ) {}

  async profileFile(
    request: TabularProfileRequest,
    signal?: AbortSignal,
  ): Promise<TabularFileSchemaSummary | null> {
    const baseUrl = this.resolveBaseUrl();
    if (!baseUrl || !this.httpClient) {
      return null;
    }

    const timeoutMs = request.filename.toLowerCase().endsWith('.pdf')
      ? PDF_PROFILE_TIMEOUT_MS
      : DEFAULT_PROFILE_TIMEOUT_MS;

    try {
      const summary =
        await this.httpClient.requestJson<TabularFileSchemaSummary>({
          url: `${baseUrl}/profile`,
          method: 'POST',
          body: request,
          timeoutMs,
          signal,
        });
      if (!summary || typeof summary.format !== 'string') {
        return null;
      }
      return summary;
    } catch (err: unknown) {
      this.logger.warn(
        `Rust sidecar /profile fallback về TS profiler (${request.filename}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private resolveBaseUrl(): string | null {
    const raw = process.env.RUST_SIDECAR_URL?.trim();
    if (!raw) {
      return null;
    }
    return raw.replace(/\/+$/, '');
  }
}
