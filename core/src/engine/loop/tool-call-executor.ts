import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { traceable } from 'langsmith/traceable';
import {
  ORCHESTRATION_CONSTANTS,
  EStepExecutionStatus,
  EAgentStreamStepType,
  CONV_ARTIFACT_OFFLOAD_NOTE,
  CONV_ARTIFACT_READ_TOOL_NAME,
  CONV_ARTIFACT_STATUS,
  EXECUTE_WRITE_QUERY_TOOL,
  HISTORY_SEARCH_TOOL_NAME,
  NATIVE_TOOL_PROVIDER,
  SQL_SERVER_PROVIDER,
  USER_INPUT_ELICITATION_INVALID_ARGS_MSG,
  USER_INPUT_ELICITATION_TOOL_NAME,
} from '@agent/core/constants';
import { extractTextFromMcpResult } from '@agent/core/common';
import { IStreamSink, IToolProvider, ToolContext } from '../../contracts';
import {
  RunReactLoopRequestDto,
  ToolCallTraceDto,
} from '../../contracts/dtos/react-loop.dto';
import { LlmToolCall, LlmToolResult } from '../../contracts/engine/llm-strategy.interface';

import { ApprovalRequiredError } from './errors/approval-required.error';
import { AuthRequiredError } from './errors/auth-required.error';
import {
  ClarificationRequiredError,
  ElicitationRequiredError,
  EToolFailureCategory,
  IClarificationCandidate,
  IArtifactTmpManager,
} from '../../contracts';
import {
  CallToolRequestDto,
  CallToolResponseDto,
  McpToolDto,
} from '../../contracts/dtos/mcp.dto';
import {
  ConversationArtifactEnvelope,
  IConversationArtifactStore,
} from '../../contracts/storage/conversation-artifact.interface';
import { abortableSleep } from '../../common/async/abortable-sleep.util';
import { capToolResultSize } from '../../common/text/token-budget.util';
import {
  classifyToolError,
  formatArgsPreview,
  formatResultPreview,
  isComputeCapableTurn,
  matchesCompletedApprovedCall,
  parseInsertValues,
} from './utils/tool-execution.util';
import {
  buildApprovedActionDuplicateBlockedMessage,
  buildCachedRepeatFeedText,
  buildEscalationDetail,
  buildIdempotencyBlockedMessage,
  buildMergedSqlBatchResult,
  buildRepeatedToolCallMessage,
  buildToolExecutionErrorMessage,
} from './utils/react-loop-prompt.util';
import { PiiScrubberUtil } from '../../common/text/pii/pii-scrubber.util';
import { formatActionSummary } from '../../common/action-summary';
import { MemoryManagerService } from '../../memory/memory-manager.service';
import {
  type RepeatPolicyResult,
  ToolRepeatGuard,
} from './guards/tool-repeat-guard';
import { InsertAccumulator } from './guards/insert-accumulator';
import { ToolRiskGate } from './guards/tool-risk-gate';
import {
  createDefaultToolGuards,
  resolveTurnArtifactId,
} from './guards/default-tool-guards.factory';
import type {
  IToolExecutionGuard,
  IToolGuardContext,
  IToolGuardOutcomeContext,
  IToolGuardToolRef,
} from '../../contracts/engine/tool-execution-guard.interface';
import { ToolFailureReflector } from './reflection/tool-failure-reflector';
import { tryOffloadPayloadToDisk } from './utils/tool-payload-offloader.util';
import {
  isDelegatedAuthTool,
  sanitizeDelegatedToolOutput,
} from './utils/untrusted-tool-output.util';
import {
  extractMissingElicitationSpec,
  normalizeLlmElicitationSpec,
  parseStructuredElicitationError,
} from './utils/elicitation-schema.util';
import {
  EPolicyStatus,
  EscalationRequiredError,
  ActionAuditService,
} from '../../security';
import type {
  CompletedApprovedCall,
  PreparedToolCall,
} from '../../contracts/engine/tool-execution.types';
import {
  ToolCallExecutorDeps,
  ToolCallExecutorOptions,
} from './tool-executor.interface';

/**
 * Thực thi 1 tool call: hỏi ToolRiskGate xem có cho chạy không (destructive?
 * auto-approve INSERT?), dedup/cache theo ToolRepeatGuard, retry lỗi tạm thời
 * (transient), gọi MCP thật, ghi trace + emit step lên FE. Tách khỏi
 * ReactLoopRun để test được trực tiếp thay vì chỉ suy ra qua số lần gọi mock.
 * Xem thiết kế đầy đủ (WHY): docs/orchestration/code-notes/react-loop.service.md
 */
export class ToolCallExecutor {
  private readonly dto: RunReactLoopRequestDto;
  private readonly mcpTools: McpToolDto[];
  private readonly reactModelId: string;
  private readonly signal: AbortSignal;

  private readonly toolProvider: IToolProvider;
  private readonly streamSink: IStreamSink;
  private readonly memoryManager: MemoryManagerService;
  private readonly logger: Logger;
  private readonly repeatGuard: ToolRepeatGuard;
  private readonly insertAccumulator: InsertAccumulator;
  private readonly riskGate: ToolRiskGate;
  private readonly guards: readonly IToolExecutionGuard[];
  private readonly actionAudit?: ActionAuditService;
  private readonly tmpManager?: IArtifactTmpManager;
  private readonly conversationArtifactStore?: IConversationArtifactStore;
  private readonly reflector: ToolFailureReflector;

  private readonly toolCalls: ToolCallTraceDto[] = [];
  private readonly toolToProviderMap?: Map<string, string>;
  private readonly consecutiveFailuresByTool = new Map<string, number>();
  private readonly completedApprovedCalls: CompletedApprovedCall[];

  // handleToolCall() bind + traceable() 1 LẦN ở constructor — gọi trực tiếp
  // this.handleToolCall(...) trong run() sẽ KHÔNG lên trace LangSmith.
  private readonly tracedHandleToolCall: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<string>;

  constructor(options: ToolCallExecutorOptions, deps: ToolCallExecutorDeps) {
    this.dto = options.dto;
    this.mcpTools = options.mcpTools;
    this.reactModelId = options.reactModelId;
    this.signal = options.signal;
    this.toolToProviderMap = options.toolToProviderMap;

    this.toolProvider = (deps.toolProvider ?? deps.mcpClient)!;
    this.streamSink = (deps.streamSink ?? deps.agentStream)!;
    this.memoryManager = deps.memoryManager;
    this.logger = deps.logger;
    this.repeatGuard = deps.repeatGuard;
    this.insertAccumulator = deps.insertAccumulator;
    this.riskGate = deps.riskGate;
    this.guards =
      deps.guards ??
      createDefaultToolGuards({
        dto: options.dto,
        mcpTools: options.mcpTools,
        tmpManager: deps.tmpManager,
      });
    this.actionAudit = deps.actionAudit;
    this.tmpManager = deps.tmpManager;
    this.conversationArtifactStore = deps.conversationArtifactStore;
    this.reflector = new ToolFailureReflector();
    this.completedApprovedCalls = this.seedPriorTurnState(options.dto);

    this.tracedHandleToolCall = traceable(
      (name: string, args: Record<string, unknown>) =>
        this.handleToolCall(name, args),
      { name: 'mcp.callTool' },
    );
  }

  private seedPriorTurnState(
    dto: RunReactLoopRequestDto,
  ): CompletedApprovedCall[] {
    const approved: CompletedApprovedCall[] = [
      ...(dto.completedApprovedCalls ?? []),
    ];
    for (const tc of dto.priorToolCalls ?? []) {
      if (tc.status !== EStepExecutionStatus.SUCCESS || !tc.argsPreview) continue;
      this.repeatGuard.seedPriorCall(
        tc.tool,
        tc.argsPreview,
        tc.resultPreview ?? '',
      );
      if (this.isKnownDestructiveTool(tc.tool)) {
        approved.push({ tool: tc.tool, argsPreview: tc.argsPreview });
      }
    }
    return approved;
  }

  private isKnownDestructiveTool(toolName: string): boolean {
    if (this.riskGate.isDestructive(toolName)) return true;
    const dotIdx = toolName.indexOf('.');
    if (dotIdx === -1) return false;
    const provider = toolName.slice(0, dotIdx);
    const rawName = toolName.slice(dotIdx + 1);
    return (
      this.riskGate.isDestructive(`${provider}__${rawName}`) ||
      this.riskGate.isDestructive(rawName)
    );
  }

  getToolCalls(): ToolCallTraceDto[] {
    return this.toolCalls;
  }

  hasAnySuccessfulToolCall(): boolean {
    return this.toolCalls.some((tc) => tc.status === 'success');
  }

  private resolveToolCall(name: string): { provider: string; rawName: string } {
    const provider = this.toolToProviderMap?.get(name) ?? this.dto.provider;
    let rawName = name;
    if (name.startsWith(`${provider}__`)) {
      rawName = name.slice(provider.length + 2);
    }
    return { provider, rawName };
  }

  async run(toolCalls: LlmToolCall[]): Promise<LlmToolResult[]> {
    this.invokeGuardBatchHook('beginBatch');
    const preparedCalls = this.prepareToolCalls(toolCalls);
    const lastRunBySignature = new Map<string, Promise<unknown>>();
    const lastRunByTable = new Map<string, Promise<unknown>>();

    const runs = preparedCalls.map(({ call }) => {
      const signature = `${call.name}:${JSON.stringify(call.args)}`;
      const tableKey = this.resolveInsertTableKey(call);
      const waitFor = [
        lastRunBySignature.get(signature),
        tableKey ? lastRunByTable.get(tableKey) : undefined,
      ].filter((p): p is Promise<unknown> => !!p);

      let run: Promise<string>;
      if (waitFor.length > 0) {
        run = Promise.allSettled(waitFor).then(() =>
          this.tracedHandleToolCall(call.name, call.args),
        );
      } else {
        run = this.tracedHandleToolCall(call.name, call.args);
      }

      lastRunBySignature.set(signature, run);
      if (tableKey) lastRunByTable.set(tableKey, run);
      return run;
    });

    const preparedResults = await Promise.all(runs);
    this.invokeGuardBatchHook('commitBatch');
    const resultsBySourceIndex = new Map<number, LlmToolResult>();

    preparedCalls.forEach((prepared, preparedIndex) => {
      const primarySourceIndex = prepared.sourceIndexes[0];
      const primaryCall = toolCalls[primarySourceIndex];
      const content = preparedResults[preparedIndex] as string;

      prepared.sourceIndexes.forEach((sourceIndex, indexInBatch) => {
        const sourceCall = toolCalls[sourceIndex];
        resultsBySourceIndex.set(sourceIndex, {
          id: sourceCall.id,
          name: sourceCall.name,
          content:
            indexInBatch === 0
              ? content
              : buildMergedSqlBatchResult(
                  primaryCall.id ?? primarySourceIndex + 1,
                ),
        });
      });
    });

    return toolCalls.map(
      (call, index) =>
        resultsBySourceIndex.get(index) ?? {
          id: call.id,
          name: call.name,
          content: 'Tool call result was not produced.',
        },
    );
  }

  private prepareToolCalls(toolCalls: LlmToolCall[]): PreparedToolCall[] {
    const hasSqlServer =
      this.dto.provider === SQL_SERVER_PROVIDER ||
      toolCalls.some((c) => this.resolveToolCall(c.name).provider === SQL_SERVER_PROVIDER);
    if (!hasSqlServer) {
      return toolCalls.map((call, index) => ({ call, sourceIndexes: [index] }));
    }

    const prepared: PreparedToolCall[] = [];
    const batchIndexByTable = new Map<string, number>();

    toolCalls.forEach((call, sourceIndex) => {
      let query: string | undefined;
      const { provider: callProvider, rawName } = this.resolveToolCall(call.name);
      if (
        callProvider === SQL_SERVER_PROVIDER &&
        rawName === EXECUTE_WRITE_QUERY_TOOL &&
        typeof call.args.query === 'string'
      ) {
        query = call.args.query;
      }
      const parsed = query ? parseInsertValues(query) : null;

      if (!parsed) {
        prepared.push({ call, sourceIndexes: [sourceIndex] });
        return;
      }

      const existingIndex = batchIndexByTable.get(parsed.tableSignature);
      if (existingIndex === undefined) {
        batchIndexByTable.set(parsed.tableSignature, prepared.length);
        prepared.push({
          call: { ...call, args: { ...call.args } },
          sourceIndexes: [sourceIndex],
          insertBatch: {
            insertPrefix: parsed.insertPrefix,
            tuples: new Set(parsed.tuples),
          },
        });
        return;
      }

      const existing = prepared[existingIndex];
      existing.sourceIndexes.push(sourceIndex);
      parsed.tuples.forEach((tuple) => existing.insertBatch!.tuples.add(tuple));
    });

    prepared.forEach((entry) => {
      if (!entry.insertBatch || entry.sourceIndexes.length === 1) return;
      entry.call.args.query = `${entry.insertBatch.insertPrefix} ${Array.from(entry.insertBatch.tuples).join(', ')}`;
    });

    return prepared;
  }

  private resolveInsertTableKey(call: LlmToolCall): string | null {
    const { provider, rawName } = this.resolveToolCall(call.name);
    if (
      provider !== SQL_SERVER_PROVIDER ||
      rawName !== EXECUTE_WRITE_QUERY_TOOL
    ) {
      return null;
    }
    const query =
      typeof call.args.query === 'string' ? call.args.query : undefined;
    if (!query) return null;
    return this.insertAccumulator.tableKeyFor(query);
  }

  private async handleToolCall(
    name: string,
    args: Record<string, unknown>,
  ): Promise<string> {
    const { provider, rawName } = this.resolveToolCall(name);
    const displayName = `${provider}.${rawName}`;
    const argsPreview = formatArgsPreview(args);
    // 1 id cho MỖI lời gọi tool của model — gắn vào cả tool_call lẫn tool_result
    // để client ghép đúng cặp khi cùng 1 tool bị gọi nhiều lần trong 1 turn.
    const toolCallId = `call_${randomUUID()}`;
    const toolDef = this.mcpTools.find((t) => t.name === name);
    const friendlySummary = formatActionSummary({
      provider,
      toolName: rawName,
      args,
      toolDescription: toolDef?.description,
    });

    if (rawName === USER_INPUT_ELICITATION_TOOL_NAME) {
      return this.handleUserInputElicitationCall(args, displayName, argsPreview, toolCallId, friendlySummary);
    }

    const blocked = await this.checkPreflightAndPreGuards(
      name,
      provider,
      rawName,
      args,
      displayName,
      argsPreview,
      toolCallId,
      friendlySummary,
    );
    if (blocked !== undefined) return blocked;

    // 1c. Kiểm tra thiếu 1-3 tham số đầu vào bắt buộc (0 token LLM) trước Policy/Approval
    const effectiveArgs = this.withDefaultTurnId(name, rawName, args);
    this.throwIfMissingInputElicitation(toolDef, provider, rawName, effectiveArgs);

    // 2. Thẩm định chính sách kinh doanh (Declarative Policy Engine / Semantic RAG)
    const policyRejection = await this.applyPolicy(
      name,
      args,
      displayName,
      argsPreview,
      toolCallId,
      friendlySummary,
    );
    if (policyRejection !== undefined) return policyRejection;

    if (this.riskGate.isDestructive(name)) {
      return this.handleDestructiveToolCall(
        name,
        args,
        displayName,
        argsPreview,
        toolCallId,
        friendlySummary,
      );
    }

    return this.executeTrackedToolCall(
      name,
      args,
      displayName,
      argsPreview,
      toolCallId,
      friendlySummary,
    );
  }

  private async checkPreflightAndPreGuards(
    name: string,
    provider: string,
    rawName: string,
    args: Record<string, unknown>,
    displayName: string,
    argsPreview: string,
    toolCallId: string,
    friendlySummary?: string,
  ): Promise<string | undefined> {
    const preflightBlock = await this.checkPreflightOrReject(
      name,
      provider,
      rawName,
      args,
      displayName,
      argsPreview,
      toolCallId,
      friendlySummary,
    );
    if (preflightBlock !== undefined) return preflightBlock;

    return this.runPreExecutionGuards(
      name,
      provider,
      rawName,
      args,
      displayName,
      argsPreview,
      toolCallId,
      friendlySummary,
    );
  }

  private async checkPreflightOrReject(
    name: string,
    provider: string,
    rawName: string,
    args: Record<string, unknown>,
    displayName: string,
    argsPreview: string,
    toolCallId: string,
    friendlySummary?: string,
  ): Promise<string | undefined> {
    const preflightError = this.riskGate.checkPreflight
      ? await this.riskGate.checkPreflight(name)
      : null;
    if (!preflightError) return undefined;

    this.logger.warn(
      `tool_call ${displayName} bị từ chối bởi Preflight Guard: ${preflightError}`,
    );
    if (this.dto.pauseOnAuthError) {
      throw new AuthRequiredError(
        { provider, toolName: rawName, args },
        this.toolCalls,
        preflightError,
      );
    }
    return this.rejectCall(
      displayName,
      argsPreview,
      toolCallId,
      friendlySummary,
      preflightError,
    );
  }

  // Thẩm định chính sách kinh doanh: trả thông báo từ chối nếu vi phạm, ném lỗi escalation/
  // approval nếu cần; undefined nghĩa là được đi tiếp.
  private async applyPolicy(
    name: string,
    args: Record<string, unknown>,
    displayName: string,
    argsPreview: string,
    toolCallId: string,
    friendlySummary?: string,
  ): Promise<string | undefined> {
    const { provider, rawName } = this.resolveToolCall(name);
    const policyResult = this.riskGate.evaluatePolicy
      ? await this.riskGate.evaluatePolicy(name, args)
      : null;
    if (policyResult) {
      if (policyResult.status === EPolicyStatus.POLICY_VIOLATION) {
        const violationMsg = `[Chính sách kinh doanh] Từ chối thực thi: ${policyResult.reason}`;
        this.logger.warn(`tool_call ${displayName} vi phạm chính sách: ${policyResult.reason}`);
        return this.rejectCall(
          displayName,
          argsPreview,
          toolCallId,
          friendlySummary,
          violationMsg,
        );
      }
      if (policyResult.status === EPolicyStatus.EXCEEDS_AI_AUTHORITY) {
        this.logger.warn(
          `tool_call ${displayName} vượt quá thẩm quyền AI, cần escalation: ${policyResult.reason}`,
        );
        throw new EscalationRequiredError(
          policyResult.reason || `Hành động vượt quá thẩm quyền AI`,
          undefined,
          buildEscalationDetail(
            displayName,
            policyResult.currentAmount,
            policyResult.thresholdLimit,
          ),
          policyResult.currentAmount,
        );
      }
      if (policyResult.status === EPolicyStatus.USER_CONFIRMATION_REQUIRED) {
        this.logger.log(
          `tool_call ${displayName} cần người dùng xác nhận theo chính sách`,
        );
        throw new ApprovalRequiredError(
          { provider, name: rawName, args },
          this.toolCalls,
        );
      }
    }
    return undefined;
  }

  private async checkRepeatOrSeededCache(
    name: string,
    signature: string,
    policy: RepeatPolicyResult,
    displayName: string,
    argsPreview: string,
    toolCallId: string,
    friendlySummary?: string,
  ): Promise<string | undefined> {
    if (policy.cacheable) {
      const inTurnCached =
        policy.attempts > 1
          ? this.repeatGuard.getCachedSuccess(signature)
          : undefined;
      if (inTurnCached) {
        this.notifyGuardsCacheHit(name);
        return this.reuseCachedCall(
          displayName,
          argsPreview,
          policy.attempts,
          inTurnCached,
          toolCallId,
          friendlySummary,
        );
      }

      const seededPrior = this.repeatGuard.getSeededPriorSuccess(
        displayName,
        argsPreview,
      );
      if (seededPrior) {
        this.notifyGuardsCacheHit(name);
        return this.reuseCachedCall(
          displayName,
          argsPreview,
          Math.max(2, policy.attempts),
          seededPrior,
          toolCallId,
          friendlySummary,
        );
      }
    }

    if (policy.attempts > policy.limit) {
      return this.blockRepeatedCall(
        name,
        displayName,
        argsPreview,
        policy.attempts,
        toolCallId,
        friendlySummary,
      );
    }
    return undefined;
  }

  private async executeTrackedToolCall(
    name: string,
    args: Record<string, unknown>,
    displayName: string,
    argsPreview: string,
    toolCallId: string,
    friendlySummary?: string,
  ): Promise<string> {
    const signature = `${name}:${JSON.stringify(args)}`;
    const policy = this.repeatGuard.evaluateAttempt(
      signature,
      ORCHESTRATION_CONSTANTS.MAX_SAME_TOOL_CALL_REPEATS,
      isDelegatedAuthTool(this.mcpTools, name),
    );
    const shortCircuit = await this.checkRepeatOrSeededCache(
      name,
      signature,
      policy,
      displayName,
      argsPreview,
      toolCallId,
      friendlySummary,
    );
    if (shortCircuit !== undefined) return shortCircuit;

    const idempotency = this.riskGate.acquireIdempotency
      ? await this.riskGate.acquireIdempotency(name, args)
      : { success: true, key: '' };
    if (!idempotency.success) {
      const msg = buildIdempotencyBlockedMessage(idempotency.reason);
      this.logger.warn(`tool_call ${displayName} bị khóa bởi Idempotency: ${idempotency.reason}`);
      return this.rejectCall(
        displayName,
        argsPreview,
        toolCallId,
        friendlySummary,
        msg,
      );
    }

    try {
      const result = await this.runToolCall(
        name,
        args,
        displayName,
        argsPreview,
        signature,
        toolCallId,
        friendlySummary,
        policy.cacheable,
      );
      if (this.riskGate.completeIdempotency && idempotency.key) {
        await this.riskGate.completeIdempotency(idempotency.key, result);
      }

      await this.auditSuccess(name, args, idempotency.key);

      return result;
    } catch (error) {
      if (this.riskGate.releaseIdempotency && idempotency.key) {
        await this.riskGate.releaseIdempotency(idempotency.key);
      }
      throw error;
    }
  }

  private async auditSuccess(
    name: string,
    args: Record<string, unknown>,
    idempotencyKey: string | undefined,
  ): Promise<void> {
    if (!this.actionAudit) return;
    await this.actionAudit.record({
      userId: this.dto.userId,
      tenantId: this.dto.workspaceId,
      actionType: name,
      entityId: String(args.orderId ?? args.id ?? args.order_id ?? ''),
      amount: typeof args.amount === 'number' ? args.amount : undefined,
      evaluationStatus: 'SUCCESS',
      reviewer: 'AI',
      idempotencyKey,
      metadata: args,
    });
  }

  /** Risk Gate (Giai đoạn 3, HITL) — chặn TRƯỚC KHI thực thi, trừ khi model
   * ghi thiếu dòng so với yêu cầu (nhắc sửa lại thay vì đẩy lên duyệt ngay). */
  private async handleDestructiveToolCall(
    name: string,
    args: Record<string, unknown>,
    displayName: string,
    argsPreview: string,
    toolCallId: string,
    friendlySummary?: string,
  ): Promise<string> {
    const shortfallMessage = await this.riskGate.checkBulkInsertShortfall(
      displayName,
      argsPreview,
      args,
    );
    if (shortfallMessage) {
      this.logger.warn(
        `tool_call ${displayName} bị chặn TRƯỚC approval: ${shortfallMessage}`,
      );
      return this.rejectCall(
        displayName,
        argsPreview,
        toolCallId,
        friendlySummary,
        shortfallMessage,
      );
    }

    if (this.riskGate.isAutoApprovableInsert(name, args)) {
      this.logger.log(
        `tool_call ${displayName} tự chạy — INSERT rủi ro thấp (không đụng dữ liệu cũ), bỏ qua bước duyệt`,
      );
      const result = await this.executeTrackedToolCall(
        name,
        args,
        displayName,
        argsPreview,
        toolCallId,
        friendlySummary,
      );
      this.riskGate.clearAccumulatorFor(args.query as string);
      return result;
    }

    const { provider, rawName } = this.resolveToolCall(name);
    const effectiveArgs = this.withDefaultTurnId(name, rawName, args);
    this.logger.log(
      `tool_call ${displayName} requires approval — blocked before execution`,
    );
    throw new ApprovalRequiredError(
      { provider, name: rawName, args: effectiveArgs },
      this.toolCalls,
    );
  }

  private invokeGuardBatchHook(hook: 'beginBatch' | 'commitBatch'): void {
    for (const guard of this.guards) {
      guard[hook]?.();
    }
  }

  private buildGuardToolRef(
    name: string,
    resolvedProvider?: string,
    resolvedRawName?: string,
  ): IToolGuardToolRef {
    const split =
      resolvedProvider !== undefined && resolvedRawName !== undefined
        ? { provider: resolvedProvider, rawName: resolvedRawName }
        : this.resolveToolCall(name);
    const toolDef = this.mcpTools.find((t) => t.name === name);
    return {
      name,
      rawName: split.rawName,
      displayName: `${split.provider}.${split.rawName}`,
      provider: split.provider,
      toolDef,
    };
  }

  private notifyGuardsCacheHit(name: string): void {
    const toolRef = this.buildGuardToolRef(name);
    for (const guard of this.guards) {
      guard.onCacheHit?.(toolRef);
    }
  }

  private async reuseCachedCall(
    displayName: string,
    argsPreview: string,
    attempts: number,
    cached: { resultPreview: string; feedText: string },
    toolCallId: string,
    friendlySummary?: string,
  ): Promise<string> {
    this.logger.log(
      `tool_call ${displayName} lặp lại lần ${attempts}, ĐÚNG tham số đã thành công trước đó — dùng lại kết quả cũ, không gọi tool thật lần nữa`,
    );
    await this.emitToolCall(displayName, argsPreview, toolCallId, friendlySummary);
    await this.recordResult(
      displayName,
      EStepExecutionStatus.SUCCESS,
      cached.resultPreview,
      argsPreview,
      toolCallId,
      friendlySummary,
    );
    return buildCachedRepeatFeedText(displayName, cached.feedText);
  }

  private async blockRepeatedCall(
    name: string,
    displayName: string,
    argsPreview: string,
    attempts: number,
    toolCallId: string,
    friendlySummary?: string,
  ): Promise<string> {
    const otherToolNames = this.mcpTools
      .map((t) => t.name)
      .filter((n) => n !== name);
    const resultPreview = buildRepeatedToolCallMessage(
      displayName,
      attempts,
      otherToolNames,
    );
    this.logger.warn(
      `tool_call ${displayName} bị chặn — lặp lại quá ${ORCHESTRATION_CONSTANTS.MAX_SAME_TOOL_CALL_REPEATS} lần với cùng tham số`,
    );
    return this.rejectCall(
      displayName,
      argsPreview,
      toolCallId,
      friendlySummary,
      resultPreview,
    );
  }

  private async executeToolCall(
    name: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResponseDto> {
    const { provider, rawName } = this.resolveToolCall(name);
    const effectiveArgs = this.withDefaultTurnId(name, rawName, args);
    const conversationId = this.dto.conversationId ?? this.dto.channelId;
    const callDto: CallToolRequestDto = {
      provider,
      name: rawName,
      args: effectiveArgs,
      ownerId: this.dto.userId,
      workspaceId: this.dto.workspaceId,
      messageId: this.dto.messageId,
    };
    if (conversationId) {
      callDto.conversationId = conversationId;
    }
    const context = this.buildToolContext(rawName);
    return context
      ? this.toolProvider.callTool(callDto, this.signal, context)
      : this.toolProvider.callTool(callDto, this.signal);
  }

  private resolveArtifactTurnId(): string {
    return resolveTurnArtifactId(this.dto);
  }

  private withDefaultTurnId(
    name: string,
    rawName: string,
    args: Record<string, unknown>,
  ): Record<string, unknown> {
    const defaultTurnId = this.dto.artifactTurnId || this.dto.messageId;
    if (!defaultTurnId) {
      return args;
    }
    const toolDef = this.mcpTools.find(
      (t) => t.name === name || t.name === rawName,
    );
    if (!toolDef) {
      return args;
    }
    const props = toolDef.inputSchema.properties as
      | Record<string, unknown>
      | undefined;
    if (!props) {
      return args;
    }
    let targetKey: 'turnId' | 'turn_id' | null = null;
    if ('turnId' in props) {
      targetKey = 'turnId';
    } else if ('turn_id' in props) {
      targetKey = 'turn_id';
    }
    if (!targetKey) {
      return args;
    }
    const existing = args[targetKey];
    const isPlaceholder =
      typeof existing === 'string' && existing.trim().toLowerCase() === 'current';
    const forceDefault = isDelegatedAuthTool(this.mcpTools, name) || isPlaceholder;
    if (!forceDefault && typeof existing === 'string' && existing.trim()) {
      return args;
    }
    return { ...args, [targetKey]: defaultTurnId };
  }

  private buildToolContext(rawName: string): ToolContext | undefined {
    const context: ToolContext = {};
    const convId = this.dto.conversationId ?? this.dto.channelId;
    if (
      convId &&
      (rawName === CONV_ARTIFACT_READ_TOOL_NAME ||
        rawName === HISTORY_SEARCH_TOOL_NAME)
    ) {
      context.conversationId = convId;
    }
    if (this.dto.authHeader) {
      context.authHeader = this.dto.authHeader;
    }
    if (this.dto.allowedProviders?.length) {
      context.allowedProviders = this.dto.allowedProviders;
    }
    return Object.keys(context).length > 0 ? context : undefined;
  }

  private async runToolCall(
    name: string,
    args: Record<string, unknown>,
    displayName: string,
    argsPreview: string,
    signature: string,
    toolCallId: string,
    friendlySummary?: string,
    cacheable = true,
  ): Promise<string> {
    this.logger.log(`tool_call ${displayName} args=${JSON.stringify(args)}`);
    await this.emitToolCall(displayName, argsPreview, toolCallId, friendlySummary);

    let result: CallToolResponseDto;
    let text: string;
    let status: EStepExecutionStatus;
    let resultPreview: string;
    let transientAttempt = 0;

    while (true) {
      transientAttempt++;
      try {
        result = await this.executeToolCall(name, args);
      } catch (error) {
        return this.handleCallFailure(
          error,
          name,
          args,
          displayName,
          argsPreview,
          toolCallId,
          friendlySummary,
        );
      }

      text = extractTextFromMcpResult(result);
      status = result.isError
        ? EStepExecutionStatus.ERROR
        : EStepExecutionStatus.SUCCESS;
      resultPreview = formatResultPreview(text);

      const shouldRetryTransiently =
        status === EStepExecutionStatus.ERROR &&
        transientAttempt <
        ORCHESTRATION_CONSTANTS.MAX_TRANSIENT_TOOL_RETRY_ATTEMPTS &&
        classifyToolError(resultPreview) === 'retryable';
      if (!shouldRetryTransiently) break;

      this.logger.warn(
        `tool_result ${displayName} lỗi tạm thời (retryable) — tự thử lại lần ${transientAttempt + 1}/${ORCHESTRATION_CONSTANTS.MAX_TRANSIENT_TOOL_RETRY_ATTEMPTS}, ẩn với LLM: ${resultPreview}`,
      );
      await abortableSleep(
        ORCHESTRATION_CONSTANTS.TRANSIENT_RETRY_BACKOFF_MS,
        this.signal,
      );
    }

    const rawText = text;
    if (status === 'error') {
      this.logger.warn(`tool_result ${displayName} FAILED: ${resultPreview}`);
      this.throwIfAuthRequired(name, displayName, text, args);
      this.throwIfStructuredElicitation(name, text, args);
      text = this.formatToolFailureMessage(name, displayName, text, args);
    } else {
      this.logger.log(`tool_result ${displayName} ok: ${resultPreview}`);
      this.consecutiveFailuresByTool.delete(name);
    }

    return this.recordAndFinalizeToolResult({
      name,
      args,
      displayName,
      status,
      text,
      rawText,
      resultPreview,
      argsPreview,
      signature,
      toolCallId,
      friendlySummary,
      cacheable,
    });
  }

  private async recordAndFinalizeToolResult(params: {
    name: string;
    args: Record<string, unknown>;
    displayName: string;
    status: EStepExecutionStatus;
    text: string;
    rawText: string;
    resultPreview: string;
    argsPreview: string;
    signature: string;
    toolCallId: string;
    friendlySummary?: string;
    cacheable: boolean;
  }): Promise<string> {
    await this.recordResult(
      params.displayName,
      params.status,
      params.resultPreview,
      params.argsPreview,
      params.toolCallId,
      params.friendlySummary,
    );
    const feedText = await this.finalizeToolFeed(
      params.name,
      params.args,
      params.displayName,
      params.status,
      params.text,
      params.rawText,
    );
    if (params.status === 'success') {
      this.repeatGuard.cacheSuccess(
        params.signature,
        params.resultPreview,
        feedText,
        params.cacheable,
      );
    }
    return feedText;
  }

  private async runPreExecutionGuards(
    name: string,
    provider: string,
    rawName: string,
    args: Record<string, unknown>,
    displayName: string,
    argsPreview: string,
    toolCallId: string,
    friendlySummary?: string,
  ): Promise<string | undefined> {
    const checkCompletedDuplicate =
      this.riskGate.isDestructive(name) &&
      !isDelegatedAuthTool(this.mcpTools, name);
    if (
      checkCompletedDuplicate &&
      matchesCompletedApprovedCall(
        displayName,
        argsPreview,
        args,
        this.completedApprovedCalls,
      )
    ) {
      this.logger.warn(
        `tool_call ${displayName} bị chặn — đã được người dùng phê duyệt & thực thi trước đó trong turn`,
      );
      return this.rejectCall(
        displayName,
        argsPreview,
        toolCallId,
        friendlySummary,
        buildApprovedActionDuplicateBlockedMessage(displayName),
      );
    }

    const guardContext: IToolGuardContext = {
      ...this.buildGuardToolRef(name, provider, rawName),
      args,
    };
    for (const guard of this.guards) {
      const rejection = await guard.beforeExecute?.(guardContext);
      if (rejection) {
        this.logger.warn(
          `tool_call ${displayName} bị chặn — ${rejection.logReason}`,
        );
        return this.rejectCall(
          displayName,
          argsPreview,
          toolCallId,
          friendlySummary,
          rejection.rejectMessage,
        );
      }
    }
    return undefined;
  }

  private async finalizeToolFeed(
    name: string,
    args: Record<string, unknown>,
    _displayName: string,
    status: EStepExecutionStatus,
    formattedText: string,
    rawText: string,
  ): Promise<string> {
    let feed = await this.prepareFeedText(name, formattedText, status);
    const { provider, rawName } = this.resolveToolCall(name);
    const toolRef = this.buildGuardToolRef(name, provider, rawName);
    for (const guard of this.guards) {
      if (guard.afterOutcome) {
        const outcomeContext: IToolGuardOutcomeContext = {
          ...toolRef,
          args,
          status,
          rawText,
          preparedFeed: feed,
        };
        feed = await guard.afterOutcome(outcomeContext);
      }
    }
    return feed;
  }

  // Định dạng thông báo lỗi tool kèm gợi ý tự sửa lỗi hoặc lệnh dừng khẩn cấp (Fail-Fast)
  private formatToolFailureMessage(
    name: string,
    displayName: string,
    rawErrorText: string,
    args: Record<string, unknown> = {},
  ): string {
    const failures = (this.consecutiveFailuresByTool.get(name) ?? 0) + 1;
    this.consecutiveFailuresByTool.set(name, failures);

    const maxRetries =
      this.dto.maxSelfCorrectionRetries ??
      ORCHESTRATION_CONSTANTS.MAX_SELF_CORRECTION_RETRIES;
    return this.reflector.reflect({
      toolName: name,
      displayName,
      rawErrorMessage: rawErrorText,
      args,
      consecutiveFailures: failures,
      maxRetries,
    });
  }

  private throwIfAuthRequired(
    name: string,
    displayName: string,
    rawErrorText: string,
    args: Record<string, unknown>,
  ): void {
    if (!this.dto.pauseOnAuthError) return;
    const diagnostic = this.reflector.diagnose({
      toolName: name,
      displayName,
      rawErrorMessage: rawErrorText,
      args,
      consecutiveFailures: 1,
      maxRetries: 1,
    });
    if (diagnostic.category !== EToolFailureCategory.AUTH_OR_PERMISSION) return;
    const { provider, rawName } = this.resolveToolCall(name);
    throw new AuthRequiredError({ provider, toolName: rawName, args }, this.toolCalls);
  }

  private throwIfMissingInputElicitation(
    toolDef: McpToolDto | undefined,
    provider: string,
    rawName: string,
    args: Record<string, unknown>,
  ): void {
    const spec = extractMissingElicitationSpec(toolDef, args, rawName);
    if (!spec) return;
    throw new ElicitationRequiredError(
      { provider, toolName: rawName, args, spec },
      this.toolCalls,
    );
  }

  private async handleUserInputElicitationCall(
    args: Record<string, unknown>,
    displayName: string,
    argsPreview: string,
    toolCallId: string,
    friendlySummary: string | undefined,
  ): Promise<string> {
    const llmSpec = normalizeLlmElicitationSpec(args);
    if (!llmSpec) {
      return this.rejectCall(
        displayName,
        argsPreview,
        toolCallId,
        friendlySummary,
        USER_INPUT_ELICITATION_INVALID_ARGS_MSG,
      );
    }
    throw new ElicitationRequiredError(
      {
        provider: NATIVE_TOOL_PROVIDER,
        toolName: USER_INPUT_ELICITATION_TOOL_NAME,
        args: {},
        spec: llmSpec,
      },
      this.toolCalls,
    );
  }

  private throwIfStructuredElicitation(
    name: string,
    rawErrorText: string,
    args: Record<string, unknown>,
  ): void {
    const { provider, rawName } = this.resolveToolCall(name);
    const spec = parseStructuredElicitationError(rawErrorText, rawName);
    if (!spec) return;
    throw new ElicitationRequiredError(
      { provider, toolName: rawName, args, spec },
      this.toolCalls,
    );
  }

  // Tool ném exception: huỷ/hỏi-lại/auth thì ném tiếp; còn lại ghi tool_result ERROR (đã scrub PII)
  // và trả thông báo lỗi (đã cắt theo ngân sách) cho LLM.
  private async handleCallFailure(
    error: unknown,
    name: string,
    args: Record<string, unknown>,
    displayName: string,
    argsPreview: string,
    toolCallId: string,
    friendlySummary?: string,
  ): Promise<string> {
    if (this.signal?.aborted) {
      throw error;
    }
    this.rethrowIfClarification(error);
    const errorMessage = PiiScrubberUtil.scrub(
      (error as Error).message,
    ) as string;
    this.throwIfAuthRequired(name, displayName, errorMessage, args);
    this.logger.warn(
      `tool_result ${displayName} FAILED (exception): ${errorMessage}`,
    );
    const formattedError = this.formatToolFailureMessage(
      displayName,
      displayName,
      errorMessage,
    );
    await this.recordResult(
      displayName,
      EStepExecutionStatus.ERROR,
      errorMessage,
      argsPreview,
      toolCallId,
      friendlySummary,
    );
    return this.capForFeed(formattedError);
  }

  // Tool call bị từ chối trước khi gọi thật (preflight/policy/idempotency/lặp/thiếu dòng):
  // emit tool_call + ghi tool_result ERROR, rồi trả chính thông báo đó cho LLM.
  private async rejectCall(
    displayName: string,
    argsPreview: string,
    toolCallId: string,
    friendlySummary: string | undefined,
    message: string,
  ): Promise<string> {
    await this.emitToolCall(displayName, argsPreview, toolCallId, friendlySummary);
    await this.recordResult(
      displayName,
      EStepExecutionStatus.ERROR,
      message,
      argsPreview,
      toolCallId,
      friendlySummary,
    );
    return message;
  }

  // Lỗi hỏi lại người dùng (kể cả bản sao khác module, nhận diện qua name) được ném lại
  // kèm toolCalls đã ghi; lỗi khác thì bỏ qua để nơi gọi xử lý như lỗi tool thường.
  private rethrowIfClarification(error: unknown): void {
    if (
      error instanceof ClarificationRequiredError ||
      (error as Error)?.name === 'ClarificationRequiredError'
    ) {
      if (error instanceof ClarificationRequiredError) {
        throw error;
      }
      const e = error as Error & { candidates?: IClarificationCandidate[]; parameterName?: string };
      throw new ClarificationRequiredError(
        e.message,
        e.candidates ?? [],
        this.toolCalls,
        e.parameterName,
      );
    }
  }

  // Chuẩn bị nội dung trả về cho LLM: Tự động lưu ra đĩa nếu vượt ngưỡng 50KB, hoặc cắt gọt theo token budget
  private async prepareFeedText(
    name: string,
    text: string,
    status: EStepExecutionStatus,
  ): Promise<string> {
    if (status === EStepExecutionStatus.SUCCESS) {
      const turnId = this.resolveArtifactTurnId();
      const offloaded = await tryOffloadPayloadToDisk(
        name,
        text,
        turnId,
        this.tmpManager,
        undefined,
        { allowRawTextOffload: isComputeCapableTurn(this.dto) },
      );
      if (offloaded) {
        return sanitizeDelegatedToolOutput(this.mcpTools, name, offloaded);
      }

      const convId = this.dto.conversationId ?? this.dto.channelId;
      if (
        convId &&
        this.conversationArtifactStore &&
        text.length > ORCHESTRATION_CONSTANTS.DIRECT_TO_DISK_CHAR_THRESHOLD
      ) {
        const record = await this.conversationArtifactStore.save({
          conversationId: convId,
          sourceTool: name,
          rawText: text,
        });
        const envelope: ConversationArtifactEnvelope = {
          status: CONV_ARTIFACT_STATUS,
          ...record,
          note: CONV_ARTIFACT_OFFLOAD_NOTE,
        };
        return sanitizeDelegatedToolOutput(
          this.mcpTools,
          name,
          JSON.stringify(envelope),
        );
      }
    }
    const prepared = this.capForFeed(text);
    return sanitizeDelegatedToolOutput(this.mcpTools, name, prepared);
  }

  // Cắt kết quả tool theo ngân sách ký tự của model trước khi đưa lại cho LLM.
  private capForFeed(text: string): string {
    return capToolResultSize(
      text,
      this.memoryManager.buildBudget(this.reactModelId).toolResultCharBudget,
    );
  }

  // Mọi tool_result (kể cả bị chặn/dùng lại cache) đều phải có tool_call đi trước,
  // để client biết input của lời gọi thay vì phải tự bịa.
  private emitToolCall(
    displayName: string,
    argsPreview: string,
    toolCallId: string,
    friendlySummary?: string,
  ): Promise<void> {
    return this.emitStep({
      type: EAgentStreamStepType.TOOL_CALL,
      tool: displayName,
      argsPreview,
      toolCallId,
      friendlySummary,
    });
  }

  private async recordResult(
    tool: string,
    status: EStepExecutionStatus,
    resultPreview: string,
    argsPreview?: string,
    toolCallId?: string,
    friendlySummary?: string,
  ): Promise<void> {
    await this.emitStep({
      type: EAgentStreamStepType.TOOL_RESULT,
      tool,
      status,
      resultPreview,
      toolCallId,
      friendlySummary,
    });
    const trace: ToolCallTraceDto = { tool, status, resultPreview, argsPreview };
    if (friendlySummary) {
      trace.friendlySummary = friendlySummary;
    }
    this.toolCalls.push(trace);
  }

  private emitStep(step: {
    type: EAgentStreamStepType.TOOL_CALL | EAgentStreamStepType.TOOL_RESULT;
    tool: string;
    status?: EStepExecutionStatus;
    resultPreview?: string;
    argsPreview?: string;
    toolCallId?: string;
    friendlySummary?: string;
  }): Promise<void> {
    return this.streamSink.emitStep(
      {
        userId: this.dto.userId,
        channelId: this.dto.channelId,
        messageId: this.dto.messageId,
        channelType: this.dto.channelType,
        streamKey: this.dto.streamKey,
      },
      step,
    );
  }
}
