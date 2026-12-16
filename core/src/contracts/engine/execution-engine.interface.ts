import { AvailableAgentDto } from '../dtos/supervisor.dto';
import { ChatHistoryTurnDto } from '../dtos/message-client.dto';
import { AgentWorkflowConfig } from './agent-workflow.types';
import { IProcessAiTriggerJobData } from '../queue/job-data.interface';
import { AnswerResult } from './orchestration-answer.types';
import { CheckpointResponseDto } from '../dtos/checkpoint.dto';

export const EXECUTION_ENGINE_REGISTRY = Symbol.for('EXECUTION_ENGINE_REGISTRY');
export const EXECUTION_ROUTER = Symbol.for('EXECUTION_ROUTER');

export enum EExecutionEngineMode {
  // Hai thái cực cơ bản (Kiến trúc hợp nhất 2-Engine)
  DETERMINISTIC = 'deterministic',
  AUTONOMOUS = 'autonomous',

  // Legacy modes (Giữ lại làm alias tương thích ngược)
  SINGLE_AGENT = 'single_agent',
  PIPELINE_CHAINING = 'pipeline_chaining',
  PARALLEL_FANOUT = 'parallel_fanout',
  DYNAMIC_SUPERVISOR = 'dynamic_supervisor',
  // Chỉ dùng làm routing.mode của turn chạy fixed workflow; không có engine tương ứng trong registry.
  WORKFLOW = 'workflow',
}

/**
 * Các chế độ cưỡng bức định tuyến (Forced Execution Modes).
 * Loại bỏ hoàn toàn magic strings trong code.
 */
export enum EForcedExecutionMode {
  AUTO = 'auto',
  DETERMINISTIC = 'deterministic',
  AUTONOMOUS = 'autonomous',
  // Legacy aliases
  SINGLE = 'single',
  SUPERVISOR = 'supervisor',
  PIPELINE = 'pipeline',
  FANOUT = 'fanout',
}

export interface EngineRoutingContext {
  prompt: string;
  userId: string;
  workspaceId?: string;
  channelId?: string;
  messageId?: string;
  workflowId?: string;
  history?: ChatHistoryTurnDto[];
  availableAgents?: AvailableAgentDto[];
  forcedMode?: EForcedExecutionMode | 'single' | 'supervisor' | 'pipeline' | 'fanout' | 'auto' | string;
  contextCharBudgetEstimate?: number;
  metadata?: Record<string, unknown>;
}

export interface EngineRoutingDecision {
  mode: EExecutionEngineMode | string;
  reason: string;
  engineId?: string;
  workflowId?: string;
  metadata?: Record<string, unknown>;
}

export interface EngineExecutionMetadata {
  forcedMode?: string;
  routingDecision?: EngineRoutingDecision;
  [key: string]: unknown;
}

export interface EngineExecutionContext {
  data: IProcessAiTriggerJobData;
  replyMessageId: string;
  prompt: string;
  /** Prompt gốc của user trước khi ghép block hệ thống ([ATTACHED_FILES], follow-up...), dùng cho intent routing. */
  userPrompt?: string;
  agents: AvailableAgentDto[];
  history: ChatHistoryTurnDto[];
  contextSummary?: string;
  signal?: AbortSignal;
  workflowConfig?: AgentWorkflowConfig;
  metadata?: EngineExecutionMetadata;
}

export interface EngineResumeOptions {
  /** Transient Authorization header forwarded to downstream MCP calls on resume; never persisted. */
  authHeader?: string;
}

export interface IExecutionEngine {
  /**
   * Định danh duy nhất của Engine (ví dụ: 'single_agent', 'pipeline_chaining', 'parallel_fanout', 'dynamic_supervisor')
   */
  readonly id: string;

  /**
   * Tên hiển thị người dùng hoặc log
   */
  readonly name: string;

  /**
   * Thứ tự ưu tiên khi router đánh giá (số càng cao được evaluate trước, mặc định 0)
   */
  readonly priority?: number;

  /**
   * Quyết định xem Engine có tiếp nhận xử lý yêu cầu này không
   */
  canHandle(context: EngineRoutingContext): boolean | Promise<boolean>;

  /**
   * Thực thi yêu cầu và trả về kết quả chuẩn AnswerResult
   */
  execute(context: EngineExecutionContext): Promise<AnswerResult>;
  resume?(checkpoint: CheckpointResponseDto, options?: EngineResumeOptions): Promise<AnswerResult>;
}

export interface IExecutionEngineRegistry {
  register(engine: IExecutionEngine): void;
  get(id: string): IExecutionEngine | undefined;
  list(): readonly IExecutionEngine[];
  has(id: string): boolean;
}

export interface IExecutionRouter {
  route(context: EngineRoutingContext): Promise<EngineRoutingDecision> | EngineRoutingDecision;
}
