import { McpAuthClientService } from './mcp-auth-client.service';

describe('McpAuthClientService', () => {
  let service: McpAuthClientService;

  beforeEach(() => {
    service = new McpAuthClientService();
  });

  it('returns mock connected statuses when MOCK_TOOLS=true', async () => {
    process.env.MOCK_TOOLS = 'true';
    const statuses = await service.getConnectionStatus('user-1');
    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses.every((s) => s.is_connected)).toBe(true);
    expect(await service.isConnected('user-1', 'sql_server')).toBe(true);
  });

  it('returns empty array when MOCK_TOOLS=false and MCP_AUTH_BASE_URL is not configured', async () => {
    const prevMock = process.env.MOCK_TOOLS;
    const prevUrl = process.env.MCP_AUTH_BASE_URL;
    process.env.MOCK_TOOLS = 'false';
    delete process.env.MCP_AUTH_BASE_URL;
    const localService = new McpAuthClientService();
    const statuses = await localService.getConnectionStatus('user-1');
    expect(statuses).toEqual([]);
    process.env.MOCK_TOOLS = prevMock;
    if (prevUrl !== undefined) process.env.MCP_AUTH_BASE_URL = prevUrl;
  });
});
