import type {
  CapabilityProfileEntry,
  CapabilityQuotaLimits,
  CapabilitySuccessOutputMode,
  EStepExecutionStatus,
} from '@agent/core/constants';
import type { McpToolDto } from '../dtos/mcp.dto';

export type ICapabilityProfile = CapabilityProfileEntry;
export type ICapabilityQuotaLimits = CapabilityQuotaLimits;
export type { CapabilitySuccessOutputMode };

export interface IToolGuardRejection {
  readonly rejectMessage: string;
  readonly logReason: string;
}

export interface IToolGuardToolRef {
  readonly name: string;
  readonly rawName: string;
  readonly displayName: string;
  readonly provider: string;
  readonly toolDef?: McpToolDto;
}

export interface IToolGuardContext extends IToolGuardToolRef {
  readonly args: Record<string, unknown>;
}

export interface IToolGuardOutcomeContext extends IToolGuardContext {
  readonly status: EStepExecutionStatus;
  readonly rawText: string;
  readonly preparedFeed: string;
}

/**
 * Contract plugin cho các guard gắn vào vòng đời thực thi tool của ToolCallExecutor.
 * Guard nào không áp dụng cho tool/turn hiện tại phải trả null hoặc nguyên preparedFeed trong O(1).
 */
export interface IToolExecutionGuard {
  beginBatch?(): void;
  commitBatch?(): void;
  beforeExecute?(
    context: IToolGuardContext,
  ): Promise<IToolGuardRejection | null> | IToolGuardRejection | null;
  onCacheHit?(context: IToolGuardToolRef): void;
  afterOutcome?(context: IToolGuardOutcomeContext): Promise<string> | string;
}
