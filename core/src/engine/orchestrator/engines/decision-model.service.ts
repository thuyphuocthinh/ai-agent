import { Injectable, Logger } from '@nestjs/common';
import {
  DECISION_ROUTER_SCHEMA,
  DECISION_ROUTER_SYSTEM_PROMPT,
} from '@agent/core/constants';
import { readDecisionRouterConfig } from '../../../common/decision-router.config';
import { WorkflowSummaryDto } from '../../../contracts/dtos/workflow.dto';
import {
  DecisionClassificationInput,
  DecisionClassificationResult,
  DecisionRouterConfig,
  DecisionTarget,
  IDecisionClassifier,
} from '../../../contracts/engine/decision-classifier.interface';
import { CircuitBreakerService } from '../../../infrastructure/resilience/circuit-breaker.service';
import { MetricsRegistryService } from '../../../infrastructure/resilience/metrics-registry.service';
import { withLlmRetry } from '../../loop/utils/with-llm-retry.util';
import { LlmStrategyFactory } from '../../strategy/llm-strategy.factory';
import { buildDecisionRouterPrompt } from './utils/decision-router-prompt.util';

interface RawDecisionResponse {
  target?: unknown;
  workflowId?: unknown;
  confidence?: unknown;
  reason?: unknown;
}

const VALID_TARGETS: Readonly<Record<string, DecisionTarget>> = {
  workflow: 'workflow',
  frontline_react: 'frontline_react',
  dynamic_supervisor: 'dynamic_supervisor',
};

/**
 * DecisionModelService
 *
 * Adapter triển khai IDecisionClassifier bằng Structured Output nhẹ.
 * Dùng chung CircuitBreakerService, withLlmRetry (maxAttempts: 1 để giữ latency thấp)
 * và MetricsRegistryService theo chuẩn của SupervisorService.
 */
@Injectable()
export class DecisionModelService implements IDecisionClassifier {
  private readonly logger = new Logger(DecisionModelService.name);

  constructor(
    private readonly llmFactory: LlmStrategyFactory,
    private readonly circuitBreaker: CircuitBreakerService,
    private readonly metrics: MetricsRegistryService,
  ) {}

  async classify(
    input: DecisionClassificationInput,
  ): Promise<DecisionClassificationResult | undefined> {
    const config = readDecisionRouterConfig();
    if (!config.enabled) return undefined;
    if (input.workflows.length === 0 && input.agents.length <= 1) {
      return undefined;
    }

    try {
      const { strategy, model } = this.llmFactory.resolve(config.modelId);
      const raw = await this.circuitBreaker.run(`llm:${strategy.id}`, () =>
        withLlmRetry(
          (attemptSignal) =>
            strategy.generateStructured<RawDecisionResponse>({
              model,
              systemInstruction: DECISION_ROUTER_SYSTEM_PROMPT,
              prompt: buildDecisionRouterPrompt(input),
              schema: DECISION_ROUTER_SCHEMA,
              signal: attemptSignal,
            }),
          config.timeoutMs,
          `Decision router timeout sau ${config.timeoutMs}ms (model=${model})`,
          { maxAttempts: 1 },
        ),
      );
      return this.validateResponse(raw, input.workflows, config);
    } catch (error) {
      this.metrics.incrementBehaviorSignal('decision_fallback');
      this.logger.warn(
        `[DecisionModel] Fail-open về mặc định: ${(error as Error).message}`,
      );
      return undefined;
    }
  }

  private validateResponse(
    raw: RawDecisionResponse | undefined | null,
    workflows: readonly WorkflowSummaryDto[],
    config: DecisionRouterConfig,
  ): DecisionClassificationResult | undefined {
    if (!raw || typeof raw !== 'object') {
      this.metrics.incrementBehaviorSignal('decision_fallback');
      return undefined;
    }

    const target = this.parseTarget(raw.target);
    if (!target) {
      this.metrics.incrementBehaviorSignal('decision_fallback');
      return undefined;
    }

    const confidence = this.parseConfidence(raw.confidence);
    const reason = this.parseReason(raw.reason);

    if (target === 'workflow') {
      const workflow = this.findAllowedWorkflow(raw.workflowId, workflows);
      if (!workflow || confidence < config.workflowMinConfidence) {
        this.metrics.incrementBehaviorSignal('decision_fallback');
        return undefined;
      }
      this.metrics.incrementBehaviorSignal('decision_workflow_routed');
      return { target, workflowId: workflow.id, confidence, reason };
    }

    if (target === 'dynamic_supervisor') {
      if (confidence < config.supervisorMinConfidence) {
        this.metrics.incrementBehaviorSignal('decision_fallback');
        return undefined;
      }
      this.metrics.incrementBehaviorSignal('decision_supervisor_routed');
    }

    return { target, confidence, reason };
  }

  private parseTarget(value: unknown): DecisionTarget | undefined {
    if (typeof value !== 'string') return undefined;
    return VALID_TARGETS[value];
  }

  private parseConfidence(value: unknown): number {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
    return 0;
  }

  private parseReason(value: unknown): string {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
    return 'Decision model classification';
  }

  private findAllowedWorkflow(
    workflowId: unknown,
    workflows: readonly WorkflowSummaryDto[],
  ): WorkflowSummaryDto | undefined {
    if (typeof workflowId !== 'string') return undefined;
    const normalized = workflowId.trim();
    if (!normalized) return undefined;
    return workflows.find((wf) => wf.id === normalized);
  }
}
