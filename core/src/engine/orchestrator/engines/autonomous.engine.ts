import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ORCHESTRATION_CONSTANTS,
  ECheckpointKind,
  NATIVE_TOOL_PROVIDER,
  NATIVE_UTILITY_AGENT_LABEL,
  NATIVE_UTILITY_AGENT_DESCRIPTION,
  CONV_ARTIFACT_READ_TOOL_NAME,
  HISTORY_SEARCH_TOOL_NAME,
  SINGLE_AGENT_DISPLAY_PERSONA,
} from '@agent/core/constants';
import {
  IExecutionEngine,
  EngineRoutingContext,
  EngineExecutionContext,
  EngineResumeOptions,
  EExecutionEngineMode,
  EForcedExecutionMode,
} from '../../../contracts/engine/execution-engine.interface';
import { IProcessAiTriggerJobData } from '@agent/core/infrastructure/queue';
import type { ITurnAttachmentRef } from '../../../contracts/queue/job-data.interface';
import { filterByAllowedProviders } from '../utils/allowed-providers.util';
import {
  AnswerResult,
  ApprovalRequiredDelegateResult,
  buildAnswer,
} from '../../../contracts/engine/orchestration-answer.types';
import { ReactLoopService } from '../../loop/react-loop.service';
import { AgentCancellationService } from '../../cancellation/agent-cancellation.service';
import { assertNotCancelled } from '../../cancellation/assert-not-cancelled.util';
import { CheckpointPauseService } from '../../hitl/checkpoint-pause.service';
import { MetricsRegistryService } from '../../../infrastructure/resilience/metrics-registry.service';
import { TurnCancelledError } from '../../loop/errors/turn-cancelled.error';
import { ApprovalRequiredError } from '../../loop/errors/approval-required.error';
import { AuthRequiredError } from '../../loop/errors/auth-required.error';
import {
  RunReactLoopRequestDto,
  ToolCallTraceDto,
} from '../../../contracts/dtos/react-loop.dto';
import type { CompletedApprovedCall } from '../../../contracts/engine/tool-execution.types';
import {
  extractTargetKeyFromArgs,
  formatArgsPreview,
} from '../../loop/utils/tool-execution.util';
import { ExecutedStepDto } from '../../../contracts/dtos/message-client.dto';
import { SubAgentSpawnerService } from './sub-agent-spawner.service';
import {
  capToolResultSize,
  resolveDataCharBudget,
} from '../../../common/text/token-budget.util';
import { buildReactRequestIdentity } from '../utils/react-request-identity.util';
import {
  buildApprovalFollowUpPrompt,
  buildApprovedToolFailureMessage,
  buildAuthResumedPrompt,
  buildClarifiedPrompt,
  buildElicitationFollowUpPrompt,
  buildLlmElicitationResumePrompt,
  formatElicitationPauseTarget,
} from './utils/engine-prompt.util';
import { ClarificationRequiredError } from '../../../contracts/engine/clarification-required.error';
import { ElicitationRequiredError } from '../../../contracts/engine/elicitation-required.error';
import { IClarificationCandidate } from '../../../contracts';
import {
  AvailableAgentDto,
  DelegationDto,
  SupervisorRoundDto,
} from '../../../contracts/dtos/supervisor.dto';
import { SupervisorService } from '../../supervisor/supervisor.service';
import { AgentRankingService } from '../../supervisor/agent-ranking.service';
import { AgentDiscoveryService } from '../../discovery/agent-discovery.service';
import {
  ARTIFACT_TMP_MANAGER,
  type IArtifactTmpManager,
  IToolProvider,
  TOOL_PROVIDER,
  IStreamSink,
  STREAM_SINK,
} from '../../../contracts';
import { CheckpointResponseDto } from '../../../contracts/dtos/checkpoint.dto';
import { CheckpointService } from '../../hitl/checkpoint.service';
import {
  executeApprovedTool,
  isPendingToolDestructive,
} from '../../hitl/utils/approved-tool-execution.util';
import { MemoryManagerService } from '../../../memory/memory-manager.service';
import { TurnResolverRun } from '../turn/turn-resolver-run';
import { TurnResolverRunOptions } from '../turn/turn-resolver.interface';
import { runCancellable } from '../../cancellation/cancellable-run.util';
import { SPAWN_SUBAGENT_TOOL_SCHEMA } from '../../../contracts/engine/sub-agent-spawner.interface';
import { CachedService } from '../../../infrastructure/redis/cached.service';
import { LlmStrategyFactory } from '../../strategy/llm-strategy.factory';
import { preserveRequiredFrontlineAgents } from './utils/frontline-agent-pin.util';

/**
 * AutonomousEngine
 *
 * Thái cực 2: Động cơ thực thi tự trị thích ứng (Adaptive Autonomous Multi-Agent Engine).
 * HỢP NHẤT HOÀN TOÀN 2 MÔ HÌNH:
 * - Tầng 1 (Frontline): Multi-Provider ReAct loop trực tiếp (< 2s latency, tối ưu chi phí token).
 * - Tầng 2 (Supervisor Planning): Khi gặp tác vụ phức tạp/đa mục tiêu hoặc đối kháng,
 *   kích hoạt chu trình Dynamic Multi-Agent (Plan -> Delegate -> Evaluate -> Synthesize).
 * - On-demand Delegation: Cho phép LLM tự động spawn sub-agent ngầm khi gặp tài liệu lớn.
 */
@Injectable()
export class AutonomousEngine implements IExecutionEngine {
  readonly id = EExecutionEngineMode.AUTONOMOUS;
  readonly name = 'Adaptive Autonomous Multi-Agent Engine';
  readonly priority = 10;

  private readonly logger = new Logger(AutonomousEngine.name);

  constructor(
    private readonly reactLoop: ReactLoopService,
    private readonly cancellation: AgentCancellationService,
    private readonly checkpointPause: CheckpointPauseService,
    private readonly metrics: MetricsRegistryService,
    @Optional()
    private readonly subAgentSpawner?: SubAgentSpawnerService,
    @Optional()
    private readonly supervisor?: SupervisorService,
    @Optional()
    @Inject(STREAM_SINK)
    private readonly streamSink?: IStreamSink,
    @Optional()
    private readonly memoryManager?: MemoryManagerService,
    @Optional()
    @Inject(TOOL_PROVIDER)
    private readonly toolProvider?: IToolProvider,
    @Optional()
    private readonly checkpointService?: CheckpointService,
    @Optional()
    private readonly agentDiscovery?: AgentDiscoveryService,
    @Optional()
    private readonly cachedService?: CachedService,
    @Optional()
    private readonly llmFactory?: LlmStrategyFactory,
    @Optional()
    private readonly agentRanking?: AgentRankingService,
    @Optional()
    @Inject(ARTIFACT_TMP_MANAGER)
    private readonly tmpManager?: IArtifactTmpManager,
  ) {}

  canHandle(context: EngineRoutingContext): boolean {
    if (
      context.forcedMode === EForcedExecutionMode.AUTONOMOUS ||
      context.forcedMode === EForcedExecutionMode.SINGLE ||
      context.forcedMode === EForcedExecutionMode.SUPERVISOR
    ) {
      return true;
    }
    if (context.forcedMode && context.forcedMode !== EForcedExecutionMode.AUTO) {
      return false;
    }
    return !context.workflowId && !context.metadata?.graph && !context.metadata?.pipeline;
  }

  async execute(context: EngineExecutionContext): Promise<AnswerResult> {
    const { replyMessageId } = context;

    // Quyết định tầng thực thi: Frontline ReAct hay Dynamic Supervisor
    if (this.shouldTriggerSupervisorPlanning(context)) {
      this.logger.log(
        `[AutonomousEngine] Tác vụ phức tạp/phân rã -> Kích hoạt Tầng 2: Dynamic Supervisor Planning cho turn ${replyMessageId}`,
      );
      return this.executeSupervisorPlanning(context);
    }

    this.logger.log(
      `[AutonomousEngine] Tác vụ đàm thoại trực tiếp -> Kích hoạt Tầng 1: Frontline ReAct cho turn ${replyMessageId}`,
    );
    return this.executeFrontlineReAct(context);
  }

  private async selectFrontlineAgents(
    prompt: string,
    agents: AvailableAgentDto[],
    hasAttachedFiles = false,
    attachedFiles?: readonly ITurnAttachmentRef[],
  ): Promise<AvailableAgentDto[]> {
    const connectedAgents = agents.filter((a) => a.connected !== false);
    const jitAuthCandidates = agents.filter((a) => a.connected === false);
    let selected = connectedAgents;

    if (
      this.agentRanking &&
      connectedAgents.length >
        ORCHESTRATION_CONSTANTS.MAX_FRONTLINE_AGENTS_BEFORE_RANKING
    ) {
      const ranked = await this.agentRanking.rankAgentsForPrompt(
        prompt,
        connectedAgents,
        ORCHESTRATION_CONSTANTS.MAX_FRONTLINE_AGENTS_BEFORE_RANKING,
      );
      selected = preserveRequiredFrontlineAgents(
        ranked.shown,
        connectedAgents,
        prompt,
        hasAttachedFiles,
        undefined,
        attachedFiles,
      );
      if (ranked.omittedCount > 0) {
        this.logger.log(
          `[AutonomousEngine] Frontline Tool RAG: Chọn ${selected.length} agents (${selected.map((a) => a.provider).join(', ')}), ẩn ${ranked.omittedCount} agents để tiết kiệm tokens`,
        );
      }
    } else {
      selected = preserveRequiredFrontlineAgents(
        selected,
        connectedAgents,
        prompt,
        hasAttachedFiles,
        undefined,
        attachedFiles,
      );
    }

    return jitAuthCandidates.length > 0
      ? [...selected, ...jitAuthCandidates]
      : selected;
  }

  private resolveEffectiveForcedMode(
    context: EngineExecutionContext,
  ): string | undefined {
    const metaForced = context.metadata?.forcedMode;
    if (
      typeof metaForced === 'string' &&
      metaForced !== EForcedExecutionMode.AUTO &&
      metaForced !== 'auto'
    ) {
      return metaForced;
    }
    return context.data?.sessionType;
  }

  private shouldTriggerSupervisorPlanning(context: EngineExecutionContext): boolean {
    const forced = this.resolveEffectiveForcedMode(context);
    if (
      forced === EForcedExecutionMode.SUPERVISOR ||
      forced === 'supervisor'
    ) {
      return true;
    }
    if (
      forced === EForcedExecutionMode.SINGLE ||
      forced === 'single'
    ) {
      return false;
    }
    if ((context.agents?.length ?? 0) <= 1) {
      return false;
    }

    const routedMode = context.metadata?.routingDecision?.mode;
    if (routedMode === EExecutionEngineMode.DYNAMIC_SUPERVISOR) {
      return true;
    }
    if (routedMode === EExecutionEngineMode.SINGLE_AGENT) {
      return false;
    }

    // Dynamic Context Budget: Tính toán dung lượng ngữ cảnh tổng thể (prompt + history)
    const promptChars = context.prompt?.length ?? 0;
    const historyChars = (context.history ?? []).reduce(
      (sum, h) => sum + (h.text?.length ?? 0),
      0,
    );
    const totalEstimatedChars = promptChars + historyChars;

    const activeModel =
      process.env.DEFAULT_REACT_MODEL ??
      ORCHESTRATION_CONSTANTS.DEFAULT_REACT_MODEL;
    const allowedDataBudget = resolveDataCharBudget(activeModel);

    // Kích hoạt Tầng 2 (Supervisor Planning) khi tổng ngữ cảnh vượt quá 60% ngân sách an toàn của model (tối thiểu 30.000 ký tự)
    const dynamicThreshold = Math.max(30_000, Math.floor(allowedDataBudget * 0.6));

    if (totalEstimatedChars > dynamicThreshold) {
      this.logger.log(
        `[AutonomousEngine] Tổng ngữ cảnh (${totalEstimatedChars} chars) vượt ngưỡng dynamic (${dynamicThreshold} chars cho model ${activeModel}) -> Kích hoạt Supervisor`,
      );
      return true;
    }

    return false;
  }

  // ==========================================
  // TẦNG 1: FRONTLINE ADAPTIVE REACT (Single Agent)
  // ==========================================

  private async executeFrontlineReAct(context: EngineExecutionContext): Promise<AnswerResult> {
    const { data, replyMessageId, prompt, agents, history, signal } = context;
    const hasAttachedFiles = Boolean(
      data.attachedFiles && data.attachedFiles.length > 0,
    );
    const routingPrompt = context.userPrompt ?? data.prompt ?? prompt;
    const effectiveAgents = await this.selectFrontlineAgents(
      routingPrompt,
      agents,
      hasAttachedFiles,
      data.attachedFiles,
    );

    const connectedProviders = effectiveAgents.map((a) => a.provider);
    const primaryProvider = connectedProviders[0] ?? NATIVE_TOOL_PROVIDER;

    const priorToolCallsFromCtx = Array.isArray(context.metadata?.priorToolCalls)
      ? (context.metadata.priorToolCalls as ToolCallTraceDto[])
      : undefined;
    const completedApprovedFromCtx = Array.isArray(
      context.metadata?.completedApprovedCalls,
    )
      ? (context.metadata.completedApprovedCalls as CompletedApprovedCall[])
      : undefined;

    const requestDto: RunReactLoopRequestDto = {
      prompt,
      intentPrompt: routingPrompt,
      provider: primaryProvider,
      providers: connectedProviders.length > 0 ? connectedProviders : [primaryProvider],
      ...buildReactRequestIdentity(data),
      messageId: replyMessageId,
      artifactTurnId: data.artifactTurnId || replyMessageId,
      history,
      ...(context.contextSummary ? { contextSummary: context.contextSummary } : {}),
      ...(data.runtimeContext ? { runtimeContext: data.runtimeContext } : {}),
      ...(data.allowedProviders?.length ? { allowedProviders: [...data.allowedProviders] } : {}),
      ...(data.attachedFiles?.length ? { hasAttachedFiles: true } : {}),
      ...(priorToolCallsFromCtx && priorToolCallsFromCtx.length > 0
        ? { priorToolCalls: priorToolCallsFromCtx }
        : {}),
      ...(completedApprovedFromCtx && completedApprovedFromCtx.length > 0
        ? { completedApprovedCalls: completedApprovedFromCtx }
        : {}),
      model:
        data.model ??
        process.env.DEFAULT_REACT_MODEL ??
        ORCHESTRATION_CONSTANTS.DEFAULT_REACT_MODEL,
      ...(data.enableCriticReflection !== undefined
        ? { enableCriticReflection: data.enableCriticReflection }
        : {}),
      pauseOnAuthError: process.env.MOCK_TOOLS !== 'true',
      maxSelfCorrectionRetries: 2,
    };

    try {
      const result = await this.reactLoop.run(requestDto, signal);

      if (result.clarificationRequired) {
        this.logger.warn(
          `[AutonomousEngine] Phát hiện yêu cầu làm rõ: "${result.clarificationRequired.question}"`,
        );
        return this.pauseForClarification(
          context,
          result.clarificationRequired.question,
          result.clarificationRequired.candidates,
          result.toolCalls,
        );
      }

      const displayedToolCalls = this.resolveTurnDisplayTools(
        context,
        result.toolCalls,
      );

      if (displayedToolCalls.length === 0) {
        return buildAnswer(result.answer, displayedToolCalls);
      }
      return buildAnswer(result.answer, displayedToolCalls, [
        this.buildAgentStep(prompt, displayedToolCalls, result.answer),
      ]);
    } catch (error) {
      return this.handleExecuteError(error, context);
    }
  }

  // ==========================================
  // TẦNG 2: DYNAMIC SUPERVISOR PLANNING (Supervisor)
  // ==========================================

  private async executeSupervisorPlanning(context: EngineExecutionContext): Promise<AnswerResult> {
    if (!this.supervisor || !this.streamSink || !this.memoryManager) {
      this.logger.warn('[AutonomousEngine] Thiếu dependencies cho Supervisor, fallback về Frontline ReAct');
      return this.executeFrontlineReAct(context);
    }

    const supervisorAgents = await this.withNativeLookupAgent(context.agents);
    return this.runSupervisorLoop({
      data: context.data,
      replyMessageId: context.replyMessageId,
      prompt: context.prompt,
      agents: supervisorAgents,
      history: context.history,
      contextSummary: context.contextSummary,
      rounds: [],
      toolCalls: [],
      signal: context.signal,
    });
  }

  private async withNativeLookupAgent(
    agents: readonly AvailableAgentDto[],
  ): Promise<AvailableAgentDto[]> {
    if (!this.toolProvider || agents.some((a) => a.provider === NATIVE_TOOL_PROVIDER)) {
      return [...agents];
    }
    try {
      const nativeTools = await this.toolProvider.getTools(NATIVE_TOOL_PROVIDER);
      const supportsLookup = nativeTools.some(
        (t) =>
          t.name === HISTORY_SEARCH_TOOL_NAME ||
          t.name === CONV_ARTIFACT_READ_TOOL_NAME,
      );
      if (!supportsLookup) {
        return [...agents];
      }
    } catch {
      return [...agents];
    }
    return [
      ...agents,
      {
        provider: NATIVE_TOOL_PROVIDER,
        label: NATIVE_UTILITY_AGENT_LABEL,
        description: NATIVE_UTILITY_AGENT_DESCRIPTION,
      },
    ];
  }

  async runSupervisorLoop(
    options: TurnResolverRunOptions & {
      forcedStep?: DelegationDto;
      remainingSteps?: DelegationDto[];
    },
  ): Promise<AnswerResult> {
    const { forcedStep, remainingSteps, signal, ...runOptions } = options;
    const runTurn = (sig?: AbortSignal) =>
      new TurnResolverRun(
        { ...runOptions, signal: sig },
        {
          reactLoop: this.reactLoop,
          supervisor: this.supervisor!,
          streamSink: this.streamSink!,
          agentStream: this.streamSink!,
          cancellation: this.cancellation,
          checkpointPause: this.checkpointPause,
          metrics: this.metrics,
          memoryManager: this.memoryManager!,
          logger: this.logger,
        },
      ).run(forcedStep, remainingSteps);

    if (signal) {
      return runTurn(signal);
    }

    return runCancellable(
      runOptions.replyMessageId,
      this.cancellation,
      (sig) => runTurn(sig),
      () => {
        const partialText =
          runOptions.rounds.length > 0
            ? runOptions.rounds[runOptions.rounds.length - 1].result
            : undefined;
        return new TurnCancelledError(partialText);
      },
    );
  }

  async continueSupervisorRounds(
    data: EngineExecutionContext['data'],
    replyMessageId: string,
    prompt: string,
    agents: AvailableAgentDto[],
    history: EngineExecutionContext['history'],
    rounds: SupervisorRoundDto[],
    toolCalls: ToolCallTraceDto[],
    forcedStep?: DelegationDto,
    remainingSteps?: DelegationDto[],
    signal?: AbortSignal,
  ): Promise<AnswerResult> {
    return this.runSupervisorLoop({
      data,
      replyMessageId,
      prompt,
      agents,
      history,
      rounds,
      toolCalls,
      forcedStep,
      remainingSteps,
      signal,
    });
  }

  /**
   * Alias tương thích ngược cho continueSupervisorRounds
   */
  async continueRounds(
    data: EngineExecutionContext['data'],
    replyMessageId: string,
    prompt: string,
    agents: AvailableAgentDto[],
    history: EngineExecutionContext['history'],
    rounds: SupervisorRoundDto[],
    toolCalls: ToolCallTraceDto[],
    forcedStep?: DelegationDto,
    remainingSteps?: DelegationDto[],
    signal?: AbortSignal,
  ): Promise<AnswerResult> {
    return this.continueSupervisorRounds(
      data,
      replyMessageId,
      prompt,
      agents,
      history,
      rounds,
      toolCalls,
      forcedStep,
      remainingSteps,
      signal,
    );
  }

  // ==========================================
  // HITL & ERROR HANDLING
  // ==========================================

  private async handleExecuteError(
    error: unknown,
    context: EngineExecutionContext,
  ): Promise<AnswerResult> {
    if (error instanceof TurnCancelledError) throw error;

    const priorToolCalls =
      (context.metadata?.priorToolCalls as ToolCallTraceDto[]) ?? [];

    if (error instanceof ClarificationRequiredError) {
      this.logger.warn(
        `[AutonomousEngine] Tạm dừng chờ Clarification HITL: "${error.question}"`,
      );
      return this.pauseForClarification(
        context,
        error.question,
        error.candidates,
        error.toolCalls ?? [],
      );
    }

    if (error instanceof ApprovalRequiredError) {
      this.logger.warn(
        `[AutonomousEngine] Tạm dừng chờ HITL approval cho tool "${error.pendingTool.name}"`,
      );
      return this.pauseForApproval(context, error, priorToolCalls);
    }

    if (error instanceof AuthRequiredError) {
      this.logger.warn(
        `[AutonomousEngine] Tạm dừng chờ OAuth cho provider "${error.authRequest.provider}" (tool "${error.authRequest.toolName}")`,
      );
      return this.pauseForAuth(context, error, priorToolCalls);
    }

    if (error instanceof ElicitationRequiredError) {
      const target = formatElicitationPauseTarget(error.elicitationRequest);
      this.logger.warn(
        `[AutonomousEngine] Tạm dừng chờ bổ sung tham số (${target})`,
      );
      return this.pauseForElicitation(context, error, priorToolCalls);
    }

    this.logger.error(
      `[AutonomousEngine] Lỗi khi thực thi turn ${context.replyMessageId}: ${(error as Error)?.message}`,
    );
    throw error;
  }

  private async pauseForClarification(
    context: EngineExecutionContext,
    question: string,
    rawCandidates: readonly IClarificationCandidate[],
    newToolCalls: readonly ToolCallTraceDto[],
  ): Promise<AnswerResult> {
    const { data, prompt, history } = context;
    this.metrics.incrementBehaviorSignal('clarification_required');
    const priorToolCalls =
      (context.metadata?.priorToolCalls as ToolCallTraceDto[]) ?? [];
    const checkpointToolCalls = [...priorToolCalls, ...newToolCalls];
    const candidates: AvailableAgentDto[] = rawCandidates.map((c) => ({
      provider: c.id,
      label: c.label,
      description: c.description ?? '',
    }));

    const paused = await this.checkpointPause.pauseForClarification(
      data,
      prompt,
      [],
      checkpointToolCalls,
      history,
      question,
      candidates,
      [],
      EExecutionEngineMode.AUTONOMOUS,
    );
    return this.withAgentStep(
      paused,
      prompt,
      this.resolveTurnDisplayTools(context, newToolCalls),
    );
  }

  private async pauseForApproval(
    context: EngineExecutionContext,
    error: ApprovalRequiredError,
    priorToolCalls: ToolCallTraceDto[],
  ): Promise<AnswerResult> {
    const { data, prompt, history } = context;
    this.metrics.incrementBehaviorSignal('approval_required');
    const toolCalls = [...priorToolCalls, ...(error.toolCalls ?? [])];

    const approvalNeeded: ApprovalRequiredDelegateResult = {
      approvalRequired: error.pendingTool,
      // Frontline ReAct không có sub-task Supervisor; ngữ cảnh gốc đã nằm trong originalPrompt.
      task: '',
      toolCalls,
    };

    const paused = await this.checkpointPause.pauseForApproval(
      data,
      prompt,
      [],
      toolCalls,
      history,
      approvalNeeded,
      [],
      EExecutionEngineMode.AUTONOMOUS,
    );
    return this.withAgentStep(
      paused,
      prompt,
      this.resolveTurnDisplayTools(context, error.toolCalls ?? []),
    );
  }

  private async pauseForAuth(
    context: EngineExecutionContext,
    error: AuthRequiredError,
    priorToolCalls: ToolCallTraceDto[],
  ): Promise<AnswerResult> {
    const { data, prompt, history } = context;
    this.metrics.incrementBehaviorSignal('auth_required');
    const toolCalls = [...priorToolCalls, ...(error.toolCalls ?? [])];
    const paused = await this.checkpointPause.pauseForAuth(
      data,
      prompt,
      [],
      toolCalls,
      history,
      error.authRequest,
      [],
      EExecutionEngineMode.AUTONOMOUS,
    );
    return this.withAgentStep(
      paused,
      prompt,
      this.resolveTurnDisplayTools(context, error.toolCalls ?? []),
    );
  }

  private async pauseForElicitation(
    context: EngineExecutionContext,
    error: ElicitationRequiredError,
    priorToolCalls: ToolCallTraceDto[],
  ): Promise<AnswerResult> {
    const { data, prompt, history } = context;
    this.metrics.incrementBehaviorSignal('elicitation_required');
    const toolCalls = [...priorToolCalls, ...(error.toolCalls ?? [])];
    const paused = await this.checkpointPause.pauseForElicitation(
      data,
      prompt,
      [],
      toolCalls,
      history,
      error.elicitationRequest,
      [],
      EExecutionEngineMode.AUTONOMOUS,
    );
    return this.withAgentStep(
      paused,
      prompt,
      this.resolveTurnDisplayTools(context, error.toolCalls ?? []),
    );
  }

  private resolveTurnDisplayTools(
    context: EngineExecutionContext,
    newTools: readonly ToolCallTraceDto[],
  ): ToolCallTraceDto[] {
    if (!Array.isArray(context.metadata?.priorToolCalls)) {
      return [...newTools];
    }
    const rawCurrentTurn = context.metadata?.currentTurnToolCalls;
    if (!Array.isArray(rawCurrentTurn)) {
      return [...newTools];
    }
    return [...(rawCurrentTurn as ToolCallTraceDto[]), ...newTools];
  }

  private withAgentStep(
    paused: AnswerResult,
    prompt: string,
    toolCalls: ToolCallTraceDto[],
  ): AnswerResult {
    if (toolCalls.length === 0 && !paused.content?.trim()) {
      return buildAnswer(paused.content, toolCalls);
    }
    return buildAnswer(paused.content, toolCalls, [
      this.buildAgentStep(prompt, toolCalls),
    ]);
  }

  private buildAgentStep(
    prompt: string,
    toolCalls: ToolCallTraceDto[],
    result?: string,
  ): ExecutedStepDto {
    const step: ExecutedStepDto = {
      agent: this.id,
      task: prompt,
      persona: {
        role: SINGLE_AGENT_DISPLAY_PERSONA.role,
        goal: SINGLE_AGENT_DISPLAY_PERSONA.goal,
      },
      toolCalls,
    };
    if (result !== undefined) {
      step.result = result;
    }
    return step;
  }

  // ==========================================
  // RESUME KHÉP KÍN (ReAct hoặc Supervisor)
  // ==========================================

  private buildResumedTriggerData(
    checkpoint: CheckpointResponseDto,
    options?: EngineResumeOptions,
  ): IProcessAiTriggerJobData {
    const turnContext = checkpoint.turnContext;
    const conversationId = checkpoint.conversationId ?? checkpoint.channelId;
    return {
      userId: checkpoint.userId,
      channelId: conversationId,
      conversationId,
      workspaceId: checkpoint.workspaceId,
      tenantId: checkpoint.workspaceId,
      messageId: checkpoint.replyMessageId,
      botUserId: checkpoint.botUserId,
      channelType: checkpoint.channelType,
      sessionType: checkpoint.sessionType,
      ...(options?.authHeader ? { authHeader: options.authHeader } : {}),
      ...(turnContext?.allowedProviders?.length
        ? { allowedProviders: [...turnContext.allowedProviders] }
        : {}),
      ...(turnContext?.runtimeContext
        ? { runtimeContext: turnContext.runtimeContext }
        : {}),
      ...(turnContext?.model ? { model: turnContext.model } : {}),
      ...(turnContext?.artifactTurnId
        ? { artifactTurnId: turnContext.artifactTurnId }
        : {}),
      ...(turnContext?.enableCriticReflection !== undefined
        ? { enableCriticReflection: turnContext.enableCriticReflection }
        : {}),
    };
  }

  async resume(
    checkpoint: CheckpointResponseDto,
    options?: EngineResumeOptions,
  ): Promise<AnswerResult> {
    if (checkpoint.kind === ECheckpointKind.AUTH_REQUIRED && this.agentDiscovery) {
      await this.agentDiscovery.invalidateCache(
        checkpoint.userId,
        checkpoint.workspaceId,
      );
    }

    const discoveredAgents = this.agentDiscovery
      ? await this.agentDiscovery.getAvailableAgents(
          checkpoint.userId,
          checkpoint.workspaceId,
          checkpoint.turnContext?.allowedProviders,
        )
      : this.supervisor
      ? await this.supervisor.getAvailableAgents(
          checkpoint.userId,
          checkpoint.workspaceId,
        )
      : [];
    const agents = filterByAllowedProviders(
      discoveredAgents,
      checkpoint.turnContext?.allowedProviders,
    );

    // Checkpoint chỉ thuộc chu trình Supervisor khi KHÔNG phải Frontline ReAct (AUTONOMOUS / SINGLE_AGENT)
    // và mang dữ liệu điều phối của Supervisor (pendingTask, roundsSoFar, remainingSteps hoặc engineMode = dynamic_supervisor).
    const isFrontlineReActMode =
      checkpoint.engineMode === EExecutionEngineMode.AUTONOMOUS ||
      checkpoint.engineMode === EExecutionEngineMode.SINGLE_AGENT;
    const isSupervisorCheckpoint =
      !isFrontlineReActMode &&
      (Boolean(checkpoint.pendingTask) ||
        Boolean(checkpoint.roundsSoFar && checkpoint.roundsSoFar.length > 0) ||
        Boolean(checkpoint.remainingSteps && checkpoint.remainingSteps.length > 0) ||
        checkpoint.engineMode === EExecutionEngineMode.DYNAMIC_SUPERVISOR);

    if (isSupervisorCheckpoint && this.supervisor && this.streamSink && this.memoryManager) {
      this.logger.log(`[AutonomousEngine] Resume chu trình Dynamic Supervisor cho checkpoint ${checkpoint.id}`);
      return this.resumeSupervisorCheckpoint(checkpoint, agents, options);
    }

    if (checkpoint.kind === ECheckpointKind.CLARIFICATION) {
      return this.resumeReActClarification(checkpoint, agents, options);
    }

    if (checkpoint.kind === ECheckpointKind.APPROVAL) {
      return this.resumeReActApproval(checkpoint, agents, options);
    }

    if (checkpoint.kind === ECheckpointKind.AUTH_REQUIRED) {
      return this.resumeReActAuth(checkpoint, agents, options);
    }

    if (checkpoint.kind === ECheckpointKind.ELICITATION) {
      return this.resumeReActElicitation(checkpoint, agents, options);
    }

    throw new Error(`[AutonomousEngine] Không hỗ trợ checkpoint kind=${checkpoint.kind}`);
  }

  private async resumeSupervisorCheckpoint(
    checkpoint: CheckpointResponseDto,
    agents: AvailableAgentDto[],
    options?: EngineResumeOptions,
  ): Promise<AnswerResult> {
    const triggerData = this.buildResumedTriggerData(checkpoint, options);

    if (checkpoint.kind === ECheckpointKind.CLARIFICATION) {
      const forcedStep: DelegationDto = {
        agent: checkpoint.selectedProvider!,
        task: checkpoint.pendingTask,
      };
      return this.continueSupervisorRounds(
        triggerData,
        checkpoint.replyMessageId,
        checkpoint.originalPrompt,
        agents,
        checkpoint.history,
        checkpoint.roundsSoFar,
        [],
        forcedStep,
        checkpoint.remainingSteps,
      );
    }

    if (checkpoint.kind === ECheckpointKind.AUTH_REQUIRED) {
      const pendingProvider = checkpoint.pendingTool?.provider;
      const reQueuedStep: DelegationDto | undefined = pendingProvider
        ? {
            agent: pendingProvider,
            task: checkpoint.pendingTask || checkpoint.originalPrompt,
          }
        : undefined;
      return this.continueSupervisorRounds(
        triggerData,
        checkpoint.replyMessageId,
        checkpoint.originalPrompt,
        agents,
        checkpoint.history,
        checkpoint.roundsSoFar,
        checkpoint.toolCalls ?? [],
        reQueuedStep,
        checkpoint.remainingSteps,
      );
    }

    if (checkpoint.kind === ECheckpointKind.ELICITATION) {
      return this.resumeSupervisorElicitation(checkpoint, agents, triggerData);
    }

    return this.executeSupervisorApprovedTool(checkpoint, agents, triggerData);
  }

  private async resumeSupervisorElicitation(
    checkpoint: CheckpointResponseDto,
    agents: AvailableAgentDto[],
    triggerData: EngineExecutionContext['data'],
  ): Promise<AnswerResult> {
    if (!checkpoint.pendingTool) {
      return this.continueSupervisorRounds(
        triggerData,
        checkpoint.replyMessageId,
        buildLlmElicitationResumePrompt(checkpoint),
        agents,
        checkpoint.history,
        checkpoint.roundsSoFar,
        checkpoint.toolCalls ?? [],
        undefined,
        undefined,
      );
    }
    const destructive = await isPendingToolDestructive(
      this.toolProvider,
      checkpoint.pendingTool,
      checkpoint.userId,
      checkpoint.workspaceId,
    );
    if (destructive) {
      return this.pauseSupervisorForDestructiveTool(checkpoint, triggerData);
    }
    return this.executeSupervisorApprovedTool(checkpoint, agents, triggerData);
  }

  private pauseSupervisorForDestructiveTool(
    checkpoint: CheckpointResponseDto,
    triggerData: EngineExecutionContext['data'],
  ): Promise<AnswerResult> {
    return this.checkpointPause.pauseForApproval(
      triggerData,
      checkpoint.originalPrompt,
      checkpoint.roundsSoFar,
      checkpoint.toolCalls ?? [],
      checkpoint.history,
      {
        approvalRequired: checkpoint.pendingTool!,
        task: checkpoint.pendingTask,
        toolCalls: checkpoint.toolCalls ?? [],
      },
      checkpoint.remainingSteps,
      checkpoint.engineMode,
    );
  }

  private async executeSupervisorApprovedTool(
    checkpoint: CheckpointResponseDto,
    agents: AvailableAgentDto[],
    triggerData: EngineExecutionContext['data'],
  ): Promise<AnswerResult> {
    const pendingTool = checkpoint.pendingTool!;
    const { resultText, isError } = await executeApprovedTool(
      {
        toolProvider: this.toolProvider!,
        markToolExecuted: this.checkpointService
          ? (dto) => this.checkpointService!.markToolExecuted(dto)
          : undefined,
      },
      checkpoint,
      pendingTool,
    );

    if (isError) {
      return buildAnswer(buildApprovedToolFailureMessage(pendingTool.name, resultText), []);
    }

    const budget = this.memoryManager?.buildBudget(
      process.env.DEFAULT_REACT_MODEL ?? ORCHESTRATION_CONSTANTS.DEFAULT_REACT_MODEL,
    );
    const cappedResult = budget
      ? capToolResultSize(resultText, budget.toolResultCharBudget)
      : resultText;

    const rounds = [
      ...checkpoint.roundsSoFar,
      {
        agent: pendingTool.provider,
        task: checkpoint.pendingTask,
        result: cappedResult,
      },
    ];

    return this.continueSupervisorRounds(
      triggerData,
      checkpoint.replyMessageId,
      checkpoint.originalPrompt,
      agents,
      checkpoint.history,
      rounds,
      [],
      undefined,
      checkpoint.remainingSteps,
    );
  }

  private async resumeReActClarification(
    checkpoint: CheckpointResponseDto,
    agents: AvailableAgentDto[],
    options?: EngineResumeOptions,
  ): Promise<AnswerResult> {
    const selectedAgent = agents.find((a) => a.provider === checkpoint.selectedProvider);
    const candidateLabel = selectedAgent?.label ?? checkpoint.selectedProvider ?? '';
    const clarifiedPrompt = buildClarifiedPrompt(
      checkpoint.originalPrompt,
      candidateLabel,
      checkpoint.selectedProvider,
    );

    const context: EngineExecutionContext = {
      data: this.buildResumedTriggerData(checkpoint, options),
      replyMessageId: checkpoint.replyMessageId,
      prompt: clarifiedPrompt,
      agents,
      history: checkpoint.history,
      metadata: {
        priorToolCalls: checkpoint.toolCalls ?? [],
      },
    };

    return this.execute(context);
  }

  private async resumeReActElicitation(
    checkpoint: CheckpointResponseDto,
    agents: AvailableAgentDto[],
    options?: EngineResumeOptions,
  ): Promise<AnswerResult> {
    const triggerData = this.buildResumedTriggerData(checkpoint, options);
    const pendingTool = checkpoint.pendingTool;
    if (!pendingTool) {
      return this.execute({
        data: triggerData,
        replyMessageId: checkpoint.replyMessageId,
        prompt: buildLlmElicitationResumePrompt(checkpoint),
        agents,
        history: checkpoint.history,
        metadata: { priorToolCalls: checkpoint.toolCalls ?? [] },
      });
    }
    if (!this.toolProvider) {
      throw new Error(
        '[AutonomousEngine] Checkpoint elicitation thiếu pendingTool hoặc toolProvider',
      );
    }

    const destructive = await isPendingToolDestructive(
      this.toolProvider,
      pendingTool,
      checkpoint.userId,
      checkpoint.workspaceId,
    );
    if (destructive) {
      return this.checkpointPause.pauseForApproval(
        triggerData,
        checkpoint.originalPrompt,
        [],
        checkpoint.toolCalls ?? [],
        checkpoint.history,
        {
          approvalRequired: pendingTool,
          task: checkpoint.pendingTask,
          toolCalls: checkpoint.toolCalls ?? [],
        },
        [],
        EExecutionEngineMode.AUTONOMOUS,
      );
    }

    const markToolExecuted = this.checkpointService
      ? (dto: { id: string }) => this.checkpointService!.markToolExecuted(dto)
      : undefined;
    const { resultText, isError, trace } = await executeApprovedTool(
      { toolProvider: this.toolProvider, markToolExecuted },
      checkpoint,
      pendingTool,
    );
    if (isError) {
      return buildAnswer(
        buildApprovedToolFailureMessage(pendingTool.name, resultText),
        [],
      );
    }

    const priorToolCalls: ToolCallTraceDto[] = [
      ...(checkpoint.toolCalls ?? []),
      trace,
    ];
    const followUpPrompt = buildElicitationFollowUpPrompt({
      originalPrompt: checkpoint.originalPrompt,
      provider: pendingTool.provider,
      toolName: pendingTool.name,
      resultText,
      priorToolCalls: checkpoint.toolCalls ?? [],
    });
    const context: EngineExecutionContext = {
      data: triggerData,
      replyMessageId: checkpoint.replyMessageId,
      prompt: followUpPrompt,
      agents,
      history: checkpoint.history,
      metadata: { priorToolCalls, currentTurnToolCalls: [trace] },
    };
    return this.execute(context);
  }

  private async resumeReActAuth(
    checkpoint: CheckpointResponseDto,
    agents: AvailableAgentDto[],
    options?: EngineResumeOptions,
  ): Promise<AnswerResult> {
    const provider = checkpoint.pendingTool?.provider ?? '';
    const resumedPrompt = buildAuthResumedPrompt({
      originalPrompt: checkpoint.originalPrompt,
      provider,
      toolName: checkpoint.pendingTool?.name,
      priorToolCalls: checkpoint.toolCalls,
    });

    const context: EngineExecutionContext = {
      data: this.buildResumedTriggerData(checkpoint, options),
      replyMessageId: checkpoint.replyMessageId,
      prompt: resumedPrompt,
      agents,
      history: checkpoint.history,
      metadata: {
        priorToolCalls: checkpoint.toolCalls ?? [],
      },
    };

    return this.execute(context);
  }

  private async loadRemainingArtifactsSafely(
    artifactTurnId: string | undefined,
  ): Promise<string[]> {
    if (!this.tmpManager || !artifactTurnId) {
      return [];
    }
    try {
      return await this.tmpManager.listTurnFiles(artifactTurnId);
    } catch (error: unknown) {
      this.logger.warn(
        `loadRemainingArtifactsSafely() failed for ${artifactTurnId}: ${(error as Error).message}`,
      );
      return [];
    }
  }

  private async resumeReActApproval(
    checkpoint: CheckpointResponseDto,
    agents: AvailableAgentDto[],
    options?: EngineResumeOptions,
  ): Promise<AnswerResult> {
    const pendingTool = checkpoint.pendingTool;
    if (!pendingTool) {
      throw new Error('[AutonomousEngine] Checkpoint approval thiếu thông tin pendingTool');
    }

    if (!this.toolProvider) {
      throw new Error('[AutonomousEngine] Thiếu toolProvider để thực thi tool đã duyệt');
    }

    const {
      resultText: toolResultText,
      isError,
      trace: executedPendingTool,
    } = await executeApprovedTool(
      {
        toolProvider: this.toolProvider,
        markToolExecuted: this.checkpointService
          ? (dto) => this.checkpointService!.markToolExecuted(dto)
          : undefined,
      },
      checkpoint,
      pendingTool,
    );

    if (isError) {
      return buildAnswer(buildApprovedToolFailureMessage(pendingTool.name, toolResultText), []);
    }

    const priorToolCalls: ToolCallTraceDto[] = [
      ...(checkpoint.toolCalls ?? []),
      executedPendingTool,
    ];
    const completedApprovedCalls: CompletedApprovedCall[] = [
      {
        tool: `${pendingTool.provider}.${pendingTool.name}`,
        argsPreview: formatArgsPreview(pendingTool.args),
        targetKey: extractTargetKeyFromArgs(pendingTool.args),
      },
    ];

    const artifactTurnId = checkpoint.turnContext
      ? checkpoint.turnContext.artifactTurnId
      : undefined;
    const remainingArtifacts =
      await this.loadRemainingArtifactsSafely(artifactTurnId);

    const followUpPrompt = buildApprovalFollowUpPrompt({
      originalPrompt: checkpoint.originalPrompt,
      provider: pendingTool.provider,
      toolName: pendingTool.name,
      resultText: toolResultText,
      priorToolCalls: checkpoint.toolCalls ?? [],
      artifactTurnId,
      remainingArtifacts,
    });

    const context: EngineExecutionContext = {
      data: this.buildResumedTriggerData(checkpoint, options),
      replyMessageId: checkpoint.replyMessageId,
      prompt: followUpPrompt,
      agents,
      history: checkpoint.history,
      metadata: {
        priorToolCalls,
        currentTurnToolCalls: [executedPendingTool],
        completedApprovedCalls,
      },
    };

    return this.execute(context);
  }
}
