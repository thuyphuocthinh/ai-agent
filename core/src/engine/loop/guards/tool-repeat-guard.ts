/** Trần lặp liên tiếp tối đa cho tool stateful (DELEGATED) khi không có thao tác khác xen giữa. */
export const MAX_STATEFUL_CONSECUTIVE_REPEATS = 3;

export interface RepeatPolicyResult {
  readonly attempts: number;
  readonly limit: number;
  readonly cacheable: boolean;
}

/** Chặn/tái dùng tool call lặp lại trong CÙNG 1 lượt chạy — tách khỏi
 * ReactLoopRun để test được trực tiếp thay vì chỉ suy ra qua số lần gọi mock. */
export class ToolRepeatGuard {
  private readonly attempts = new Map<string, number>();
  private readonly successCache = new Map<
    string,
    { resultPreview: string; feedText: string }
  >();
  private readonly priorSuccessByPreview = new Map<
    string,
    { resultPreview: string; feedText: string }
  >();
  private lastSignature: string | null = null;
  private consecutiveCount = 0;

  private priorPreviewKey(toolDisplayName: string, argsPreview: string): string {
    return `${toolDisplayName}::${argsPreview}`;
  }

  private updateConsecutiveStreak(signature: string): number {
    if (this.lastSignature === signature) {
      this.consecutiveCount += 1;
      return this.consecutiveCount;
    }
    this.lastSignature = signature;
    this.consecutiveCount = 1;
    return 1;
  }

  seedPriorCall(
    toolDisplayName: string,
    argsPreview: string,
    resultPreview: string,
  ): void {
    const key = this.priorPreviewKey(toolDisplayName, argsPreview);
    if (!this.priorSuccessByPreview.has(key)) {
      this.priorSuccessByPreview.set(key, {
        resultPreview,
        feedText: resultPreview || 'Đã thực thi thành công trước đó.',
      });
    }
  }

  getSeededPriorSuccess(
    toolDisplayName: string,
    argsPreview: string,
  ): { resultPreview: string; feedText: string } | undefined {
    return this.priorSuccessByPreview.get(
      this.priorPreviewKey(toolDisplayName, argsPreview),
    );
  }

  recordAttempt(signature: string): number {
    const attempts = (this.attempts.get(signature) ?? 0) + 1;
    this.attempts.set(signature, attempts);
    return attempts;
  }

  /**
   * Trả về policy thống nhất cho cả tool thường (cache + trần tổng) lẫn tool stateful (không cache + trần liên tiếp).
   */
  evaluateAttempt(
    signature: string,
    defaultLimit: number,
    stateful: boolean,
  ): RepeatPolicyResult {
    const streak = this.updateConsecutiveStreak(signature);
    if (stateful) {
      return {
        attempts: streak,
        limit: MAX_STATEFUL_CONSECUTIVE_REPEATS,
        cacheable: false,
      };
    }
    return {
      attempts: this.recordAttempt(signature),
      limit: defaultLimit,
      cacheable: true,
    };
  }

  getCachedSuccess(
    signature: string,
  ): { resultPreview: string; feedText: string } | undefined {
    return this.successCache.get(signature);
  }

  cacheSuccess(
    signature: string,
    resultPreview: string,
    feedText: string,
    cacheable = true,
  ): void {
    if (!cacheable) return;
    this.successCache.set(signature, { resultPreview, feedText });
  }
}
