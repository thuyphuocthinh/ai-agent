import { AvailableAgentDto } from '../../contracts';

export interface AgentRankingCache {
  current?: { shown: AvailableAgentDto[]; omittedCount: number };
}

export interface SupervisorPlanningSystemInstructionParams {
  readonly corePrompt: string;
  readonly planningSkill: string;
  readonly agentListText: string;
  readonly policyGuidance?: string;
  readonly runtimePrompt?: string;
}
