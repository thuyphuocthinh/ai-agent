export type McpProviderAuthMode = 'oauth2' | 'form' | 'system' | 'delegated';

export interface McpProviderCatalogItem {
  id: string;
  label: string;
  description: string;
  authType: McpProviderAuthMode;
  endpointPath: string;
}

export interface ExternalMcpCatalogSource {
  catalogUrl: string;
  apiKey?: string;
}

export interface McpCatalogConnectionTarget {
  endpoint: string;
  apiKey?: string;
}
