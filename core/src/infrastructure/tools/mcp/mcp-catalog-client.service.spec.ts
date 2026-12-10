import axios from 'axios';
import { McpCatalogClientService } from './mcp-catalog-client.service';
import { AGENT_REGISTRY } from '../dynamic/agents.registry';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('McpCatalogClientService', () => {
  const prevBaseUrl = process.env.MCP_SERVER_BASE_URL;
  const prevMock = process.env.MOCK_TOOLS;
  const prevKey = process.env.MCP_SERVER_INTERNAL_API_KEY;
  const prevCompute = AGENT_REGISTRY.compute?.endpoint;

  let service: McpCatalogClientService;

  beforeEach(() => {
    service = new McpCatalogClientService();
    mockedAxios.get.mockReset();
    delete process.env.MCP_SERVER_BASE_URL;
    process.env.MOCK_TOOLS = 'false';
    process.env.MCP_SERVER_INTERNAL_API_KEY = 'secret-key';
    AGENT_REGISTRY.compute.endpoint = 'http://127.0.0.1:3018/mcp/compute';
  });

  afterEach(() => {
    if (prevBaseUrl === undefined) delete process.env.MCP_SERVER_BASE_URL;
    else process.env.MCP_SERVER_BASE_URL = prevBaseUrl;
    if (prevMock === undefined) delete process.env.MOCK_TOOLS;
    else process.env.MOCK_TOOLS = prevMock;
    if (prevKey === undefined) delete process.env.MCP_SERVER_INTERNAL_API_KEY;
    else process.env.MCP_SERVER_INTERNAL_API_KEY = prevKey;
    AGENT_REGISTRY.compute.endpoint = prevCompute;
  });

  it('derives baseUrl from AGENT_*_URL when MCP_SERVER_BASE_URL is not set', () => {
    expect(service.resolveBaseUrl()).toBe('http://127.0.0.1:3018');

    process.env.MCP_SERVER_BASE_URL = 'http://127.0.0.1:4008/';
    expect(service.resolveBaseUrl()).toBe('http://127.0.0.1:4008');
  });

  it('fetches /providers with X-Internal-Api-Key, caches result, and resolves endpoints', async () => {
    mockedAxios.get.mockResolvedValue({
      data: {
        providers: [
          {
            id: 'google_docs',
            label: 'Google Docs Live',
            description: 'Dynamic description',
            authType: 'oauth2',
            endpointPath: '/mcp/google_docs',
          },
        ],
      },
    });

    const first = await service.getProviders();
    const second = await service.getProviders();

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'http://127.0.0.1:3018/providers',
      expect.objectContaining({
        headers: { 'X-Internal-Api-Key': 'secret-key' },
      }),
    );

    const resolvedDocs = await service.resolveEndpoint('google_docs');
    expect(resolvedDocs).toBe('http://127.0.0.1:3018/mcp/google_docs');
  });

  it('returns empty array without failing when mcp_server is unreachable', async () => {
    mockedAxios.get.mockRejectedValue(new Error('ECONNREFUSED'));

    const list = await service.getProviders();
    expect(list).toEqual([]);
  });
});
