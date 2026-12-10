import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  EXTERNAL_HTTP_CLIENT,
  type IExternalHttpClient,
} from '../../../contracts/http/external-http-client.interface';
import type {
  ExternalMcpCatalogSource,
  McpCatalogConnectionTarget,
  McpProviderCatalogItem,
} from '../../../contracts/tools/mcp-catalog.interface';
import { AGENT_REGISTRY } from '../dynamic/agents.registry';
import {
  buildCatalogConnectionTarget,
  collectMcpCatalogSources,
  extractCatalogProviders,
  mergeCatalogEntries,
  resolvePrimaryMcpBaseUrl,
  tryExtractUrlOrigin,
  type ResolvedCatalogEntry,
} from './utils/mcp-catalog.util';

const CATALOG_CACHE_TTL_MS = 60_000;
const CATALOG_FETCH_TIMEOUT_MS = 3_000;

@Injectable()
export class McpCatalogClientService {
  private readonly logger = new Logger(McpCatalogClientService.name);
  private cachedEntries: ResolvedCatalogEntry[] | null = null;
  private cachedAt = 0;
  private inFlight: Promise<ResolvedCatalogEntry[]> | null = null;

  constructor(
    @Inject(EXTERNAL_HTTP_CLIENT)
    private readonly httpClient: IExternalHttpClient,
  ) {}

  clearCache(): void {
    this.cachedEntries = null;
    this.cachedAt = 0;
    this.inFlight = null;
  }

  resolveBaseUrl(): string | undefined {
    return resolvePrimaryMcpBaseUrl(
      process.env.MCP_SERVER_BASE_URL,
      Object.values(AGENT_REGISTRY),
    );
  }

  async getProviders(): Promise<McpProviderCatalogItem[]> {
    const entries = await this.getResolvedEntries();
    return entries.map((entry) => entry.item);
  }

  async getProviderMap(): Promise<ReadonlyMap<string, McpProviderCatalogItem>> {
    const list = await this.getProviders();
    return new Map(list.map((item) => [item.id, item]));
  }

  async resolveConnectionTarget(
    providerId: string,
  ): Promise<McpCatalogConnectionTarget | undefined> {
    const staticEndpoint = AGENT_REGISTRY[providerId]?.endpoint;
    if (staticEndpoint) return { endpoint: staticEndpoint };

    const entries = await this.getResolvedEntries();
    return buildCatalogConnectionTarget(
      entries.find((entry) => entry.item.id === providerId),
    );
  }

  async resolveEndpoint(providerId: string): Promise<string | undefined> {
    return (await this.resolveConnectionTarget(providerId))?.endpoint;
  }

  private async getResolvedEntries(): Promise<ResolvedCatalogEntry[]> {
    if (process.env.MOCK_TOOLS === 'true') return [];
    if (
      this.cachedEntries &&
      Date.now() - this.cachedAt < CATALOG_CACHE_TTL_MS
    ) {
      return this.cachedEntries;
    }
    if (this.inFlight) return this.inFlight;

    this.inFlight = this.fetchAllCatalogs().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async fetchAllCatalogs(): Promise<ResolvedCatalogEntry[]> {
    const sources = collectMcpCatalogSources({
      primaryBaseUrl: this.resolveBaseUrl(),
      primaryApiKey: process.env.MCP_SERVER_INTERNAL_API_KEY,
      externalCatalogsJson: process.env.EXTERNAL_MCP_CATALOGS,
      externalCatalogUrls: process.env.EXTERNAL_MCP_CATALOG_URLS,
      onInvalidJson: (msg) =>
        this.logger.warn(`EXTERNAL_MCP_CATALOGS JSON không hợp lệ: ${msg}`),
    });
    if (sources.length === 0) return [];

    const batches = await Promise.all(
      sources.map((source) => this.fetchSingleCatalog(source)),
    );
    const merged = mergeCatalogEntries(batches);

    if (merged.length > 0 || !this.cachedEntries) {
      this.cachedEntries = merged;
      this.cachedAt = Date.now();
    }
    return merged;
  }

  private async fetchSingleCatalog(
    source: ExternalMcpCatalogSource,
  ): Promise<ResolvedCatalogEntry[]> {
    const origin = tryExtractUrlOrigin(source.catalogUrl);
    if (!origin) {
      this.logger.warn(`Bỏ qua catalogUrl không hợp lệ: ${source.catalogUrl}`);
      return [];
    }

    const apiKey =
      source.apiKey ?? process.env.MCP_SERVER_INTERNAL_API_KEY ?? '';
    try {
      const payload = await this.httpClient.requestJson<unknown>({
        url: source.catalogUrl,
        method: 'GET',
        timeoutMs: CATALOG_FETCH_TIMEOUT_MS,
        headers: { 'X-Internal-Api-Key': apiKey },
      });
      return extractCatalogProviders(payload).map((item) => ({
        item,
        origin,
        apiKey: source.apiKey,
      }));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Không thể nạp catalog từ "${source.catalogUrl}": ${message}`,
      );
      return [];
    }
  }
}
