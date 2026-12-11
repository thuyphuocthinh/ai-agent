import { createHmac } from 'crypto';
import * as dns from 'node:dns/promises';
import type { IExternalHttpClient } from '../../contracts/http/external-http-client.interface';
import { WebhookDispatcherService } from './webhook-dispatcher.service';

jest.mock('node:dns/promises');

describe('WebhookDispatcherService', () => {
  let httpClient: jest.Mocked<IExternalHttpClient>;
  let service: WebhookDispatcherService;

  beforeEach(() => {
    httpClient = {
      requestJson: jest.fn().mockResolvedValue({
        status: 200,
        headers: {},
        data: { ok: true },
      }),
    };
    service = new WebhookDispatcherService(httpClient);
  });

  afterEach(() => jest.clearAllMocks());

  it('validates external URL, signs payload with HMAC-SHA256, and posts webhook', async () => {
    (dns.lookup as unknown as jest.Mock).mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);

    const payload = {
      event: 'run.completed' as const,
      runId: 'run-1',
      sessionId: 'sess-1',
      status: 'completed' as const,
      text: 'Báo cáo xong',
      timestamp: '2026-12-11T08:00:00.000Z',
    };
    const secret = 'top-secret';
    const expectedSig = createHmac('sha256', secret)
      .update(JSON.stringify(payload))
      .digest('hex');

    await service.dispatch('https://hooks.example.com/agent', payload, secret);

    expect(httpClient.requestJson).toHaveBeenCalledWith({
      url: 'https://hooks.example.com/agent',
      method: 'POST',
      headers: {
        'X-Agent-Event': 'run.completed',
        'X-Agent-Signature': `sha256=${expectedSig}`,
      },
      body: payload,
      timeoutMs: 8000,
    });
  });

  it('blocks SSRF callback URLs before issuing any HTTP request', async () => {
    await expect(
      service.dispatch(
        'http://127.0.0.1:8080/internal',
        {
          event: 'run.failed',
          runId: 'run-2',
          sessionId: 'sess-2',
          status: 'failed',
          error: 'boom',
          timestamp: '2026-12-11T08:00:00.000Z',
        },
        'secret',
      ),
    ).rejects.toThrow(/SSRF blocked/);

    expect(httpClient.requestJson).not.toHaveBeenCalled();
  });
});
