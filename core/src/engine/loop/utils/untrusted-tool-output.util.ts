import type { McpToolDto } from '../../../contracts/dtos/mcp.dto';
import { IndirectPromptInjectionGuard } from '../../../security';

const DELEGATED_AUTH_TYPE = 'DELEGATED';
const indirectInjectionGuard = new IndirectPromptInjectionGuard();

/**
 * Checks generically by tool capability metadata (`authType === 'DELEGATED'`) without hardcoding provider names.
 */
export function isDelegatedAuthTool(
  mcpTools: readonly McpToolDto[],
  toolName: string,
): boolean {
  const toolDef = mcpTools.find((t) => t.name === toolName);
  return toolDef?.authType === DELEGATED_AUTH_TYPE;
}

/**
 * Wraps delegated/untrusted external tool output via IndirectPromptInjectionGuard (`<untrusted_tool_data>`).
 */
export function sanitizeDelegatedToolOutput(
  mcpTools: readonly McpToolDto[],
  toolName: string,
  feedText: string,
): string {
  if (!isDelegatedAuthTool(mcpTools, toolName)) {
    return feedText;
  }
  return indirectInjectionGuard.evaluateToolOutput(feedText, toolName).wrappedXml;
}
