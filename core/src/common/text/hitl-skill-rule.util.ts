import { createHash } from 'node:crypto';
import {
  EApprovalAction,
  EHitlCorrectionAction,
  NATIVE_TOOL_PROVIDER,
  SKILL_LEARNING_CONSTANTS,
  USER_INPUT_ELICITATION_TOOL_NAME,
} from '@agent/core/constants';
import type {
  CheckpointResponseDto,
  PendingToolCall,
} from '../../contracts/dtos/checkpoint.dto';
import type { ResolveApprovalRequestDto } from '../../contracts/dtos/orchestration.dto';
import type { ISkillPlaybookDetail } from '../../contracts/skill/skill-catalog-reader.interface';
import type {
  HitlArgDiffEntry,
  HitlCorrectionActionType,
  HitlEditEventInput,
} from '../../contracts/skill/skill-learning.interface';

const TRACKED_CORRECTION_ACTIONS: Readonly<Record<string, HitlCorrectionActionType>> = {
  [EApprovalAction.EDIT_AND_APPROVE]: EHitlCorrectionAction.EDIT_AND_APPROVE,
  [EApprovalAction.ELICIT]: EHitlCorrectionAction.ELICIT,
};

/** Strips prompt-injection markers/newlines and bounds rule text for safe skill injection. */
export function sanitizeLearnedRuleText(
  raw: string,
  maxChars = SKILL_LEARNING_CONSTANTS.MAX_RULE_CHARS,
): string {
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/<\/?[a-zA-Z0-9_-]+>/g, ' ')
    .replace(/\[ATTACHED_FILES\]|\[USER_PROMPT\]|\[IMAGE_DOCUMENT_CONTENT\]/gi, ' ')
    .replace(/(^|\s)#+\s*/g, '$1')
    .replace(/system\s*:/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (cleaned.length <= maxChars) return cleaned;
  const sliceEnd = Math.max(0, maxChars - 3);
  return `${cleaned.slice(0, sliceEnd).trimEnd()}...`;
}

/** Computes sorted field diffs between original and edited args, excluding protected identity keys. */
export function computeHitlArgDiffs(
  originalArgs: Record<string, unknown>,
  editedArgs: Record<string, unknown>,
): HitlArgDiffEntry[] {
  const forbidden = new Set<string>(SKILL_LEARNING_CONSTANTS.FORBIDDEN_ARG_KEYS);
  return Object.keys(editedArgs)
    .sort()
    .filter((field) => !forbidden.has(field))
    .map((field) => ({
      field,
      originalValue: originalArgs[field],
      editedValue: editedArgs[field],
    }))
    .filter(
      ({ originalValue, editedValue }) =>
        editedValue !== undefined &&
        editedValue !== null &&
        editedValue !== '' &&
        JSON.stringify(originalValue) !== JSON.stringify(editedValue),
    );
}

/** Builds a deterministic SHA-256 fingerprint for deduplicating repeated HITL argument corrections. */
export function buildEditPatternFingerprint(
  tenantId: string,
  provider: string,
  toolName: string,
  actionType: HitlCorrectionActionType,
  diffs: readonly HitlArgDiffEntry[],
): string {
  const canonical = diffs
    .map((d) => `${d.field}=${JSON.stringify(d.editedValue)}`)
    .sort()
    .join('&');
  const seed = `${tenantId}|${provider}|${toolName}|${actionType}|${canonical}`;
  return createHash('sha256').update(seed, 'utf8').digest('hex');
}

function scoreSkillMatch(
  skill: ISkillPlaybookDetail,
  qualifiedTool: string,
  toolName: string,
  providerWords: string,
): number {
  let score = 0;
  if (skill.tools.includes(qualifiedTool)) score += 4;
  else if (skill.tools.includes(toolName)) score += 2;
  const hasProviderTag = skill.tags.some((tag) =>
    providerWords.includes(tag.toLowerCase()),
  );
  if (hasProviderTag) score += 1;
  return score;
}

/** Dynamically resolves the highest-scoring active skill slug from DB `tools[]` and `tags[]`. */
export function resolveTargetSkillSlug(
  skills: readonly ISkillPlaybookDetail[],
  provider: string,
  toolName: string,
): string | null {
  const qualified = `${provider}.${toolName}`;
  const providerWords = provider.replace(/_/g, ' ').toLowerCase();
  let bestSlug: string | null = null;
  let bestScore = 0;

  for (const skill of skills) {
    const score = scoreSkillMatch(skill, qualified, toolName, providerWords);
    if (score > bestScore) {
      bestScore = score;
      bestSlug = skill.slug;
    }
  }
  return bestSlug;
}

/** Formats a single deterministic HITL learned rule bullet without calling an LLM. */
export function formatHitlLearnedRule(
  provider: string,
  toolName: string,
  actionType: HitlCorrectionActionType,
  diffs: readonly HitlArgDiffEntry[],
): string {
  const assignments = diffs
    .slice(0, SKILL_LEARNING_CONSTANTS.MAX_RULE_DIFF_FIELDS)
    .map((d) => `${d.field}=${JSON.stringify(d.editedValue)}`)
    .join(', ');
  const actionLabel = SKILL_LEARNING_CONSTANTS.ACTION_RULE_LABELS[actionType];
  return sanitizeLearnedRuleText(
    `Khi gọi \`${provider}.${toolName}\`, ${actionLabel}: ${assignments}.`,
  );
}

/** Idempotently appends a bounded rule bullet under the HITL section of skill instructions. */
export function appendLearnedRuleToInstructions(
  existingInstructions: string,
  ruleLine: string,
  maxRules = SKILL_LEARNING_CONSTANTS.MAX_LEARNED_RULES_PER_SKILL,
  heading = SKILL_LEARNING_CONSTANTS.LEARNED_RULES_SECTION_HEADING,
): string {
  const cleanRule = sanitizeLearnedRuleText(ruleLine);
  if (!cleanRule) return existingInstructions;

  const bullet = `- ${cleanRule}`;
  const headingIdx = existingInstructions.indexOf(heading);
  if (headingIdx === -1) {
    const baseTrimmed = existingInstructions.trimEnd();
    if (!baseTrimmed) return `${heading}\n${bullet}`;
    return `${baseTrimmed}\n\n${heading}\n${bullet}`;
  }

  const basePart = existingInstructions.slice(0, headingIdx).trimEnd();
  const existingBullets = existingInstructions
    .slice(headingIdx + heading.length)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '));

  if (existingBullets.includes(bullet)) return existingInstructions;

  const bounded = [...existingBullets, bullet].slice(-maxRules);
  if (!basePart) return `${heading}\n${bounded.join('\n')}`;
  return `${basePart}\n\n${heading}\n${bounded.join('\n')}`;
}

/** Builds a HitlEditEventInput from an approval resolution DTO, or returns null if untracked. */
export function buildHitlEditEventInput(
  dto: ResolveApprovalRequestDto,
  checkpoint: CheckpointResponseDto,
  originalPendingTool: PendingToolCall | null | undefined,
): HitlEditEventInput | null {
  const actionType = TRACKED_CORRECTION_ACTIONS[dto.action];
  if (!actionType || !dto.editedArgs) return null;

  return {
    tenantId: checkpoint.tenantId ?? checkpoint.workspaceId,
    userId: checkpoint.userId,
    checkpointId: checkpoint.id,
    provider: originalPendingTool?.provider ?? NATIVE_TOOL_PROVIDER,
    toolName: originalPendingTool?.name ?? USER_INPUT_ELICITATION_TOOL_NAME,
    actionType,
    originalArgs: originalPendingTool?.args ?? {},
    editedArgs: dto.editedArgs,
  };
}
