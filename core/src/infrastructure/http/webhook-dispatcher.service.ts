import { createHmac } from 'crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { assertSafeExternalUrl } from '../../common/network/safe-external-url.util';
import {
  EXTERNAL_HTTP_CLIENT,
  type IExternalHttpClient,
} from '../../contracts/http/external-http-client.interface';
import type { HeadlessRunWebhookPayload } from '../../contracts/runs/headless-run.interface';

const WEBHOOK_TIMEOUT_MS = 8_000;

/**
 * Gửi webhook callback có chữ ký HMAC-SHA256 và kiểm tra URL chống SSRF
 * cho các Headless Run chạy ngầm (`run.completed`, `run.failed`, `run.approval_required`, `run.auth_required`).
 */
@Injectable()
export class WebhookDispatcherService {
  private readonly logger = new Logger(WebhookDispatcherService.name);

  constructor(
    @Inject(EXTERNAL_HTTP_CLIENT)
    private readonly httpClient: IExternalHttpClient,
  ) {}

  async dispatch(
    callbackUrl: string,
    payload: HeadlessRunWebhookPayload,
    secret = process.env.RUN_WEBHOOK_SECRET,
  ): Promise<void> {
    await assertSafeExternalUrl(callbackUrl);
    const serialized = JSON.stringify(payload);
    const headers: Record<string, string> = {
      'X-Agent-Event': payload.event,
    };
    if (secret) {
      const signature = createHmac('sha256', secret)
        .update(serialized)
        .digest('hex');
      headers['X-Agent-Signature'] = `sha256=${signature}`;
    }

    await this.httpClient.requestJson({
      url: callbackUrl,
      method: 'POST',
      headers,
      body: payload,
      timeoutMs: WEBHOOK_TIMEOUT_MS,
    });
    this.logger.log(
      `Webhook ${payload.event} đã gửi thành công cho run=${payload.runId}`,
    );
  }
}
