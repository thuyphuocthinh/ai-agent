import { AvailableAgentDto } from '../dtos/supervisor.dto';
import { ChatHistoryTurnDto } from '../dtos/message-client.dto';
import { WorkflowSummaryDto } from '../dtos/workflow.dto';

export const DECISION_CLASSIFIER = Symbol.for('DECISION_CLASSIFIER');

export type DecisionTarget =
  | 'workflow'
  | 'frontline_react'
  | 'dynamic_supervisor';

export interface DecisionRouterConfig {
  readonly enabled: boolean;
  readonly shadowMode: boolean;
  readonly modelId: string;
  readonly timeoutMs: number;
  readonly workflowMinConfidence: number;
  readonly supervisorMinConfidence: number;
}

export interface DecisionClassificationInput {
  readonly prompt: string;
  readonly history?: readonly ChatHistoryTurnDto[];
  readonly workflows: readonly WorkflowSummaryDto[];
  readonly agents: readonly AvailableAgentDto[];
}

export interface DecisionClassificationResult {
  readonly target: DecisionTarget;
  readonly workflowId?: string;
  readonly confidence: number;
  readonly reason: string;
}

export interface IDecisionClassifier {
  /**
   * Phân loại câu hỏi thành hướng thực thi phù hợp (`workflow`, `frontline_react`,
   * hoặc `dynamic_supervisor`). Trả `undefined` khi tắt, bỏ qua (Fast Gate),
   * không đủ confidence, hoặc lỗi/timeout (fail-open).
   */
  classify(
    input: DecisionClassificationInput,
  ): Promise<DecisionClassificationResult | undefined>;
}
