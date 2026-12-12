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
import { McpProviderCatalogItem } from '../../contracts/tools/mcp-catalog.interface';
import { buildDynamicAgentDescription } from '../supervisor/utils/supervisor-guidance-prompt.util';

const GENERIC_PROVIDER_TOKENS = new Set([
  'google',
  'api',
  'mcp',
  'tool',
  'tools',
  'ops',
  'app',
  'service',
]);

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
   * Trả về các OAuth2 provider CHƯA kết nối nhưng được nhắc tới trong prompt
   * để LLM thấy schema tool, chạm ProviderPreflightGuard và dừng ở checkpoint AUTH_REQUIRED.
   */
  async resolvePromptMentionedUnconnectedAgents(
    userId: string,
    prompt: string,
    existingAgents: readonly AvailableAgentDto[],
    workspaceId?: string,
  ): Promise<AvailableAgentDto[]> {
    const normalizedPrompt = prompt.trim().toLowerCase();
    if (!normalizedPrompt) return [];

    const existingSet = new Set(existingAgents.map((a) => a.provider));
    const cacheKey = CACHE.AGENTS.KEYS.UNCONNECTED_OAUTH(
      userId,
      workspaceId ?? 'default',
    );
    const unconnected = await this.cachedService.getOrSetDetail<
      AvailableAgentDto[]
    >(cacheKey, CACHE.AGENTS.SETTINGS.AVAILABLE_TTL, () =>
      this.fetchUnconnectedOAuthCatalog(userId),
    );

    return unconnected.filter(
      (candidate) =>
        !existingSet.has(candidate.provider) &&
        this.matchesPromptCandidate(normalizedPrompt, candidate),
    );
  }

  /**
   * Xóa cache agent khi có sự kiện kết nối/ngắt kết nối provider mới
   */
  async invalidateCache(userId: string, workspaceId?: string): Promise<void> {
    const ws = workspaceId ?? 'default';
    await Promise.all([
      this.cachedService.invalidateDetail(CACHE.AGENTS.KEYS.AVAILABLE(userId, ws)),
      this.cachedService.invalidateDetail(
        CACHE.AGENTS.KEYS.UNCONNECTED_OAUTH(userId, ws),
      ),
    ]);
    this.logger.log(`Đã xóa cache agents cho user ${userId} (workspace=${ws})`);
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
          this.hasProviderEndpointOrCatalog(status.provider_id, catalogMap),
      )
      .map((status) => this.buildCatalogAgentDto(status.provider_id, catalogMap));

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

  private async fetchUnconnectedOAuthCatalog(
    userId: string,
  ): Promise<AvailableAgentDto[]> {
    const [statuses, catalogMap] = await Promise.all([
      this.mcpAuthClient.getConnectionStatus(userId),
      this.catalogClient.getProviderMap(),
    ]);

    const connectedIds = new Set(
      statuses.filter((s) => s.is_connected).map((s) => s.provider_id),
    );
    const candidateIds = new Set<string>();

    for (const status of statuses) {
      if (
        !status.is_connected &&
        this.hasProviderEndpointOrCatalog(status.provider_id, catalogMap)
      ) {
        candidateIds.add(status.provider_id);
      }
    }
    for (const [id, entry] of catalogMap.entries()) {
      if (!connectedIds.has(id) && entry.authType === 'oauth2') {
        candidateIds.add(id);
      }
    }

    return Array.from(candidateIds).map((providerId) => ({
      ...this.buildCatalogAgentDto(providerId, catalogMap),
      connected: false,
    }));
  }

  private hasProviderEndpointOrCatalog(
    providerId: string,
    catalogMap: ReadonlyMap<string, McpProviderCatalogItem>,
  ): boolean {
    return Boolean(
      AGENT_REGISTRY[providerId]?.endpoint || catalogMap.has(providerId),
    );
  }

  private buildCatalogAgentDto(
    providerId: string,
    catalogMap: ReadonlyMap<string, McpProviderCatalogItem>,
  ): AvailableAgentDto {
    const catalogEntry = catalogMap.get(providerId);
    return {
      provider: providerId,
      label:
        catalogEntry?.label || AGENT_REGISTRY[providerId]?.label || providerId,
      description:
        catalogEntry?.description || PROVIDER_DESCRIPTIONS[providerId] || '',
    };
  }

  private matchesPromptCandidate(
    normalizedPrompt: string,
    candidate: AvailableAgentDto,
  ): boolean {
    const rawTokens = [
      ...candidate.provider.toLowerCase().split(/[_-]+/),
      ...candidate.label.toLowerCase().split(/\s+/),
    ];
    const distinguishingTokens = new Set(
      rawTokens.filter(
        (token) => token.length >= 3 && !GENERIC_PROVIDER_TOKENS.has(token),
      ),
    );
    return Array.from(distinguishingTokens).some((token) =>
      normalizedPrompt.includes(token),
    );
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
