import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ESkillProposalReviewStatus } from '@agent/core/constants';
import type {
  ISkillProposalReviewer,
  ProposalReviewActionOutcome,
  SkillProposalReviewStatus,
} from '../../../contracts';
import type { ProposalReviewResponseDto } from '../dtos/skill-proposal.dto';

const REVIEW_ERROR_FACTORIES = new Map<
  SkillProposalReviewStatus,
  (id: string) => Error
>([
  [
    ESkillProposalReviewStatus.NOT_FOUND,
    (id) => new NotFoundException(`Không tìm thấy đề xuất "${id}".`),
  ],
  [
    ESkillProposalReviewStatus.ALREADY_REVIEWED,
    (id) => new ConflictException(`Đề xuất "${id}" đã được xử lý trước đó.`),
  ],
]);

/** Guards optional ISkillProposalReviewer injection and returns the concrete reviewer port. */
export function requireProposalReviewer(
  reviewer?: ISkillProposalReviewer,
): ISkillProposalReviewer {
  if (!reviewer) {
    throw new ServiceUnavailableException('SkillLearningService chưa sẵn sàng.');
  }
  return reviewer;
}

/** Translates domain proposal review outcomes into HTTP DTO responses or NestJS exceptions. */
export function toProposalReviewHttpResponse(
  id: string,
  outcome: ProposalReviewActionOutcome,
): ProposalReviewResponseDto {
  const errorFactory = REVIEW_ERROR_FACTORIES.get(outcome.status);
  if (errorFactory) throw errorFactory(id);

  let status: ProposalReviewResponseDto['status'] =
    ESkillProposalReviewStatus.APPROVED;
  if (outcome.status === ESkillProposalReviewStatus.REJECTED) {
    status = ESkillProposalReviewStatus.REJECTED;
  }

  return {
    status,
    proposal: outcome.proposal,
    appliedSkillSlug: outcome.appliedSkillSlug,
  };
}
