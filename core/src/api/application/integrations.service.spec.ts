import { DEFAULT_DEV_USER_ID } from '../../constants';
import { DEFAULT_INTEGRATION_OWNER_ID, IntegrationsService } from './integrations.service';
import { McpAuthClientService } from '../../infrastructure/tools/mcp/mcp-auth-client.service';
import type { McpCatalogClientService } from '../../infrastructure/tools/mcp/mcp-catalog-client.service';
import { NativeToolRegistryService } from '../../infrastructure/tools/native/native-tool-registry.service';

describe('IntegrationsService', () => {
  let service: IntegrationsService;
  let mockMcpAuthClient: jest.Mocked<McpAuthClientService>;
  let mockNativeRegistry: jest.Mocked<NativeToolRegistryService>;

  beforeEach(() => {
    mockMcpAuthClient = {
      getConnectionStatus: jest.fn().mockResolvedValue([
        {
          provider_id: 'github',
          is_connected: true,
          status: 'connected',
          connected_at: '2026-10-28T10:00:00Z',
        },
      ]),
      initiateConnect: jest.fn().mockResolvedValue({
        auth_url: 'https://github.com/login/oauth/authorize?state=123',
      }),
      submitCredentials: jest.fn().mockResolvedValue(undefined),
      disconnectProvider: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<McpAuthClientService>;

    mockNativeRegistry = {
      getAllTools: jest.fn().mockReturnValue([
        { name: 'db_query', description: 'Query DB', inputSchema: {} },
      ]),
    } as unknown as jest.Mocked<NativeToolRegistryService>;

    service = new IntegrationsService(mockMcpAuthClient, mockNativeRegistry);
  });

  describe('getStatuses', () => {
    it('should combine auth statuses with metadata and native tools', async () => {
      const statuses = await service.getStatuses('user-1');

      expect(mockMcpAuthClient.getConnectionStatus).toHaveBeenCalledWith('user-1');
      expect(statuses.length).toBeGreaterThan(0);

      const github = statuses.find((s) => s.providerId === 'github');
      expect(github?.isConnected).toBe(true);

      const drive = statuses.find((s) => s.providerId === 'google_drive');
      expect(drive?.type).toBe('oauth2');
      expect(drive?.isConnected).toBe(false);

      const sqlServer = statuses.find((s) => s.providerId === 'sql_server');
      expect(sqlServer?.fields?.length).toBeGreaterThan(0);

      const native = statuses.find((s) => s.providerId === 'native_business_db');
      expect(native?.isConnected).toBe(true);
    });

    it('should fallback gracefully when mcpAuthClient throws error', async () => {
      mockMcpAuthClient.getConnectionStatus.mockRejectedValue(new Error('Network error'));

      const statuses = await service.getStatuses('user-1');
      expect(statuses.length).toBeGreaterThan(0);
      const github = statuses.find((s) => s.providerId === 'github');
      expect(github?.isConnected).toBe(false);
    });

    it('maps catalog delegated providers dynamically while excluding system providers', async () => {
      const mockCatalog = {
        getProviders: jest.fn().mockResolvedValue([
          {
            id: 'delegated_browser',
            label: 'On-Demand Browser',
            description: 'Browse web portals on demand',
            authType: 'delegated',
            endpointPath: '/mcp/delegated_browser',
          },
          {
            id: 'compute',
            label: 'Python Compute',
            description: 'System sandbox',
            authType: 'system',
            endpointPath: '/mcp/compute',
          },
        ]),
      } as unknown as McpCatalogClientService;

      const withCatalog = new IntegrationsService(
        mockMcpAuthClient,
        mockNativeRegistry,
        mockCatalog,
      );
      const statuses = await withCatalog.getStatuses('user-1');

      const delegated = statuses.find((s) => s.providerId === 'delegated_browser');
      expect(delegated).toEqual(
        expect.objectContaining({
          providerId: 'delegated_browser',
          name: 'On-Demand Browser',
          type: 'delegated',
          isConnected: true,
          status: 'delegated',
        }),
      );
      expect(statuses.find((s) => s.providerId === 'compute')).toBeUndefined();
    });
  });

  describe('initiate', () => {
    it('should return form fields directly for form-type provider', async () => {
      const res = await service.initiate('sql_server', 'user-1');
      expect(res.provider).toBe('sql_server');
      expect(res.fields).toBeDefined();
      expect(mockMcpAuthClient.initiateConnect).not.toHaveBeenCalled();
    });

    it('should call mcpAuthClient for oauth-type provider', async () => {
      const res = await service.initiate('github', 'user-1');
      expect(mockMcpAuthClient.initiateConnect).toHaveBeenCalledWith({
        provider: 'github',
        ownerId: 'user-1',
      });
      expect(res.authUrl).toBe('https://github.com/login/oauth/authorize?state=123');
    });
  });

  describe('submitCredentials', () => {
    it('should delegate to mcpAuthClient', async () => {
      const res = await service.submitCredentials({
        provider: 'sql_server',
        ownerId: 'user-1',
        credentials: { host: 'localhost' },
      });

      expect(mockMcpAuthClient.submitCredentials).toHaveBeenCalledWith({
        provider: 'sql_server',
        ownerId: 'user-1',
        credentials: { host: 'localhost' },
      });
      expect(res.success).toBe(true);
    });
  });

  describe('disconnect', () => {
    it('should delegate to mcpAuthClient', async () => {
      const res = await service.disconnect('github', 'user-1');

      expect(mockMcpAuthClient.disconnectProvider).toHaveBeenCalledWith('user-1', 'github');
      expect(res.success).toBe(true);
    });
  });

  describe('default owner alignment', () => {
    it('dùng chung DEFAULT_DEV_USER_ID khi Playground không truyền ownerId', async () => {
      expect(DEFAULT_INTEGRATION_OWNER_ID).toBe(DEFAULT_DEV_USER_ID);

      await service.getStatuses();
      expect(mockMcpAuthClient.getConnectionStatus).toHaveBeenCalledWith(DEFAULT_DEV_USER_ID);

      await service.initiate('google_sheets');
      expect(mockMcpAuthClient.initiateConnect).toHaveBeenCalledWith({
        provider: 'google_sheets',
        ownerId: DEFAULT_DEV_USER_ID,
      });
    });
  });
});
