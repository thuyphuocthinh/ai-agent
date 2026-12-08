import { AvailableAgentDto } from '../../../contracts/dtos/supervisor.dto';

/**
 * Lọc danh sách agent theo `allowedProviders` do caller cung cấp.
 * Trả nguyên danh sách nếu `allowedProviders` rỗng hoặc không truyền.
 */
export function filterByAllowedProviders(
  agents: AvailableAgentDto[],
  allowedProviders?: readonly string[],
): AvailableAgentDto[] {
  if (!allowedProviders || allowedProviders.length === 0) {
    return agents;
  }
  const allowSet = new Set(allowedProviders);
  return agents.filter((agent) => allowSet.has(agent.provider));
}
