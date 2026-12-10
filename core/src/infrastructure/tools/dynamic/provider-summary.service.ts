import { Injectable, Logger } from '@nestjs/common';
import { PROVIDER_DESCRIPTIONS, PROVIDER_LABELS } from '@agent/core/constants';
import { McpAuthClientService } from '../mcp/mcp-auth-client.service';
import { McpCatalogClientService } from '../mcp/mcp-catalog-client.service';
import { McpToolConnectorService } from '../mcp/mcp-tool-connector.service';
import { AGENT_REGISTRY } from './agents.registry';
import { ProviderStatusDto } from '../../../contracts/dtos/mcp-auth.dto';
import { ProviderSummaryDto } from '../../../contracts/dtos/orchestration.dto';
import { DynamicProviderService } from './dynamic-provider.service';

@Injectable()
export class ProviderSummaryService {
  private readonly logger = new Logger(ProviderSummaryService.name);

  constructor(
    private readonly mcpAuthClient: McpAuthClientService,
    private readonly mcpClient: McpToolConnectorService,
    private readonly dynamicProviderDb: DynamicProviderService,
    private readonly catalogClient: McpCatalogClientService,
  ) {}

  async getProviders(userId: string): Promise<ProviderSummaryDto[]> {
    const statuses = await this.mcpAuthClient.getConnectionStatus(userId);

    const [staticProviders, dynamicProviders] = await Promise.all([
      this.buildStaticProviderSummaries(statuses),
      this.buildDynamicProviderSummaries(userId),
    ]);

    return [...staticProviders, ...dynamicProviders];
  }

  private async buildStaticProviderSummaries(
    statuses: ProviderStatusDto[],
  ): Promise<ProviderSummaryDto[]> {
    const catalogMap = await this.catalogClient.getProviderMap();

    return Promise.all(
      statuses.map(async (status) => {
        const provider = status.provider_id;
        const catalogEntry = catalogMap.get(provider);
        let tools: ProviderSummaryDto['tools'] = [];
        let resources: ProviderSummaryDto['resources'] = [];
        let prompts: ProviderSummaryDto['prompts'] = [];

        if (AGENT_REGISTRY[provider]?.endpoint || catalogEntry) {
          try {
            [tools, resources, prompts] = await Promise.all([
              this.mcpClient.getTools(provider),
              this.mcpClient.getResources(provider),
              this.mcpClient.getPrompts(provider),
            ]);
          } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            this.logger.warn(
              `Failed to load MCP tools/resources/prompts for static provider "${provider}": ${msg}`,
            );
            tools = [];
            resources = [];
            prompts = [];
          }
        }

        return {
          provider,
          label: catalogEntry?.label || PROVIDER_LABELS[provider] || provider,
          description:
            catalogEntry?.description || PROVIDER_DESCRIPTIONS[provider] || '',
          isConnected: status.is_connected,
          connectedAt: status.connected_at,
          tools,
          resources,
          prompts,
        };
      }),
    );
  }

  private async buildDynamicProviderSummaries(
    userId: string,
  ): Promise<ProviderSummaryDto[]> {
    const dynamicEntities =
      await this.dynamicProviderDb.getProvidersByUser(userId);

    return Promise.all(
      dynamicEntities.map(async (entity) => {
        let tools: ProviderSummaryDto['tools'] = [];
        try {
          tools = await this.mcpClient.getTools(entity.id);
        } catch (error: unknown) {
          this.logger.warn(
            `Failed to load MCP tools for dynamic provider "${entity.id}": ${error instanceof Error ? error.message : String(error)}`,
          );
          tools = [];
        }

        return {
          provider: entity.id,
          label: entity.name,
          description:
            entity.description || `Custom Swagger API: ${entity.specUrl}`,
          isConnected: true,
          hasAuth: entity.hasAuth,
          authType: entity.authType,
          hasAccessToken: entity.hasAccessToken,
          hasRefreshToken: entity.hasRefreshToken,
          hasTokenUrl: entity.hasTokenUrl,
          isDynamic: true,
          tools,
          resources: [],
          prompts: [],
        };
      }),
    );
  }
}
