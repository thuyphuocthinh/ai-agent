import { EJobName } from '../../constants/queue.constant';
import type { RuntimeContextOptions } from '../session/chat-session.interface';

export interface ITurnAttachmentRef {
  url: string;
  name?: string;
  mimeType?: string;
}

export interface IProcessAiTriggerJobData {
  userId: string;
  conversationId?: string;
  channelId: string; // Alias backward-compatibility for conversationId
  workspaceId?: string;
  tenantId?: string;
  messageId: string;
  runId?: string;
  botUserId?: string;
  sessionType?: string;
  channelType?: string;
  workflowId?: string;
  /**
   * Prompt đã qua xử lý OCR và Layer 2 Security.
   * Nếu có, TurnResolverService sẽ dùng trực tiếp mà không cần đọc lại từ DB (giữ DB sạch cho UI).
   */
  prompt?: string;
  /** Transient Authorization header forwarded to downstream MCP calls; never persisted to DB. */
  authHeader?: string;
  /** Optional generic allowlist of provider IDs scoped to this turn by caller/gateway. */
  allowedProviders?: string[];
  /** Optional trusted runtime context injected into orchestration prompts. */
  runtimeContext?: RuntimeContextOptions;
  /** Optional trusted model override per turn (e.g. claude-sonnet-4-5, deepseek-chat). */
  model?: string;
  /** Optional trusted critic reflection toggle per turn. */
  enableCriticReflection?: boolean;
  /** Optional user-attached files staged into turn artifact workspace (/tmp/artifacts/{turnId}/). */
  attachedFiles?: ITurnAttachmentRef[];
  /** Optional original turn workspace ID preserved across HITL checkpoint resume. */
  artifactTurnId?: string;
}

export interface IProcessApprovalJobData {
  checkpointId: string;
  userId: string;
  /** Transient Authorization header forwarded to downstream MCP calls; never persisted to DB. */
  authHeader?: string;
}

export interface IUpdateDynamicProviderTokenJobData {
  providerId: string;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAt?: Date;
  previousRefreshToken?: string;
}

export type TJobData = {
  [EJobName.PROCESS_AI_TRIGGER]: IProcessAiTriggerJobData;
  [EJobName.PROCESS_APPROVAL]: IProcessApprovalJobData;
  [EJobName.UPDATE_DYNAMIC_PROVIDER_TOKEN]: IUpdateDynamicProviderTokenJobData;
  [key: string]: unknown;
};
