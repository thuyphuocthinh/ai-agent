import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import type { McpProviderCatalogItem } from '../../../contracts/tools/mcp-catalog.interface';
import { AGENT_REGISTRY } from '../dynamic/agents.registry';

const CATALOG_CACHE_TTL_MS = 60_000;
const CATALOG_FETCH_TIMEOUT_MS = 3_000;

@Injectable()
export class McpCatalogClientService {
  private readonly logger = new Logger(McpCatalogClientService.name);
  private cachedItems: McpProviderCatalogItem[] | null = null;
  private cachedAt = 0;
  private inFlight: Promise<McpProviderCatalogItem[]> | null = null;

  clearCache(): void {
    this.cachedItems = null;
    this.cachedAt = 0;
    this.inFlight = null;
  }

  /**
   * Xác định origin của mcp_server từ MCP_SERVER_BASE_URL hoặc bất kỳ biến AGENT_*_URL
   * nào trỏ tới /mcp/<domain>.
   */
  resolveBaseUrl(): string | undefined {
    const explicit = process.env.MCP_SERVER_BASE_URL?.trim();
    if (explicit) return explicit.replace(/\/+$/, '');

    for (const entry of Object.values(AGENT_REGISTRY)) {
      const endpoint = entry.endpoint?.trim();
      if (!endpoint || !/\/mcp\/[^/]+$/i.test(endpoint)) continue;
      try {
        return new URL(endpoint).origin;
      } catch {
        // Bỏ qua URL không hợp lệ (VD mock://...)
      }
    }
    return undefined;
  }

  async getProviders(): Promise<McpProviderCatalogItem[]> {
    if (process.env.MOCK_TOOLS === 'true') {
      return [];
    }
    if (this.cachedItems && Date.now() - this.cachedAt < CATALOG_CACHE_TTL_MS) {
      return this.cachedItems;
    }
    if (this.inFlight) {
      return this.inFlight;
    }

    this.inFlight = this.fetchCatalog().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  async getProviderMap(): Promise<ReadonlyMap<string, McpProviderCatalogItem>> {
    const list = await this.getProviders();
    return new Map(list.map((item) => [item.id, item]));
  }

  async resolveEndpoint(providerId: string): Promise<string | undefined> {
    const staticEndpoint = AGENT_REGISTRY[providerId]?.endpoint;
    if (staticEndpoint) return staticEndpoint;

    const baseUrl = this.resolveBaseUrl();
    if (!baseUrl) return undefined;

    const map = await this.getProviderMap();
    const item = map.get(providerId);
    if (!item?.endpointPath) return undefined;

    const path = item.endpointPath.startsWith('/')
      ? item.endpointPath
      : `/${item.endpointPath}`;
    return `${baseUrl}${path}`;
  }

  private async fetchCatalog(): Promise<McpProviderCatalogItem[]> {
    const baseUrl = this.resolveBaseUrl();
    if (!baseUrl) {
      return [];
    }

    try {
      const res = await axios.get<{ providers?: McpProviderCatalogItem[] }>(
        `${baseUrl}/providers`,
        {
          timeout: CATALOG_FETCH_TIMEOUT_MS,
          headers: {
            'X-Internal-Api-Key': process.env.MCP_SERVER_INTERNAL_API_KEY ?? '',
          },
        },
      );
      const list = Array.isArray(res.data?.providers) ? res.data.providers : [];
      this.cachedItems = list;
      this.cachedAt = Date.now();
      return list;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Không thể nạp catalog /providers từ mcp_server (${baseUrl}): ${message}`,
      );
      return this.cachedItems ?? [];
    }
  }
}
