import { CAPABILITY_PROFILES } from '../../../constants/capability-profile.constant';
import { ARTIFACT_OUTPUT_CONTRACT_GUIDANCE } from '../../../constants/prompts/engines.prompt';
import type { ICapabilityProfile } from '../../../contracts/engine/tool-execution-guard.interface';

export function extractRawCapabilityToolName(toolName: string): string {
  const dotIdx = toolName.indexOf('.');
  if (dotIdx !== -1) {
    return toolName.slice(dotIdx + 1);
  }
  const dblUnderscoreIdx = toolName.indexOf('__');
  if (dblUnderscoreIdx !== -1) {
    return toolName.slice(dblUnderscoreIdx + 2);
  }
  return toolName;
}

/**
 * Dựng khối hướng dẫn capability & output contract theo các công cụ thực sự có trong `effectiveTools`.
 */
export function buildCapabilityToolGuidance(
  toolNames: readonly string[],
  profiles: readonly ICapabilityProfile[] = CAPABILITY_PROFILES,
): string {
  const rawNames = new Set(toolNames.map(extractRawCapabilityToolName));
  const matched = profiles.filter((profile) =>
    profile.executionToolNames.some((tool) => rawNames.has(tool)),
  );
  if (matched.length === 0) {
    return '';
  }

  const blocks = matched.map((profile) => profile.guidancePrompt);
  if (matched.some((profile) => profile.expectedTurnOutputs.length > 0)) {
    blocks.push(ARTIFACT_OUTPUT_CONTRACT_GUIDANCE);
  }
  return blocks.join('\n\n');
}

export function buildCapabilitySuccessNextStepNote(
  profile: Pick<ICapabilityProfile, 'successNextStepNote'>,
  displayName: string,
): string {
  if (!profile.successNextStepNote) {
    return '';
  }
  return profile.successNextStepNote.replaceAll('{toolName}', () => displayName);
}

export function buildCapabilityMissingOutputNote(
  profile: Pick<ICapabilityProfile, 'missingOutputNote'>,
): string {
  if (!profile.missingOutputNote) {
    return '';
  }
  return `\n${profile.missingOutputNote}`;
}

export function buildCapabilityConsecutiveLimitMessage(params: {
  readonly profile: Pick<
    ICapabilityProfile,
    'consecutiveLimitTag' | 'limitSubjectLabel' | 'shortLimitName'
  >;
  readonly maxRuns: number;
  readonly otherToolNames: readonly string[];
  readonly displayName: string;
  readonly isTurnCap?: boolean;
}): string {
  const { profile, maxRuns, otherToolNames, displayName, isTurnCap } = params;
  const hint = otherToolNames.length > 0 ? ` (${otherToolNames.join(', ')})` : '';
  const nextTools = `Hãy chuyển sang dùng công cụ hành động tiếp theo${hint} hoặc tổng hợp kết quả trả lời người dùng ngay.`;
  const tag = profile.consecutiveLimitTag ?? '[DỪNG LẶP CÔNG CỤ]';
  const subject = profile.limitSubjectLabel ?? `Công cụ ${displayName}`;
  const shortName = profile.shortLimitName ?? displayName;
  if (isTurnCap) {
    return `${tag}: Nhóm xử lý dữ liệu đã đạt giới hạn ${maxRuns} lượt thực thi trong phiên này (${shortName}). Không chạy thêm công cụ lặp lại. ${nextTools}`;
  }
  return `${tag}: ${subject} đã thực thi thành công ${maxRuns} lần liên tiếp mà chưa chuyển sang bước tiếp theo. Không chạy thêm ${shortName} nữa. ${nextTools}`;
}
