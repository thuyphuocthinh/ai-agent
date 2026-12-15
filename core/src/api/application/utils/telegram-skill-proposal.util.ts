import {
  ESkillProposalDecision,
  ESkillProposalReviewStatus,
} from '@agent/core/constants';
import type {
  ProposalReviewActionOutcome,
  SkillProposalDecision,
  SkillProposalReviewStatus,
  TelegramSkillProposalFeedback,
} from '../../../contracts';

const DECISION_MAP = new Map<string, SkillProposalDecision>([
  [ESkillProposalDecision.APPROVE, ESkillProposalDecision.APPROVE],
  [ESkillProposalDecision.REJECT, ESkillProposalDecision.REJECT],
]);

const FEEDBACK_BUILDERS = new Map<
  SkillProposalReviewStatus,
  (outcome: ProposalReviewActionOutcome) => TelegramSkillProposalFeedback
>([
  [
    ESkillProposalReviewStatus.APPROVED,
    (o) => ({
      answerText: '✅ Đã cập nhật Skill!',
      editedText: `✅ Đã duyệt & cập nhật Skill "${o.appliedSkillSlug ?? o.proposal?.skillSlug}".`,
    }),
  ],
  [
    ESkillProposalReviewStatus.REJECTED,
    () => ({
      answerText: '❌ Đã bỏ qua đề xuất.',
      editedText: '❌ Đã bỏ qua đề xuất cập nhật Skill.',
    }),
  ],
  [
    ESkillProposalReviewStatus.ALREADY_REVIEWED,
    (o) => ({
      answerText: 'Đề xuất này đã được xử lý trước đó.',
      editedText: `ℹ️ Đề xuất đã xử lý trước đó (${o.proposal?.status ?? 'DONE'}).`,
    }),
  ],
  [
    ESkillProposalReviewStatus.NOT_FOUND,
    () => ({ answerText: 'Đề xuất không tồn tại hoặc đã bị xóa.' }),
  ],
]);

/** Validates Telegram inline callback decision token safely without prototype lookup. */
export function parseSkillProposalDecision(
  arg: string,
): SkillProposalDecision | undefined {
  return DECISION_MAP.get(arg);
}

/** Formats user-facing callback answer and message edit text for every proposal review state. */
export function buildSkillProposalFeedback(
  outcome: ProposalReviewActionOutcome,
): TelegramSkillProposalFeedback | undefined {
  return FEEDBACK_BUILDERS.get(outcome.status)?.(outcome);
}
