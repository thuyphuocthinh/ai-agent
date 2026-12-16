import { ORCHESTRATION_CONSTANTS } from '../../../../constants';
import type { McpToolDto } from '../../../../contracts/dtos/mcp.dto';

export const DEFAULT_MCP_MAX_RETRIES = 3;

const HEAVY_IO_MCP_PROVIDERS: ReadonlySet<string> = new Set([
  'compute',
  'etl',
  'google_sheets',
  'google_drive',
]);

const NON_RETRYABLE_MCP_PATTERN =
  /HTTP\s*4\d{2}\b|"status"\s*:\s*4\d{2}\b|timeout|aborted/i;

export function resolveMcpTimeoutMs(provider: string): number {
  if (HEAVY_IO_MCP_PROVIDERS.has(provider)) {
    return ORCHESTRATION_CONSTANTS.COMPUTE_MCP_CALL_TIMEOUT_MS;
  }
  return ORCHESTRATION_CONSTANTS.MCP_CALL_TIMEOUT_MS;
}

export function isNonRetryableMcpError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return NON_RETRYABLE_MCP_PATTERN.test(String(error));
  }
  const record = error as {
    code?: unknown;
    status?: unknown;
    name?: unknown;
    message?: unknown;
  };
  if (record.name === 'AbortError') {
    return true;
  }
  const status =
    typeof record.status === 'number' ? record.status : Number(record.code);
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return true;
  }
  if (typeof record.message === 'string') {
    return NON_RETRYABLE_MCP_PATTERN.test(record.message);
  }
  return false;
}

export function resolveToolMaxRetries(
  tools: readonly McpToolDto[] | undefined,
  toolName: string,
): number {
  if (!tools) {
    return 1;
  }
  const toolDef = tools.find((tool) => tool.name === toolName);
  if (!toolDef || !toolDef.annotations) {
    return 1;
  }
  return toolDef.annotations.readOnlyHint === true
    ? DEFAULT_MCP_MAX_RETRIES
    : 1;
}
