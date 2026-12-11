import type { IExternalHttpClient } from '../../../contracts/http/external-http-client.interface';
import { McpCatalogClientService } from './mcp-catalog-client.service';
import { AGENT_REGISTRY } from '../dynamic/agents.registry';

describe('McpCatalogClientService', () => {
  const prevBaseUrl = process.env.MCP_SERVER_BASE_URL;
  const prevMock = process.env.MOCK_TOOLS;
  const prevKey = process.env.MCP_SERVER_INTERNAL_API_KEY;
  const prevExtCatalogs = process.env.EXTERNAL_MCP_CATALOGS;
  const prevExtUrls = process.env.EXTERNAL_MCP_CATALOG_URLS;
  const prevCompute = AGENT_REGISTRY.compute?.endpoint;

  let mockHttpClient: jest.Mocked<IExternalHttpClient>;
  let service: McpCatalogClientService;

  beforeEach(() => {
    mockHttpClient = {
      requestJson: jest.fn(),
      requestBuffer: jest.fn(),
    };
    service = new McpCatalogClientService(mockHttpClient);
    delete process.env.MCP_SERVER_BASE_URL;
    delete process.env.EXTERNAL_MCP_CATALOGS;
    delete process.env.EXTERNAL_MCP_CATALOG_URLS;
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
    if (prevExtCatalogs === undefined) delete process.env.EXTERNAL_MCP_CATALOGS;
    else process.env.EXTERNAL_MCP_CATALOGS = prevExtCatalogs;
    if (prevExtUrls === undefined) delete process.env.EXTERNAL_MCP_CATALOG_URLS;
    else process.env.EXTERNAL_MCP_CATALOG_URLS = prevExtUrls;
    AGENT_REGISTRY.compute.endpoint = prevCompute;
  });

  it('derives baseUrl from AGENT_*_URL when MCP_SERVER_BASE_URL is not set', () => {
    expect(service.resolveBaseUrl()).toBe('http://127.0.0.1:3018');

    process.env.MCP_SERVER_BASE_URL = 'http://127.0.0.1:4008/';
    expect(service.resolveBaseUrl()).toBe('http://127.0.0.1:4008');
  });

  it('fetches /providers via IExternalHttpClient, caches result, and resolves endpoints', async () => {
    mockHttpClient.requestJson.mockResolvedValue({
      providers: [
        {
          id: 'google_docs',
          label: 'Google Docs Live',
          description: 'Dynamic description',
          authType: 'oauth2',
          endpointPath: '/mcp/google_docs',
        },
      ],
    });

    const first = await service.getProviders();
    const second = await service.getProviders();

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(mockHttpClient.requestJson).toHaveBeenCalledTimes(1);
    expect(mockHttpClient.requestJson).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'http://127.0.0.1:3018/providers',
        method: 'GET',
        headers: { 'X-Internal-Api-Key': 'secret-key' },
      }),
    );

    const resolvedDocs = await service.resolveEndpoint('google_docs');
    expect(resolvedDocs).toBe('http://127.0.0.1:3018/mcp/google_docs');
  });

  it('returns empty array without failing when mcp_server is unreachable', async () => {
    mockHttpClient.requestJson.mockRejectedValue(new Error('ECONNREFUSED'));

    const list = await service.getProviders();
    expect(list).toEqual([]);
  });

  it('merges external catalogs with per-source apiKey and unwraps NestJS data envelope', async () => {
    process.env.EXTERNAL_MCP_CATALOGS = JSON.stringify([
      {
        catalogUrl: 'http://127.0.0.1:4000/api/v1/internal/mcp/providers',
        apiKey: 'ecom-secret-key',
      },
    ]);
    mockHttpClient.requestJson.mockImplementation(async ({ url }) => {
      if (url.includes(':3018')) {
        return {
          providers: [
            {
              id: 'google_sheets',
              label: 'Google Sheets',
              description: 'Sheets',
              authType: 'oauth2',
              endpointPath: '/mcp/google_sheets',
            },
          ],
        };
      }
      return {
        statusCode: 200,
        message: 'Success',
        data: {
          providers: [
            {
              id: 'ecom_guest',
              label: 'Ecom Storefront Guest',
              description: 'Storefront public tools',
              authType: 'delegated',
              endpointPath: '/api/v1/internal/mcp/guest',
            },
          ],
        },
      };
    });

    const list = await service.getProviders();
    expect(list.map((p) => p.id)).toEqual(['google_sheets', 'ecom_guest']);
    expect(mockHttpClient.requestJson).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'http://127.0.0.1:4000/api/v1/internal/mcp/providers',
        method: 'GET',
        headers: { 'X-Internal-Api-Key': 'ecom-secret-key' },
      }),
    );

    const target = await service.resolveConnectionTarget('ecom_guest');
    expect(target).toEqual({
      endpoint: 'http://127.0.0.1:4000/api/v1/internal/mcp/guest',
      apiKey: 'ecom-secret-key',
    });
  });
});
