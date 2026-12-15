export enum EApprovalAction {
  APPROVE = 'approve',
  REJECT = 'reject',
  CLARIFY = 'clarify',
  EDIT_AND_APPROVE = 'edit_and_approve',
  ELICIT = 'elicit',
}

export enum ECheckpointKind {
  APPROVAL = 'approval',
  CLARIFICATION = 'clarification',
  AUTH_REQUIRED = 'auth_required',
  ELICITATION = 'elicitation',
}

export enum ECheckpointRiskLevel {
  MEDIUM = 'medium',
  HIGH = 'high',
}

export enum EStepExecutionStatus {
  SUCCESS = 'success',
  ERROR = 'error',
  AWAITING_APPROVAL = 'awaiting_approval',
}

export enum EMessageRole {
  USER = 'user',
  MODEL = 'model',
}

// Loại nội dung dạng object của message HITL (message không phải chữ).
export enum EMessageContentType {
  APPROVAL_REQUEST = 'approval_request',
  CLARIFICATION_REQUEST = 'clarification_request',
  AUTH_REQUIRED_REQUEST = 'auth_required_request',
  ELICITATION_REQUEST = 'elicitation_request',
}

// Loại event message phát ra từ message sink.
export enum EMessageEventType {
  CREATED = 'created',
  UPDATED = 'updated',
}

export enum ERefreshFormat {
  FORM = 'form',
  JSON = 'json',
}

export enum ESupervisorVerdict {
  CONTINUE = 'continue',
  REPLAN = 'replan',
  FINALIZE = 'finalize',
  DONE = 'done',
}

export enum ECircuitBreaker {
  OPEN = 'open',
  HALF_OPEN = 'halfOpen',
  CLOSED = 'closed',
}

export enum EAgentStreamStepType {
  STEP_START = 'step_start',
  TOOL_CALL = 'tool_call',
  TOOL_RESULT = 'tool_result',
  TOKEN = 'token',
  RESYNC = 'resync',
  DONE = 'done',
}

export enum EAgentStreamStepKind {
  PLANNING = 'planning',
  EXECUTION = 'execution',
  SYNTHESIZE = 'synthesize',
}

export enum EVercelStreamChunkType {
  START = 'start',
  FINISH = 'finish',
  ERROR = 'error',
  START_STEP = 'start-step',
  FINISH_STEP = 'finish-step',
  TEXT_START = 'text-start',
  TEXT_DELTA = 'text-delta',
  TEXT_END = 'text-end',
  DATA_STATUS = 'data-status',
  DATA_PERSONA = 'data-persona',
  DATA_RESYNC = 'data-resync',
  DATA_APPROVAL = 'data-approval',
  DATA_CLARIFICATION = 'data-clarification',
  DATA_REPLY = 'data-reply',
  TOOL_INPUT_AVAILABLE = 'tool-input-available',
  TOOL_OUTPUT_AVAILABLE = 'tool-output-available',
  TOOL_OUTPUT_ERROR = 'tool-output-error',
}

export const STREAM_KEYS = {
  DEFAULT: 'main',
  PLANNING: 'planning',
  SYNTHESIZE: 'synthesize',
} as const;

export enum EHeadlessRunStatus {
  QUEUED = 'queued',
  RUNNING = 'running',
  AWAITING_APPROVAL = 'awaiting_approval',
  AWAITING_AUTH = 'awaiting_auth',
  AWAITING_ELICITATION = 'awaiting_elicitation',
  COMPLETED = 'completed',
  FAILED = 'failed',
}

export enum EHeadlessWebhookEvent {
  RUN_COMPLETED = 'run.completed',
  RUN_FAILED = 'run.failed',
  RUN_APPROVAL_REQUIRED = 'run.approval_required',
  RUN_AUTH_REQUIRED = 'run.auth_required',
  RUN_ELICITATION_REQUIRED = 'run.elicitation_required',
}

export enum EChannelType {
  WEB = 'web',
  API = 'api',
  TELEGRAM = 'telegram',
  SLACK = 'slack',
  HEADLESS_RUN = 'headless_run',
}

export enum ESessionType {
  DIRECT = 'direct',
  GROUP = 'group',
}

export enum EHitlCorrectionAction {
  EDIT_AND_APPROVE = 'EDIT_AND_APPROVE',
  ELICIT = 'ELICIT',
}

export enum ESkillProposalStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export enum ESkillProposalDecision {
  APPROVE = 'approve',
  REJECT = 'reject',
}

export enum ESkillProposalReviewStatus {
  APPROVED = 'approved',
  REJECTED = 'rejected',
  NOT_FOUND = 'not_found',
  ALREADY_REVIEWED = 'already_reviewed',
}

