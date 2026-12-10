import { Injectable, Logger } from '@nestjs/common';
import {
  CACHE,
  PROVIDER_DESCRIPTIONS,
  SYSTEM_MCP_PROVIDERS,
} from '@agent/core/constants';
import { AGENT_REGISTRY } from '../../infrastructure/tools/dynamic/agents.registry';
import { AvailableAgentDto } from '../../contracts/dtos/supervisor.dto';
import { CachedService } from '../../infrastructure/redis/cached.service';
import { McpAuthClientService } from '../../infrastructure/tools/mcp/mcp-auth-client.service';
import { McpCatalogClientService } from '../../infrastructure/tools/mcp/mcp-catalog-client.service';
import { DynamicProviderService } from '../../infrastructure/tools/dynamic/dynamic-provider.service';
import { buildDynamicAgentDescription } from '../supervisor/utils/supervisor-guidance-prompt.util';

/**
 * AgentDiscoveryService
 *
 * Dịch vụ khám phá & nạp danh sách Agents/Providers khả dụng của người dùng.
 * Độc lập, dùng chung cho toàn bộ Orchestration Engine (TurnResolver, AutonomousEngine, Supervisor).
 * Tích hợp Redis Singleflight Cache qua CachedService với Jitter TTL chuẩn từ cache.constant.ts.
 */
@Injectable()
export class AgentDiscoveryService {
  private readonly logger = new Logger(AgentDiscoveryService.name);

  constructor(
    private readonly mcpAuthClient: McpAuthClientService,
    private readonly dynamicProviderDb: DynamicProviderService,
    private readonly cachedService: CachedService,
    private readonly catalogClient: McpCatalogClientService,
  ) {}

  /**
   * Khám phá toàn bộ Agent khả dụng cho người dùng (Static MCP + Dynamic OpenAPI + System Sandbox).
   * Tự động cache qua Redis bằng Singleflight pattern để triệt tiêu tải DB.
   */
  async getAvailableAgents(
    userId: string,
    workspaceId?: string,
    allowedProviders?: readonly string[],
  ): Promise<AvailableAgentDto[]> {
    const cacheKey = CACHE.AGENTS.KEYS.AVAILABLE(userId, workspaceId ?? 'default');

    const baseAgents = await this.cachedService.getOrSetDetail<AvailableAgentDto[]>(
      cacheKey,
      CACHE.AGENTS.SETTINGS.AVAILABLE_TTL,
      () => this.fetchAgentsFromSources(userId, workspaceId),
    );
    if (!allowedProviders || allowedProviders.length === 0) {
      return baseAgents;
    }

    const delegatedAgents = await this.resolveDelegatedAgents(
      allowedProviders,
      baseAgents,
    );
    return delegatedAgents.length > 0
      ? [...baseAgents, ...delegatedAgents]
      : baseAgents;
  }

  /**
   * Trả về thông tin của một Agent tĩnh duy nhất (nếu có trong AGENT_REGISTRY).
   */
  getSingleAgent(provider: string): AvailableAgentDto[] {
    if (!AGENT_REGISTRY[provider]) return [];
    return [
      {
        provider,
        label: AGENT_REGISTRY[provider].label,
        description: PROVIDER_DESCRIPTIONS[provider] ?? '',
      },
    ];
  }

  /**
   * Xóa cache agent khi có sự kiện kết nối/ngắt kết nối provider mới
   */
  async invalidateCache(userId: string, workspaceId?: string): Promise<void> {
    const cacheKey = CACHE.AGENTS.KEYS.AVAILABLE(userId, workspaceId ?? 'default');
    await this.cachedService.invalidateDetail(cacheKey);
    this.logger.log(`Đã xóa cache agents cho user ${userId} (workspace=${workspaceId ?? 'default'})`);
  }

  private async fetchAgentsFromSources(
    userId: string,
    _workspaceId?: string,
  ): Promise<AvailableAgentDto[]> {
    const [statuses, dynamicEntities, catalogMap] = await Promise.all([
      this.mcpAuthClient.getConnectionStatus(userId),
      this.dynamicProviderDb.getProvidersByUser(userId),
      this.catalogClient.getProviderMap(),
    ]);

    // 1. Static MCP Agents (ưu tiên metadata từ mcp_server /providers)
    const staticAgents: AvailableAgentDto[] = statuses
      .filter(
        (status) =>
          status.is_connected &&
          (AGENT_REGISTRY[status.provider_id]?.endpoint ||
            catalogMap.has(status.provider_id)),
      )
      .map((status) => {
        const catalogEntry = catalogMap.get(status.provider_id);
        return {
          provider: status.provider_id,
          label:
            catalogEntry?.label ||
            AGENT_REGISTRY[status.provider_id]?.label ||
            status.provider_id,
          description:
            catalogEntry?.description ||
            PROVIDER_DESCRIPTIONS[status.provider_id] ||
            '',
        };
      });

    // 2. Dynamic OpenAPI Agents
    const dynamicAgents: AvailableAgentDto[] = dynamicEntities.map((entity) => ({
      provider: entity.id,
      label: entity.name,
      description:
        entity.description ||
        buildDynamicAgentDescription(entity.name, entity.specUrl),
    }));

    // 3. System Utility Agents (Compute/Code sandbox + system providers)
    const systemAgents = this.getSystemAgents(catalogMap);

    return [...staticAgents, ...systemAgents, ...dynamicAgents];
  }

  private async resolveDelegatedAgents(
    allowedProviders: readonly string[],
    existingAgents: readonly AvailableAgentDto[],
  ): Promise<AvailableAgentDto[]> {
    const existingSet = new Set(existingAgents.map((a) => a.provider));
    const catalogMap = await this.catalogClient.getProviderMap();
    const resolved: AvailableAgentDto[] = [];

    for (const providerId of allowedProviders) {
      if (existingSet.has(providerId)) continue;
      const entry = catalogMap.get(providerId);
      if (entry?.authType !== 'delegated') continue;
      existingSet.add(providerId);
      resolved.push({
        provider: entry.id,
        label: entry.label || entry.id,
        description: entry.description || '',
      });
    }
    return resolved;
  }

  private getSystemAgents(
    catalogMap: ReadonlyMap<
      string,
      { label: string; description: string; authType: string }
    >,
  ): AvailableAgentDto[] {
    const systemProviders = new Set<string>(SYSTEM_MCP_PROVIDERS);
    for (const [id, entry] of catalogMap.entries()) {
      if (entry.authType === 'system') {
        systemProviders.add(id);
      }
    }

    return Array.from(systemProviders)
      .filter(
        (provider) =>
          Boolean(AGENT_REGISTRY[provider]?.endpoint) ||
          catalogMap.has(provider),
      )
      .map((provider) => {
        const catalogEntry = catalogMap.get(provider);
        return {
          provider,
          label:
            catalogEntry?.label ||
            AGENT_REGISTRY[provider]?.label ||
            provider,
          description:
            catalogEntry?.description || PROVIDER_DESCRIPTIONS[provider] || '',
        };
      });
  }
}
