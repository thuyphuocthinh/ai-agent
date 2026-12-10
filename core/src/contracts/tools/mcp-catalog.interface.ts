export type McpProviderAuthMode = 'oauth2' | 'form' | 'system';

export interface McpProviderCatalogItem {
  id: string;
  label: string;
  description: string;
  authType: McpProviderAuthMode;
  endpointPath: string;
}
