import type { IExternalHttpClient } from '../../contracts/http/external-http-client.interface';
import type { TabularFileSchemaSummary } from '../../contracts/storage/tabular-manifest.interface';
import { RustTabularProfilerAdapter } from './rust-tabular-profiler.adapter';

describe('RustTabularProfilerAdapter', () => {
  let mockHttpClient: jest.Mocked<
    Pick<IExternalHttpClient, 'requestJson' | 'requestBuffer'>
  >;

  beforeEach(() => {
    delete process.env.RUST_SIDECAR_URL;
    mockHttpClient = {
      requestJson: jest.fn(),
      requestBuffer: jest.fn(),
    };
  });

  afterEach(() => {
    delete process.env.RUST_SIDECAR_URL;
    jest.restoreAllMocks();
  });

  it('returns null immediately without HTTP calls when RUST_SIDECAR_URL is unset', async () => {
    const adapter = new RustTabularProfilerAdapter(mockHttpClient);
    const result = await adapter.profileFile({
      turnId: 'turn-1',
      filename: 'orders.csv',
    });

    expect(result).toBeNull();
    expect(mockHttpClient.requestJson).not.toHaveBeenCalled();
  });

  it('posts /profile via IExternalHttpClient when RUST_SIDECAR_URL is configured', async () => {
    process.env.RUST_SIDECAR_URL = 'http://127.0.0.1:3020/';
    const expected: TabularFileSchemaSummary = {
      format: 'xls',
      sheetNames: ['Sheet1'],
      columns: ['id', 'amount'],
      rowCount: 120,
      sampleRows: [['1', '500']],
    };
    mockHttpClient.requestJson.mockResolvedValue(expected);

    const adapter = new RustTabularProfilerAdapter(mockHttpClient);
    const result = await adapter.profileFile({
      turnId: 'turn-1',
      filename: 'legacy.xls',
      maxSampleRows: 3,
    });

    expect(result).toEqual(expected);
    expect(mockHttpClient.requestJson).toHaveBeenCalledWith({
      url: 'http://127.0.0.1:3020/profile',
      method: 'POST',
      body: { turnId: 'turn-1', filename: 'legacy.xls', maxSampleRows: 3 },
      timeoutMs: 5000,
      signal: undefined,
    });

    await adapter.profileFile({
      turnId: 'turn-1',
      filename: 'scanned_invoice.pdf',
    });
    expect(mockHttpClient.requestJson).toHaveBeenLastCalledWith({
      url: 'http://127.0.0.1:3020/profile',
      method: 'POST',
      body: { turnId: 'turn-1', filename: 'scanned_invoice.pdf' },
      timeoutMs: 25000,
      signal: undefined,
    });
  });

  it('falls back to null when sidecar errors or returns malformed payload', async () => {
    process.env.RUST_SIDECAR_URL = 'http://127.0.0.1:3020';
    mockHttpClient.requestJson.mockRejectedValueOnce(new Error('ETIMEDOUT'));

    const adapter = new RustTabularProfilerAdapter(mockHttpClient);
    await expect(
      adapter.profileFile({ turnId: 'turn-1', filename: 'orders.csv' }),
    ).resolves.toBeNull();

    mockHttpClient.requestJson.mockResolvedValueOnce({ invalid: true });
    await expect(
      adapter.profileFile({ turnId: 'turn-1', filename: 'orders.csv' }),
    ).resolves.toBeNull();
  });
});
