import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { readDecisionRouterConfig } from '../../../common/decision-router.config';
import {
  DECISION_CLASSIFIER,
  IDecisionClassifier,
} from '../../../contracts/engine/decision-classifier.interface';
import {
  IWorkflowRegistry,
  WORKFLOW_REGISTRY,
} from '../../../contracts/engine/agent-workflow.types';
import {
  EExecutionEngineMode,
  EForcedExecutionMode,
  EngineRoutingContext,
  EngineRoutingDecision,
  EXECUTION_ENGINE_REGISTRY,
  IExecutionEngineRegistry,
  IExecutionRouter,
} from '../../../contracts/engine/execution-engine.interface';

const FORCED_MODE_TO_ENGINE: Record<string, EExecutionEngineMode> = {
  [EForcedExecutionMode.DETERMINISTIC]: EExecutionEngineMode.DETERMINISTIC,
  [EForcedExecutionMode.AUTONOMOUS]: EExecutionEngineMode.AUTONOMOUS,
  [EForcedExecutionMode.SINGLE]: EExecutionEngineMode.SINGLE_AGENT,
  [EForcedExecutionMode.SUPERVISOR]: EExecutionEngineMode.DYNAMIC_SUPERVISOR,
  [EForcedExecutionMode.PIPELINE]: EExecutionEngineMode.PIPELINE_CHAINING,
  [EForcedExecutionMode.FANOUT]: EExecutionEngineMode.PARALLEL_FANOUT,
};

const LEGACY_MODE_TO_UNIFIED_ENGINE: Record<string, EExecutionEngineMode> = {
  [EExecutionEngineMode.SINGLE_AGENT]: EExecutionEngineMode.AUTONOMOUS,
  [EExecutionEngineMode.DYNAMIC_SUPERVISOR]: EExecutionEngineMode.AUTONOMOUS,
  [EExecutionEngineMode.PIPELINE_CHAINING]: EExecutionEngineMode.DETERMINISTIC,
  [EExecutionEngineMode.PARALLEL_FANOUT]: EExecutionEngineMode.DETERMINISTIC,
};

/**
 * SmartExecutionRouter
 *
 * Định tuyến AI Orchestration theo kiến trúc Two-Engine Architecture:
 * 1. Forced Mode: Cấu hình cưỡng bức từ ENV hoặc Request (giải quyết qua Registry Alias).
 * 2. Deterministic Mode: Kịch bản định sẵn (workflowId, graph, pipeline, fanout) -> DETERMINISTIC.
 * 3. Autonomous Mode: Mọi hội thoại đàm thoại tự do mở -> AUTONOMOUS.
 *
 * Tuyệt đối không dùng regex phỏng đoán. Không còn nhánh fallback lồng nhau.
 */
@Injectable()
export class SmartExecutionRouter implements IExecutionRouter {
  private readonly logger = new Logger(SmartExecutionRouter.name);

  constructor(
    @Inject(EXECUTION_ENGINE_REGISTRY)
    private readonly registry: IExecutionEngineRegistry,
    @Optional()
    @Inject(DECISION_CLASSIFIER)
    private readonly decisionClassifier?: IDecisionClassifier,
    @Optional()
    @Inject(WORKFLOW_REGISTRY)
    private readonly workflowRegistry?: IWorkflowRegistry,
  ) {}

  async route(context: EngineRoutingContext): Promise<EngineRoutingDecision> {
    const decision = await this.decide(context);
    this.logger.log(
      `[Router] turn=${context.messageId ?? '-'} mode=${decision.mode} reason="${decision.reason}"`,
    );
    return decision;
  }

  private async decide(
    context: EngineRoutingContext,
  ): Promise<EngineRoutingDecision> {
    // 1. Cưỡng bức qua forcedMode
    const forced = this.routeForced(context);
    if (forced) return forced;

    // 2. Kịch bản định sẵn tường minh (workflowId hoặc metadata đồ thị/pipeline/fanout)
    const isDeterministic = Boolean(
      context.workflowId ||
        context.metadata?.graph ||
        context.metadata?.pipeline ||
        context.metadata?.fanout,
    );
    if (isDeterministic) {
      return this.engineDecision(
        EExecutionEngineMode.DETERMINISTIC,
        'Kịch bản định sẵn (workflowId hoặc metadata đồ thị/pipeline/fanout)',
      );
    }

    // 3. Decision Model (khi bật feature flag, có fallback an toàn về Autonomous)
    const classified = await this.routeByDecisionModel(context);
    if (classified) return classified;

    // 4. Mặc định: Autonomous Engine tiếp nhận toàn bộ hội thoại mở tự do
    return this.engineDecision(
      EExecutionEngineMode.AUTONOMOUS,
      'Hội thoại mở tự do: Điều phối qua Autonomous Engine',
    );
  }

  private async routeByDecisionModel(
    context: EngineRoutingContext,
  ): Promise<EngineRoutingDecision | undefined> {
    if (!this.decisionClassifier) return undefined;

    const config = readDecisionRouterConfig();
    if (!config.enabled) return undefined;

    const workflows = this.workflowRegistry?.list() ?? [];
    const agents = context.availableAgents ?? [];
    const result = await this.decisionClassifier.classify({
      prompt: context.prompt,
      history: context.history,
      workflows,
      agents,
    });
    if (!result) return undefined;

    if (config.shadowMode) {
      this.logger.log(
        `[Router][Shadow] target=${result.target} workflowId=${result.workflowId ?? '-'} confidence=${result.confidence.toFixed(2)}`,
      );
      return undefined;
    }

    const reason = `Decision Model: ${result.reason}`;
    if (result.target === 'workflow' && result.workflowId) {
      return {
        ...this.engineDecision(EExecutionEngineMode.DETERMINISTIC, reason),
        workflowId: result.workflowId,
        metadata: { decisionConfidence: result.confidence },
      };
    }

    if (result.target === 'dynamic_supervisor') {
      return {
        ...this.engineDecision(
          EExecutionEngineMode.DYNAMIC_SUPERVISOR,
          reason,
        ),
        metadata: { decisionConfidence: result.confidence },
      };
    }

    return {
      ...this.engineDecision(EExecutionEngineMode.SINGLE_AGENT, reason),
      metadata: { decisionConfidence: result.confidence },
    };
  }

  private routeForced(
    context: EngineRoutingContext,
  ): EngineRoutingDecision | undefined {
    const target = context.forcedMode
      ? FORCED_MODE_TO_ENGINE[context.forcedMode]
      : undefined;
    if (!target) return undefined;

    return this.engineDecision(
      target,
      `Cưỡng bức chạy qua ${target} (forcedMode=${context.forcedMode})`,
    );
  }

  private engineDecision(
    mode: EExecutionEngineMode,
    reason: string,
  ): EngineRoutingDecision {
    const engineId = LEGACY_MODE_TO_UNIFIED_ENGINE[mode] ?? mode;
    return { mode, engineId, reason };
  }
}
