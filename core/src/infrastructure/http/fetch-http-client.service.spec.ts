import { ExternalHttpError } from '../../contracts/http/external-http-client.interface';
import { FetchHttpClientService } from './fetch-http-client.service';

describe('FetchHttpClientService', () => {
  const originalFetch = global.fetch;
  let service: FetchHttpClientService;
  let mockFetch: jest.Mock;

  beforeEach(() => {
    service = new FetchHttpClientService();
    mockFetch = jest.fn();
    global.fetch = mockFetch as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('appends query params, headers, and parses JSON response', async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    const res = await service.requestJson<{ ok: boolean }>({
      url: 'https://api.example.test/items',
      query: { owner_id: 'u-1', optional: undefined },
      headers: { 'X-Api-Key': 'k-1' },
    });

    expect(res).toEqual({ ok: true });
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.example.test/items?owner_id=u-1',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Accept: 'application/json',
          'X-Api-Key': 'k-1',
        }),
      }),
    );
  });

  it('retries idempotent GET on 503 up to retryAttempts and succeeds', async () => {
    mockFetch
      .mockResolvedValueOnce(
        new Response('Service Unavailable', {
          status: 503,
          statusText: 'Service Unavailable',
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ready: true }), { status: 200 }),
      );

    const res = await service.requestJson<{ ready: boolean }>({
      url: 'https://api.example.test/health',
      retryAttempts: 2,
    });

    expect(res).toEqual({ ready: true });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('does not retry POST requests and throws ExternalHttpError on non-2xx', async () => {
    mockFetch.mockResolvedValueOnce(
      new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' }),
    );

    await expect(
      service.requestJson({
        url: 'https://api.example.test/submit',
        method: 'POST',
        body: { count: 1 },
        retryAttempts: 3,
      }),
    ).rejects.toThrow(ExternalHttpError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('downloads binary response via requestBuffer and retries on transient 503', async () => {
    mockFetch
      .mockResolvedValueOnce(
        new Response('Busy', { status: 503, statusText: 'Service Unavailable' }),
      )
      .mockResolvedValueOnce(
        new Response(Buffer.from('hello-binary'), { status: 200 }),
      );

    const buf = await service.requestBuffer({
      url: 'https://api.example.test/files/doc.csv',
      retryAttempts: 2,
    });

    expect(buf.toString('utf8')).toBe('hello-binary');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
