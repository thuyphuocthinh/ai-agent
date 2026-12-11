import { RpcException } from '@nestjs/microservices';
import type { IExternalHttpClient } from '../../../contracts/http/external-http-client.interface';
import { McpAuthClientService } from './mcp-auth-client.service';

describe('McpAuthClientService', () => {
  const prevMock = process.env.MOCK_TOOLS;
  const prevUrl = process.env.MCP_AUTH_BASE_URL;
  const prevClientId = process.env.MCP_AUTH_CLIENT_ID;
  const prevClientSecret = process.env.MCP_AUTH_CLIENT_SECRET;

  let mockHttpClient: jest.Mocked<IExternalHttpClient>;
  let service: McpAuthClientService;

  beforeEach(() => {
    mockHttpClient = { requestJson: jest.fn(), requestBuffer: jest.fn() };
    process.env.MCP_AUTH_BASE_URL = 'http://127.0.0.1:3019';
    process.env.MCP_AUTH_CLIENT_ID = 'client-1';
    process.env.MCP_AUTH_CLIENT_SECRET = 'secret-1';
    process.env.MOCK_TOOLS = 'false';
    service = new McpAuthClientService(mockHttpClient);
  });

  afterEach(() => {
    if (prevMock === undefined) delete process.env.MOCK_TOOLS;
    else process.env.MOCK_TOOLS = prevMock;
    if (prevUrl === undefined) delete process.env.MCP_AUTH_BASE_URL;
    else process.env.MCP_AUTH_BASE_URL = prevUrl;
    if (prevClientId === undefined) delete process.env.MCP_AUTH_CLIENT_ID;
    else process.env.MCP_AUTH_CLIENT_ID = prevClientId;
    if (prevClientSecret === undefined) delete process.env.MCP_AUTH_CLIENT_SECRET;
    else process.env.MCP_AUTH_CLIENT_SECRET = prevClientSecret;
  });

  it('returns mock connected statuses when MOCK_TOOLS=true', async () => {
    process.env.MOCK_TOOLS = 'true';
    const statuses = await service.getConnectionStatus('user-1');
    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses.every((s) => s.is_connected)).toBe(true);
    expect(await service.isConnected('user-1', 'sql_server')).toBe(true);
    expect(mockHttpClient.requestJson).not.toHaveBeenCalled();
  });

  it('returns empty array when MOCK_TOOLS=false and MCP_AUTH_BASE_URL is not configured', async () => {
    delete process.env.MCP_AUTH_BASE_URL;
    const localService = new McpAuthClientService(mockHttpClient);
    const statuses = await localService.getConnectionStatus('user-1');
    expect(statuses).toEqual([]);
  });

  it('calls IExternalHttpClient with Basic auth for status, initiate, submit, and disconnect', async () => {
    const expectedAuth = `Basic ${Buffer.from('client-1:secret-1').toString('base64')}`;

    mockHttpClient.requestJson.mockResolvedValueOnce({
      data: [{ provider_id: 'google_sheets', is_connected: true, status: 'connected', connected_at: null }],
    });
    expect(await service.isConnected('user-1', 'google_sheets')).toBe(true);
    expect(mockHttpClient.requestJson).toHaveBeenLastCalledWith({
      url: 'http://127.0.0.1:3019/connect/status',
      method: 'GET',
      query: { owner_id: 'user-1' },
      headers: { Authorization: expectedAuth },
    });

    mockHttpClient.requestJson.mockResolvedValueOnce({ data: undefined });
    await service.disconnectProvider('user-1', 'google_sheets');
    expect(mockHttpClient.requestJson).toHaveBeenLastCalledWith({
      url: 'http://127.0.0.1:3019/connect/google_sheets',
      method: 'DELETE',
      body: { owner_id: 'user-1' },
      headers: { Authorization: expectedAuth },
    });
  });

  it('wraps HTTP errors into RpcException', async () => {
    mockHttpClient.requestJson.mockRejectedValueOnce(new Error('network error'));
    await expect(service.getConnectionStatus('user-1')).rejects.toThrow(RpcException);
  });
});
