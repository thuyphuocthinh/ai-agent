export interface PendingAuthRequest {
  provider: string;
  toolName: string;
  args: Record<string, unknown>;
  missingScopes?: string[];
  authUrl?: string;
}
