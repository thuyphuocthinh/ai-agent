import { SYSTEM_MCP_PROVIDERS } from '@agent/core/constants';
import type { AvailableAgentDto } from '../../../../contracts/dtos/supervisor.dto';

const DATA_COMPUTE_INTENT_PATTERN =
  /\b(python|csv|tsv|xlsx|xls|sheet|etl|pandas|clean|normalize|transform|chunk|script|biểu đồ|thống kê|chuẩn hóa|dữ liệu|bảng tính)\b/i;

export function shouldPinComputeProvider(
  prompt: string,
  hasAttachedFiles: boolean,
): boolean {
  if (hasAttachedFiles) {
    return true;
  }
  return DATA_COMPUTE_INTENT_PATTERN.test(prompt);
}

export function preserveRequiredFrontlineAgents(
  selected: AvailableAgentDto[],
  connectedAgents: AvailableAgentDto[],
  prompt: string,
  hasAttachedFiles: boolean,
): AvailableAgentDto[] {
  if (!shouldPinComputeProvider(prompt, hasAttachedFiles)) {
    return selected;
  }
  const systemProviderSet: ReadonlySet<string> = new Set(SYSTEM_MCP_PROVIDERS);
  const selectedProviders = new Set(selected.map((agent) => agent.provider));
  const missingSystemAgents = connectedAgents.filter(
    (agent) =>
      systemProviderSet.has(agent.provider) &&
      !selectedProviders.has(agent.provider),
  );
  if (missingSystemAgents.length === 0) {
    return selected;
  }
  return [...selected, ...missingSystemAgents];
}
