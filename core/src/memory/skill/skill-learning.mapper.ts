import {
  EHitlCorrectionAction,
  SKILL_LEARNING_CONSTANTS,
} from '@agent/core/constants';
import {
  computeHitlArgDiffs,
  formatHitlLearnedRule,
  resolveTargetSkillSlug,
} from '../../common/text/hitl-skill-rule.util';
import type { ISkillPlaybookDetail } from '../../contracts/skill/skill-catalog-reader.interface';
import type {
  HitlCorrectionActionType,
  HitlEditEventRow,
  HitlProposalRow,
  PatternProposalDraft,
  SkillLearningProposalRecord,
} from '../../contracts/skill/skill-learning.interface';

const ACTION_TYPE_NORMALIZER = new Map<string, HitlCorrectionActionType>([
  [EHitlCorrectionAction.ELICIT, EHitlCorrectionAction.ELICIT],
  [EHitlCorrectionAction.EDIT_AND_APPROVE, EHitlCorrectionAction.EDIT_AND_APPROVE],
]);

function toRecordObject(val: unknown): Record<string, unknown> {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return {};
}

/** Maps a Prisma SkillLearningProposal row into the domain contract DTO. */
export function mapPrismaProposalToRecord(
  row: HitlProposalRow,
): SkillLearningProposalRecord {
  return { ...row };
}

/** Groups HITL edit events by `(tenantId, fingerprint)` and builds proposal drafts for repeated patterns. */
export function buildPendingProposalDrafts(
  events: readonly HitlEditEventRow[],
  skillsByTenant: ReadonlyMap<string, readonly ISkillPlaybookDetail[]>,
): PatternProposalDraft[] {
  const grouped = new Map<string, HitlEditEventRow[]>();
  for (const ev of events) {
    const key = `${ev.tenantId}::${ev.fingerprint}`;
    const bucket = grouped.get(key) ?? [];
    bucket.push(ev);
    grouped.set(key, bucket);
  }

  return [...grouped.values()]
    .filter((group) => group.length >= SKILL_LEARNING_CONSTANTS.MIN_REPEATED_CORRECTIONS)
    .map((group) => toDraftOrNull(group, skillsByTenant.get(group[0].tenantId) ?? []))
    .filter((draft): draft is PatternProposalDraft => draft !== null);
}

function toDraftOrNull(
  events: readonly HitlEditEventRow[],
  activeSkills: readonly ISkillPlaybookDetail[],
): PatternProposalDraft | null {
  const sample = events[0];
  if (!sample) return null;

  const skillSlug = resolveTargetSkillSlug(activeSkills, sample.provider, sample.toolName);
  if (!skillSlug) return null;

  const diffs = computeHitlArgDiffs(
    toRecordObject(sample.originalArgs),
    toRecordObject(sample.editedArgs),
  );
  if (diffs.length === 0) return null;

  const actionType =
    ACTION_TYPE_NORMALIZER.get(sample.actionType) ??
    EHitlCorrectionAction.EDIT_AND_APPROVE;
  return {
    tenantId: sample.tenantId,
    skillSlug,
    provider: sample.provider,
    toolName: sample.toolName,
    fingerprint: sample.fingerprint,
    proposedRule: formatHitlLearnedRule(sample.provider, sample.toolName, actionType, diffs),
    sampleSummary: diffs.map((d) => d.field).join(', '),
    evidenceCount: events.length,
  };
}
