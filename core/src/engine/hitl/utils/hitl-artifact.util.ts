import type { IProcessAiTriggerJobData } from '@agent/core/infrastructure/queue';
import type { PendingToolCall } from '../../../contracts';
import type {
  CheckpointResponseDto,
  CheckpointTurnContext,
} from '../../../contracts/dtos/checkpoint.dto';

export function extractTurnIdFromToolArgs(
  pendingTool?: PendingToolCall | null,
): string | undefined {
  if (!pendingTool || !pendingTool.args) {
    return undefined;
  }
  const candidate = pendingTool.args.turnId ?? pendingTool.args.turn_id;
  if (typeof candidate === 'string' && candidate.trim()) {
    return candidate.trim();
  }
  return undefined;
}

export function buildCheckpointTurnContext(
  data: IProcessAiTriggerJobData,
  pendingTool?: PendingToolCall | null,
): CheckpointTurnContext | undefined {
  const turnContext: CheckpointTurnContext = {};
  if (data.allowedProviders && data.allowedProviders.length > 0) {
    turnContext.allowedProviders = [...data.allowedProviders];
  }
  if (data.runtimeContext) {
    turnContext.runtimeContext = data.runtimeContext;
  }
  if (data.model) {
    turnContext.model = data.model;
  }
  if (data.enableCriticReflection !== undefined) {
    turnContext.enableCriticReflection = data.enableCriticReflection;
  }
  const artifactTurnId =
    data.artifactTurnId || extractTurnIdFromToolArgs(pendingTool);
  if (artifactTurnId) {
    turnContext.artifactTurnId = artifactTurnId;
  }
  return Object.keys(turnContext).length > 0 ? turnContext : undefined;
}

export function resolveCheckpointArtifactTurnId(
  checkpoint: Pick<CheckpointResponseDto, 'turnContext'>,
): string | undefined {
  if (!checkpoint.turnContext || !checkpoint.turnContext.artifactTurnId) {
    return undefined;
  }
  return checkpoint.turnContext.artifactTurnId;
}
