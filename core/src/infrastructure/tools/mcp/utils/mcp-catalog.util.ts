import type {
  ExternalMcpCatalogSource,
  McpCatalogConnectionTarget,
  McpProviderCatalogItem,
} from '../../../../contracts/tools/mcp-catalog.interface';

export interface ResolvedCatalogEntry {
  item: McpProviderCatalogItem;
  origin: string;
  apiKey?: string;
}

export interface CatalogPayloadEnvelope {
  providers?: McpProviderCatalogItem[];
  data?: { providers?: McpProviderCatalogItem[] };
}

export function resolvePrimaryMcpBaseUrl(
  explicitBaseUrl: string | undefined,
  registryEntries: Iterable<{ endpoint?: string }>,
): string | undefined {
  const explicit = explicitBaseUrl?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');

  for (const entry of registryEntries) {
    const endpoint = entry.endpoint?.trim();
    if (!endpoint || !/\/mcp\/[^/]+$/i.test(endpoint)) continue;
    try {
      return new URL(endpoint).origin;
    } catch {
      // Bỏ qua URL giả lập (VD mock://...)
    }
  }
  return undefined;
}

export function collectMcpCatalogSources(params: {
  primaryBaseUrl?: string;
  primaryApiKey?: string;
  externalCatalogsJson?: string;
  externalCatalogUrls?: string;
  onInvalidJson?: (message: string) => void;
}): ExternalMcpCatalogSource[] {
  const sources: ExternalMcpCatalogSource[] = [];

  if (params.primaryBaseUrl) {
    sources.push({
      catalogUrl: `${params.primaryBaseUrl}/providers`,
      apiKey: params.primaryApiKey,
    });
  }

  for (const parsed of parseExternalCatalogsJson(
    params.externalCatalogsJson,
    params.onInvalidJson,
  )) {
    sources.push(parsed);
  }

  const rawUrls = params.externalCatalogUrls?.trim();
  if (rawUrls) {
    for (const rawUrl of rawUrls.split(',')) {
      const trimmed = rawUrl.trim();
      if (trimmed) sources.push({ catalogUrl: trimmed });
    }
  }

  return sources;
}

function parseExternalCatalogsJson(
  rawJson: string | undefined,
  onInvalidJson?: (message: string) => void,
): ExternalMcpCatalogSource[] {
  const trimmed = rawJson?.trim();
  if (!trimmed) return [];

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) return [];
    const results: ExternalMcpCatalogSource[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const candidate = item as Partial<ExternalMcpCatalogSource>;
      if (
        typeof candidate.catalogUrl !== 'string' ||
        !candidate.catalogUrl.trim()
      ) {
        continue;
      }
      results.push({
        catalogUrl: candidate.catalogUrl.trim(),
        apiKey:
          typeof candidate.apiKey === 'string'
            ? candidate.apiKey.trim() || undefined
            : undefined,
      });
    }
    return results;
  } catch (error: unknown) {
    onInvalidJson?.(error instanceof Error ? error.message : String(error));
    return [];
  }
}

export function extractCatalogProviders(
  payload: unknown,
): McpProviderCatalogItem[] {
  if (!payload || typeof payload !== 'object') return [];
  const typed = payload as CatalogPayloadEnvelope;
  if (Array.isArray(typed.data?.providers)) return typed.data.providers;
  if (Array.isArray(typed.providers)) return typed.providers;
  return [];
}

export function mergeCatalogEntries(
  batches: readonly ResolvedCatalogEntry[][],
): ResolvedCatalogEntry[] {
  const merged: ResolvedCatalogEntry[] = [];
  const seenIds = new Set<string>();
  for (const batch of batches) {
    for (const entry of batch) {
      if (seenIds.has(entry.item.id)) continue;
      seenIds.add(entry.item.id);
      merged.push(entry);
    }
  }
  return merged;
}

export function buildCatalogConnectionTarget(
  entry: ResolvedCatalogEntry | undefined,
): McpCatalogConnectionTarget | undefined {
  if (!entry?.item.endpointPath) return undefined;
  const path = entry.item.endpointPath.startsWith('/')
    ? entry.item.endpointPath
    : `/${entry.item.endpointPath}`;
  return {
    endpoint: `${entry.origin}${path}`,
    ...(entry.apiKey ? { apiKey: entry.apiKey } : {}),
  };
}

export function tryExtractUrlOrigin(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return undefined;
  }
}
