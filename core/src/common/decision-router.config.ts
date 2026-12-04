import { ORCHESTRATION_CONSTANTS } from '@agent/core/constants';
import { DecisionRouterConfig } from '../contracts/engine/decision-classifier.interface';
import {
  parseBooleanEnv,
  parseNumberEnv,
  parsePositiveIntEnv,
} from './env.util';

const isValidConfidence = (score: number): boolean => score > 0 && score <= 1;

// Đọc env tại thời điểm gọi (không cache) theo mẫu skill-autoload.config.ts;
// giá trị sai/không hợp lệ tự rơi về mặc định trong ORCHESTRATION_CONSTANTS.
export function readDecisionRouterConfig(
  env: NodeJS.ProcessEnv = process.env,
): DecisionRouterConfig {
  const configuredModel = env.DECISION_ROUTER_MODEL?.trim();
  const modelId = configuredModel
    ? configuredModel
    : ORCHESTRATION_CONSTANTS.DECISION_ROUTER_MODEL;

  return {
    enabled: parseBooleanEnv(env.DECISION_ROUTER_ENABLED, false),
    shadowMode: parseBooleanEnv(env.DECISION_ROUTER_SHADOW, false),
    modelId,
    timeoutMs: parsePositiveIntEnv(
      env.DECISION_ROUTER_TIMEOUT_MS,
      ORCHESTRATION_CONSTANTS.DECISION_ROUTER_TIMEOUT_MS,
    ),
    workflowMinConfidence: parseNumberEnv(
      env.DECISION_WORKFLOW_THRESHOLD,
      ORCHESTRATION_CONSTANTS.DECISION_WORKFLOW_THRESHOLD,
      isValidConfidence,
    ),
    supervisorMinConfidence: parseNumberEnv(
      env.DECISION_SUPERVISOR_THRESHOLD,
      ORCHESTRATION_CONSTANTS.DECISION_SUPERVISOR_THRESHOLD,
      isValidConfidence,
    ),
  };
}
