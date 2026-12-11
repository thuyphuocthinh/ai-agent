import {
  CASCADE_HANDOVER_FOOTER,
  CASCADE_HANDOVER_HEADER,
  EStepExecutionStatus,
  MODEL_CASCADE_UPGRADE_MAP,
} from '@agent/core/constants';
import { parseBooleanEnv } from '../../../common/env.util';
import type { ToolCallTraceDto } from '../../../contracts/dtos/react-loop.dto';

export interface CascadeTriggerSignals {
  consecutiveToolFailures: number;
  repeatGuardTriggered: boolean;
  criticRejected: boolean;
}

/**
 * Xác định model nâng cấp tiếp theo khi model nhanh/rẻ gặp bế tắc
 * (`consecutiveToolFailures >= 2`, `repeatGuardTriggered`, hoặc `criticRejected`).
 * Chỉ nâng khi bật `MODEL_CASCADE_ENABLED=true` (hoặc `enabledOverride=true`)
 * và model đích khả dụng trong hệ thống (`isTargetAvailable`).
 */
export function resolveCascadeUpgradeModel(
  currentModel: string,
  signals: CascadeTriggerSignals,
  isTargetAvailable?: (modelId: string) => boolean,
  enabledOverride?: boolean,
): string | undefined {
  const cascadeEnabled =
    enabledOverride ??
    parseBooleanEnv(process.env.MODEL_CASCADE_ENABLED, false);
  if (!cascadeEnabled) return undefined;

  const needsUpgrade =
    signals.consecutiveToolFailures >= 2 ||
    signals.repeatGuardTriggered ||
    signals.criticRejected;
  if (!needsUpgrade) return undefined;

  const nextModel = MODEL_CASCADE_UPGRADE_MAP[currentModel];
  if (!nextModel) return undefined;
  if (isTargetAvailable && !isTargetAvailable(nextModel)) {
    return undefined;
  }
  return nextModel;
}

/**
 * Dựng prompt bàn giao bối cảnh khi leo thang từ model Tier 1 sang Tier 2 ngay trong turn.
 */
export function buildCascadeHandoverPrompt(
  originalPrompt: string,
  toolCalls: readonly ToolCallTraceDto[],
): string {
  const traceLines = toolCalls.map((tc) => {
    const statusLabel =
      tc.status === EStepExecutionStatus.SUCCESS ? 'THÀNH CÔNG' : 'LỖI';
    const preview = (tc.resultPreview ?? '').slice(0, 400);
    return `- ${tc.tool} [${statusLabel}]${preview ? `: ${preview}` : ''}`;
  });

  if (traceLines.length === 0) {
    return originalPrompt;
  }

  return [
    originalPrompt,
    '',
    CASCADE_HANDOVER_HEADER,
    ...traceLines,
    CASCADE_HANDOVER_FOOTER,
  ].join('\n');
}
