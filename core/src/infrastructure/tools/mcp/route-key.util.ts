import { CACHE } from '../../../constants';

/**
 * Key định tuyến dùng cho cache/breaker/limiter trong MCP connector.
 */
export function routeKey(provider: string, _workspaceId?: string): string {
  return provider;
}

/**
 * Key cho MCP Client connection cache theo provider và ownerId (tenant isolation).
 */
export function clientCacheKey(
  provider: string,
  ownerId: string | undefined,
  _workspaceId?: string,
): string {
  return `${provider}:${ownerId ?? '__anon__'}`;
}

/**
 * Key cho cache danh sách tool / in-flight `listTools()` của một MCP provider.
 * Khi `perOwner` là true, tách riêng theo `ownerId` (fallback `'__anon__'`).
 */
export function toolsCacheKey(
  provider: string,
  perOwner: boolean,
  ownerId?: string,
): string {
  return perOwner
    ? CACHE.TOOLS.KEYS.TOOL_LIST(provider, ownerId ?? '__anon__')
    : CACHE.TOOLS.KEYS.TOOL_LIST(provider);
}
