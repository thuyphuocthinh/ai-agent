import { CAPABILITY_PROFILE_BY_PROVIDER } from '../../../constants/capability-profile.constant';
import { EStepExecutionStatus } from '../../../constants/orchestration.enum';
import { ORCHESTRATION_CONSTANTS } from '../../../constants/orchestration.constants';
import type { McpToolDto } from '../../../contracts/dtos/mcp.dto';
import type {
  ICapabilityProfile,
  IToolExecutionGuard,
  IToolGuardContext,
  IToolGuardOutcomeContext,
  IToolGuardRejection,
  IToolGuardToolRef,
} from '../../../contracts/engine/tool-execution-guard.interface';
import type { IArtifactTmpManager } from '../../../contracts/storage/artifact-tmp.interface';
import {
  buildCapabilityConsecutiveLimitMessage,
  buildCapabilityMissingOutputNote,
  buildCapabilitySuccessNextStepNote,
  extractRawCapabilityToolName,
} from '../utils/capability-prompt.util';
import {
  isComputeSuccessExitZero,
  matchesCapabilityExecutionTool,
} from '../utils/tool-execution.util';

const READONLY_EXEC_RESERVE = 3;

/**
 * Guard đơn nhiệm quản lý quota lặp liên tiếp + kiểm tra output contract theo từng `ICapabilityProfile`.
 * Mọi giới hạn và thông điệp đọc từ `profile`, không hardcode tên provider hay tên file output.
 */
export class CapabilityQuotaGuard implements IToolExecutionGuard {
  private readonly consecutiveSuccessByQuotaKey = new Map<string, number>();
  private readonly totalSuccessRunsByScope = new Map<string, number>();
  private readonly totalSuccessRunsByQuotaKey = new Map<string, number>();
  private activeBatchSucceededQuotaKeys: Map<string, ICapabilityProfile> | null =
    null;
  private activeBatchHadNonQuotaSuccess = false;

  private readonly hasAttachedFiles: boolean;
  private readonly artifactTurnId: string;
  private readonly mcpTools: readonly McpToolDto[];
  private readonly tmpManager?: IArtifactTmpManager;
  private readonly profiles: ReadonlyMap<string, ICapabilityProfile>;

  constructor(options: {
    readonly hasAttachedFiles: boolean;
    readonly artifactTurnId: string;
    readonly mcpTools: readonly McpToolDto[];
    readonly tmpManager?: IArtifactTmpManager;
    readonly profiles?: ReadonlyMap<string, ICapabilityProfile>;
  }) {
    this.hasAttachedFiles = options.hasAttachedFiles;
    this.artifactTurnId = options.artifactTurnId;
    this.mcpTools = options.mcpTools;
    this.tmpManager = options.tmpManager;
    this.profiles = options.profiles ?? CAPABILITY_PROFILE_BY_PROVIDER;
  }

  beginBatch(): void {
    this.activeBatchSucceededQuotaKeys = new Map();
    this.activeBatchHadNonQuotaSuccess = false;
  }

  commitBatch(): void {
    const entries = this.activeBatchSucceededQuotaKeys;
    const hadNonQuota = this.activeBatchHadNonQuotaSuccess;
    this.activeBatchSucceededQuotaKeys = null;
    this.activeBatchHadNonQuotaSuccess = false;

    if (entries && entries.size > 0) {
      for (const quotaKey of entries.keys()) {
        this.incrementConsecutiveQuota(quotaKey);
      }
      return;
    }
    if (hadNonQuota) {
      this.consecutiveSuccessByQuotaKey.clear();
    }
  }

  onCacheHit(context: IToolGuardToolRef): void {
    const resolved = this.resolveQuotaTarget(context);
    if (!resolved) {
      return;
    }
    this.incrementRunCounters(resolved.quotaKey, resolved.profile);
    if (this.activeBatchSucceededQuotaKeys) {
      this.activeBatchSucceededQuotaKeys.set(resolved.quotaKey, resolved.profile);
      return;
    }
    this.incrementConsecutiveQuota(resolved.quotaKey);
  }

  async beforeExecute(
    context: IToolGuardContext,
  ): Promise<IToolGuardRejection | null> {
    const resolved = this.resolveQuotaTarget(context);
    if (!resolved) {
      return null;
    }
    const { profile, mode, quotaKey } = resolved;
    const scopeKey = this.resolveScopeKey(profile);
    const turnCap =
      profile.turnCap ?? ORCHESTRATION_CONSTANTS.MAX_SYSTEM_COMPUTE_CALLS_PER_TURN;
    const readonlyCap = this.resolveEffectiveTurnCap(mode, turnCap);

    const runs = this.consecutiveSuccessByQuotaKey.get(quotaKey) ?? 0;
    const consecutiveLimit = await this.resolveConsecutiveLimit(
      profile,
      mode,
      turnCap,
    );
    const scopeRuns = this.totalSuccessRunsByScope.get(scopeKey) ?? 0;
    const quotaRuns = this.totalSuccessRunsByQuotaKey.get(quotaKey) ?? 0;

    const hitConsecutiveCap = runs >= consecutiveLimit;
    const hitTurnCap = scopeRuns >= turnCap;
    const hitReadonlyCap = mode === 'readonly' && quotaRuns >= readonlyCap;

    if (!hitConsecutiveCap && !hitTurnCap && !hitReadonlyCap) {
      return null;
    }

    const useTurnCap = !hitConsecutiveCap && (hitTurnCap || hitReadonlyCap);
    const { effectiveLimit, loggedRuns } = this.resolveLimitNumbers({
      hitConsecutiveCap,
      hitTurnCap,
      runs,
      consecutiveLimit,
      scopeRuns,
      turnCap,
      quotaRuns,
      readonlyCap,
    });
    const otherTools = this.findNextTransformTools(
      context.name,
      profile,
      mode,
    );

    return {
      rejectMessage: buildCapabilityConsecutiveLimitMessage({
        profile,
        maxRuns: effectiveLimit,
        otherToolNames: otherTools,
        displayName: context.displayName,
        isTurnCap: useTurnCap,
      }),
      logReason: `nhóm quota "${quotaKey}" (${loggedRuns}/${effectiveLimit})`,
    };
  }

  async afterOutcome(context: IToolGuardOutcomeContext): Promise<string> {
    const resolved = this.resolveQuotaTarget(context);
    if (!resolved) {
      this.recordNonQuotaProgress(context.status);
      return context.preparedFeed;
    }

    const { profile, quotaKey } = resolved;
    if (!this.isOutcomeSuccess(profile, context.status, context.rawText)) {
      this.consecutiveSuccessByQuotaKey.delete(quotaKey);
      return context.preparedFeed;
    }

    this.incrementRunCounters(quotaKey, profile);
    if (this.activeBatchSucceededQuotaKeys) {
      this.activeBatchSucceededQuotaKeys.set(quotaKey, profile);
    } else {
      this.incrementConsecutiveQuota(quotaKey);
    }

    const hasOutputs = await this.hasMaterializedTurnOutputs(profile);
    const scopeRuns =
      this.totalSuccessRunsByScope.get(this.resolveScopeKey(profile)) ?? 0;
    if (profile.successOutputMode !== 'exit_zero_json') {
      return context.preparedFeed;
    }
    if (!hasOutputs && scopeRuns >= 1) {
      return `${context.preparedFeed}${buildCapabilityMissingOutputNote(profile)}`;
    }
    return `${context.preparedFeed}${buildCapabilitySuccessNextStepNote(profile, context.displayName)}`;
  }

  private resolveQuotaTarget(
    context: IToolGuardToolRef,
  ): { profile: ICapabilityProfile; mode: 'readonly' | 'exec'; quotaKey: string } | null {
    const profile = this.profiles.get(context.provider);
    if (!profile) {
      return null;
    }
    const toolDef =
      context.toolDef ?? this.mcpTools.find((t) => t.name === context.name);
    if (!matchesCapabilityExecutionTool(profile, context.rawName, toolDef)) {
      return null;
    }
    const mode = toolDef?.annotations?.readOnlyHint === true ? 'readonly' : 'exec';
    return {
      profile,
      mode,
      quotaKey: `${context.provider}:${mode}`,
    };
  }

  private resolveScopeKey(profile: ICapabilityProfile): string {
    return profile.conflictGroup ?? profile.provider;
  }

  private isOutcomeSuccess(
    profile: ICapabilityProfile,
    status: EStepExecutionStatus,
    rawText: string,
  ): boolean {
    if (status !== EStepExecutionStatus.SUCCESS) {
      return false;
    }
    if (profile.successOutputMode === 'exit_zero_json') {
      return isComputeSuccessExitZero(rawText);
    }
    return true;
  }

  private recordNonQuotaProgress(status: EStepExecutionStatus): void {
    if (status === EStepExecutionStatus.ERROR) {
      return;
    }
    if (this.activeBatchSucceededQuotaKeys) {
      this.activeBatchHadNonQuotaSuccess = true;
      return;
    }
    this.consecutiveSuccessByQuotaKey.clear();
  }

  private resolveEffectiveTurnCap(
    mode: 'readonly' | 'exec',
    turnCap: number,
  ): number {
    if (mode === 'readonly' && turnCap > READONLY_EXEC_RESERVE) {
      return turnCap - READONLY_EXEC_RESERVE;
    }
    return turnCap;
  }

  private findNextTransformTools(
    currentName: string,
    profile: ICapabilityProfile,
    mode: 'readonly' | 'exec',
  ): string[] {
    if (mode !== 'readonly') {
      return [];
    }
    return this.mcpTools
      .filter(
        (t) =>
          t.name !== currentName &&
          t.annotations?.readOnlyHint !== true &&
          matchesCapabilityExecutionTool(
            profile,
            extractRawCapabilityToolName(t.name),
            t,
          ),
      )
      .map((t) => t.name);
  }

  private resolveLimitNumbers(params: {
    readonly hitConsecutiveCap: boolean;
    readonly hitTurnCap: boolean;
    readonly runs: number;
    readonly consecutiveLimit: number;
    readonly scopeRuns: number;
    readonly turnCap: number;
    readonly quotaRuns: number;
    readonly readonlyCap: number;
  }): { readonly effectiveLimit: number; readonly loggedRuns: number } {
    if (params.hitConsecutiveCap) {
      return { effectiveLimit: params.consecutiveLimit, loggedRuns: params.runs };
    }
    if (params.hitTurnCap) {
      return { effectiveLimit: params.turnCap, loggedRuns: params.scopeRuns };
    }
    return { effectiveLimit: params.readonlyCap, loggedRuns: params.quotaRuns };
  }

  private incrementRunCounters(
    quotaKey: string,
    profile: ICapabilityProfile,
  ): void {
    const scopeKey = this.resolveScopeKey(profile);
    this.totalSuccessRunsByScope.set(
      scopeKey,
      (this.totalSuccessRunsByScope.get(scopeKey) ?? 0) + 1,
    );
    this.totalSuccessRunsByQuotaKey.set(
      quotaKey,
      (this.totalSuccessRunsByQuotaKey.get(quotaKey) ?? 0) + 1,
    );
  }

  private incrementConsecutiveQuota(quotaKey: string): void {
    for (const existingKey of Array.from(this.consecutiveSuccessByQuotaKey.keys())) {
      if (existingKey !== quotaKey) {
        this.consecutiveSuccessByQuotaKey.delete(existingKey);
      }
    }
    const current = this.consecutiveSuccessByQuotaKey.get(quotaKey) ?? 0;
    this.consecutiveSuccessByQuotaKey.set(quotaKey, current + 1);
  }

  private async hasMaterializedTurnOutputs(
    profile: ICapabilityProfile,
  ): Promise<boolean> {
    if (
      !this.hasAttachedFiles ||
      profile.expectedTurnOutputs.length === 0 ||
      !this.tmpManager ||
      typeof this.tmpManager.listTurnFiles !== 'function'
    ) {
      return true;
    }
    const files = await this.tmpManager
      .listTurnFiles(this.artifactTurnId)
      .catch(() => [] as string[]);
    return profile.expectedTurnOutputs.some((expected) =>
      files.includes(expected),
    );
  }

  private async resolveConsecutiveLimit(
    profile: ICapabilityProfile,
    mode: 'readonly' | 'exec',
    turnCap: number,
  ): Promise<number> {
    if (mode === 'readonly') {
      return profile.quotaLimits.readonly ?? turnCap;
    }
    if (!(await this.hasMaterializedTurnOutputs(profile))) {
      return turnCap - 1;
    }
    return profile.quotaLimits.exec ?? turnCap;
  }
}
