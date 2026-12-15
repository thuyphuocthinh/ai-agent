import { Test, TestingModule } from '@nestjs/testing';
import { McpToolConnectorService } from './mcp-tool-connector.service';
import { MockToolConnectorService } from '../mock/mock-tool-connector.service';
import { CircuitBreakerService } from '../../resilience/circuit-breaker.service';
import { ProviderConcurrencyLimiterService } from '../../resilience/provider-concurrency-limiter.service';

import { AGENT_REGISTRY } from '../dynamic/agents.registry';

describe('Tool Connectors', () => {
  describe('MockToolConnectorService', () => {
    let service: MockToolConnectorService;

    beforeEach(() => {
      service = new MockToolConnectorService();
    });

    it('returns tools for sql_server provider', async () => {
      const tools = await service.getTools('sql_server');
      expect(tools.length).toBeGreaterThan(0);
      expect(tools.some((t) => t.name === 'read_query')).toBe(true);
    });

    it('returns all provider tools regardless of natural language prompt query', async () => {
      const tools = await service.getTools(
        'sql_server',
        'Tra cứu chi tiết đơn hàng 102 và lịch sử thanh toán tương ứng.',
      );
      expect(tools.length).toBeGreaterThan(0);
      expect(tools.some((t) => t.name === 'read_query')).toBe(true);
      expect(tools.some((t) => t.name === 'table_schema')).toBe(true);
    });

    it('executes mock query tool call successfully', async () => {
      const res = await service.callTool({
        provider: 'sql_server',
        name: 'read_query',
        args: { query: 'SELECT * FROM products' },
      });
      expect(res.isError).toBe(false);
      expect(res.content[0].type).toBe('text');
      expect(res.content[0].text).toContain('Giày thể thao');
    });

    it('returns mock resources', async () => {
      const resources = await service.getResources('sql_server');
      expect(resources.length).toBe(1);
      expect(resources[0].uri).toContain('mock://sql_server/schema');
    });
  });

  describe('McpToolConnectorService', () => {
    let connector: McpToolConnectorService;

    beforeEach(async () => {
      const mockCircuitBreaker = { run: jest.fn((key, fn) => fn()) };
      const mockLimiter = { run: jest.fn((key, limit, fn) => fn()) };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          McpToolConnectorService,
          { provide: CircuitBreakerService, useValue: mockCircuitBreaker },
          { provide: ProviderConcurrencyLimiterService, useValue: mockLimiter },
        ],
      }).compile();

      connector = module.get<McpToolConnectorService>(McpToolConnectorService);
    });

    it('should instantiate cleanly', () => {
      expect(connector).toBeDefined();
    });

    it('runs cache eviction methods without error', async () => {
      await expect(connector.evictIdleClients()).resolves.not.toThrow();
      expect(() => connector.evictStaleResourceCache()).not.toThrow();
    });

    describe('per-owner toolsCache and inFlightLists isolation (AC-10)', () => {
      const testProvider = 'test_generic_rbac_provider';

      afterEach(() => {
        delete AGENT_REGISTRY[testProvider];
        jest.restoreAllMocks();
      });

      it('isolates toolsCache and inFlightLists per ownerId when authHeader is active in runWithAuth', async () => {
        AGENT_REGISTRY[testProvider] = {
          label: 'Generic RBAC Provider',
          endpoint: 'http://localhost:9999/mcp',
        };

        const listToolsByOwner = jest.fn(async (ownerId?: string) =>
          ownerId === 'admin-1'
            ? [{ name: 'read_item', description: '', inputSchema: {} }, { name: 'delete_item', description: '', inputSchema: {} }]
            : [{ name: 'read_item', description: '', inputSchema: {} }],
        );

        const connectorWithPrivate = connector as unknown as {
          getClient: (provider: string, ownerId?: string) => Promise<{ listTools: () => Promise<{ tools: unknown[] }> }>;
        };
        jest
          .spyOn(connectorWithPrivate, 'getClient')
          .mockImplementation(async (_provider, ownerId) => ({
            listTools: async () => ({ tools: await listToolsByOwner(ownerId) }),
          }));

        const [staffTools, adminTools] = await Promise.all([
          connector.runWithAuth('Bearer staff-jwt', () =>
            connector.getTools(testProvider, undefined, undefined, undefined, 'staff-1'),
          ),
          connector.runWithAuth('Bearer admin-jwt', () =>
            connector.getTools(testProvider, undefined, undefined, undefined, 'admin-1'),
          ),
        ]);

        expect(staffTools.map((t) => t.name)).toEqual(['read_item']);
        expect(adminTools.map((t) => t.name)).toEqual(['read_item', 'delete_item']);
        expect(listToolsByOwner).toHaveBeenCalledTimes(2);

        // Same owner within 60s TTL hits cache without calling listTools again
        const staffCached = await connector.runWithAuth('Bearer staff-jwt-2', () =>
          connector.getTools(testProvider, undefined, undefined, undefined, 'staff-1'),
        );
        expect(staffCached.map((t) => t.name)).toEqual(['read_item']);
        expect(listToolsByOwner).toHaveBeenCalledTimes(2);
      });

      it('uses shared cache across owners when no authHeader and no per-owner toolListScope', async () => {
        AGENT_REGISTRY[testProvider] = {
          label: 'Shared Static Provider',
          endpoint: 'http://localhost:9999/mcp',
        };

        const listTools = jest.fn(async () => ({
          tools: [{ name: 'shared_tool', description: '', inputSchema: {} }],
        }));
        const connectorWithPrivate = connector as unknown as {
          getClient: (provider: string, ownerId?: string) => Promise<{ listTools: () => Promise<{ tools: unknown[] }> }>;
        };
        jest.spyOn(connectorWithPrivate, 'getClient').mockResolvedValue({ listTools });

        await connector.getTools(testProvider, undefined, undefined, undefined, 'user-a');
        await connector.getTools(testProvider, undefined, undefined, undefined, 'user-b');

        expect(listTools).toHaveBeenCalledTimes(1);
      });

      it('expires per-owner cache after 60s (TTL.TINY) while shared cache stays warm for 300s', async () => {
        AGENT_REGISTRY[testProvider] = {
          label: 'Scoped Provider',
          endpoint: 'http://localhost:9999/mcp',
          toolListScope: 'per-owner',
        };
        const sharedProvider = 'test_shared_provider';
        AGENT_REGISTRY[sharedProvider] = {
          label: 'Shared Provider',
          endpoint: 'http://localhost:9998/mcp',
        };

        let now = 1_000_000;
        jest.spyOn(Date, 'now').mockImplementation(() => now);

        const perOwnerFetch = jest.fn(async () => ({
          tools: [{ name: 't1', description: '', inputSchema: {} }],
        }));
        const sharedFetch = jest.fn(async () => ({
          tools: [{ name: 's1', description: '', inputSchema: {} }],
        }));

        const connectorWithPrivate = connector as unknown as {
          getClient: (provider: string, ownerId?: string) => Promise<{ listTools: () => Promise<{ tools: unknown[] }> }>;
        };
        jest
          .spyOn(connectorWithPrivate, 'getClient')
          .mockImplementation(async (provider) => ({
            listTools: provider === testProvider ? perOwnerFetch : sharedFetch,
          }));

        await connector.getTools(testProvider, undefined, undefined, undefined, 'owner-1');
        await connector.getTools(sharedProvider, undefined, undefined, undefined, 'owner-1');

        // Advance 61s: per-owner (60s) expires, shared (300s) remains cached
        now += 61_000;
        await connector.getTools(testProvider, undefined, undefined, undefined, 'owner-1');
        await connector.getTools(sharedProvider, undefined, undefined, undefined, 'owner-1');

        expect(perOwnerFetch).toHaveBeenCalledTimes(2);
        expect(sharedFetch).toHaveBeenCalledTimes(1);

        delete AGENT_REGISTRY[sharedProvider];
      });
    });

    describe('scrubToolResult JSON & provider awareness', () => {
      it('preserves sheetId 9-10 digit integers for google_sheets and preserves phone samples for compute', async () => {
        const connectorWithPrivate = connector as unknown as {
          scrubToolResult: (
            result: { content: { type: string; text: string }[]; isError: boolean },
            provider: string,
          ) => { content: { type: string; text: string }[] };
        };

        const sheetsRes = connectorWithPrivate.scrubToolResult(
          {
            isError: false,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  sheets: [
                    { sheetId: 705800044, title: 'Danh_Muc_SKU' },
                    { sheetId: 1161824058, title: 'Bao_Cao_Doi_Soat' },
                  ],
                }),
              },
            ],
          },
          'google_sheets',
        );
        const parsedSheets = JSON.parse(sheetsRes.content[0].text);
        expect(parsedSheets.sheets[0].sheetId).toBe(705800044);
        expect(parsedSheets.sheets[1].sheetId).toBe(1161824058);

        const computeRes = connectorWithPrivate.scrubToolResult(
          {
            isError: false,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  stdout: "row=('0826-441-582', '+84 929 218 732')\n",
                  exitCode: 0,
                }),
              },
            ],
          },
          'compute',
        );
        const parsedCompute = JSON.parse(computeRes.content[0].text);
        expect(parsedCompute.stdout).toContain('0826-441-582');
        expect(parsedCompute.stdout).toContain('+84 929 218 732');
      });
    });

    describe('X-Allowed-Providers AsyncLocalStorage propagation (AC-16)', () => {
      it('keeps shared cache when only allowedProviders is set without authHeader, and propagates context in callTool', async () => {
        const testProvider = 'test_allowed_scope_provider';
        AGENT_REGISTRY[testProvider] = {
          label: 'Scoped Provider',
          endpoint: 'http://localhost:9999/mcp',
        };

        const listTools = jest.fn(async () => ({
          tools: [{ name: 'read_item', description: '', inputSchema: {} }],
        }));
        const callToolSpy = jest.fn(async () => ({
          isError: false,
          content: [{ type: 'text', text: 'ok' }],
        }));
        const connectorInternal = connector as unknown as {
          getClient: (provider: string, ownerId?: string) => Promise<unknown>;
          callAuthStorage: {
            getStore: () => { authHeader?: string; allowedProviders?: readonly string[] } | undefined;
          };
        };

        let storeInsideRun: { authHeader?: string; allowedProviders?: readonly string[] } | undefined;
        jest.spyOn(connectorInternal, 'getClient').mockResolvedValue({
          listTools,
          callTool: async (req: unknown) => {
            storeInsideRun = connectorInternal.callAuthStorage.getStore();
            return callToolSpy(req);
          },
        });

        try {
          await connector.runWithAuth(
            undefined,
            () => connector.getTools(testProvider, undefined, undefined, undefined, 'user-1'),
            ['google_sheets'],
          );
          await connector.runWithAuth(
            undefined,
            () => connector.getTools(testProvider, undefined, undefined, undefined, 'user-2'),
            ['google_sheets'],
          );
          expect(listTools).toHaveBeenCalledTimes(1);

          await connector.callTool(
            { provider: testProvider, name: 'read_item', args: { id: 1 } },
            undefined,
            { authHeader: 'Bearer jwt-scope', allowedProviders: ['google_sheets', 'google_drive'] },
          );
          expect(storeInsideRun).toEqual({
            authHeader: 'Bearer jwt-scope',
            allowedProviders: ['google_sheets', 'google_drive'],
          });

          await connector.callTool({
            provider: testProvider,
            name: 'read_item',
            args: { id: 1 },
            conversationId: 'conv-header-1',
          });
          expect(storeInsideRun).toEqual({
            authHeader: undefined,
            allowedProviders: undefined,
            conversationId: 'conv-header-1',
          });
        } finally {
          delete AGENT_REGISTRY[testProvider];
          jest.restoreAllMocks();
        }
      });
    });

    describe('resilience retry safety', () => {
      it('does not retry when callTool throws a timeout error', async () => {
        const testProvider = '__test_timeout_provider__';
        AGENT_REGISTRY[testProvider] = {
          name: testProvider,
          description: 'test',
          endpoint: 'http://localhost:9998/mcp',
        };

        const callTool = jest
          .fn()
          .mockRejectedValue(new Error('MCP callTool() timeout sau 120s'));
        const listTools = jest.fn(async () => ({
          tools: [
            {
              name: 'read_item',
              description: '',
              inputSchema: {},
              annotations: { readOnlyHint: true },
            },
          ],
        }));

        const connectorInternal = connector as unknown as {
          getClient: (provider: string, ownerId?: string) => Promise<unknown>;
        };
        jest
          .spyOn(connectorInternal, 'getClient')
          .mockResolvedValue({ listTools, callTool });

        try {
          await connector.getTools(testProvider);
          await expect(
            connector.callTool({
              provider: testProvider,
              name: 'read_item',
              args: {},
            }),
          ).rejects.toThrow(/timeout/i);
          expect(callTool).toHaveBeenCalledTimes(1);
        } finally {
          delete AGENT_REGISTRY[testProvider];
          jest.restoreAllMocks();
        }
      });

      it('executes non-readOnly tools only once while retrying readOnlyHint=true tools up to 3 times', async () => {
        const testProvider = '__test_retry_policy_provider__';
        AGENT_REGISTRY[testProvider] = {
          name: testProvider,
          description: 'test',
          endpoint: 'http://localhost:9997/mcp',
        };

        const writeTool = jest
          .fn()
          .mockRejectedValue(new Error('ECONNRESET temporary network error'));
        const readTool = jest
          .fn()
          .mockRejectedValueOnce(new Error('ECONNRESET 1'))
          .mockRejectedValueOnce(new Error('ECONNRESET 2'))
          .mockResolvedValueOnce({
            isError: false,
            content: [{ type: 'text', text: 'recovered' }],
          });
        const callTool = jest.fn(async (req: { name: string }) => {
          if (req.name === 'write_item') {
            return writeTool(req);
          }
          return readTool(req);
        });
        const listTools = jest.fn(async () => ({
          tools: [
            {
              name: 'read_item',
              description: '',
              inputSchema: {},
              annotations: { readOnlyHint: true },
            },
            {
              name: 'write_item',
              description: '',
              inputSchema: {},
              annotations: { readOnlyHint: false },
            },
          ],
        }));

        const connectorInternal = connector as unknown as {
          getClient: (provider: string, ownerId?: string) => Promise<unknown>;
        };
        jest
          .spyOn(connectorInternal, 'getClient')
          .mockResolvedValue({ listTools, callTool });

        try {
          await connector.getTools(testProvider);
          await expect(
            connector.callTool({
              provider: testProvider,
              name: 'write_item',
              args: {},
            }),
          ).rejects.toThrow(/ECONNRESET/);
          expect(writeTool).toHaveBeenCalledTimes(1);

          const res = await connector.callTool({
            provider: testProvider,
            name: 'read_item',
            args: {},
          });
          expect(readTool).toHaveBeenCalledTimes(3);
          expect(res.content?.[0]?.text).toBe('recovered');
        } finally {
          delete AGENT_REGISTRY[testProvider];
          jest.restoreAllMocks();
        }
      });
    });
  });
});
