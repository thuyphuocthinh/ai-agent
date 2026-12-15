import { Injectable, Logger } from '@nestjs/common';
import { Prisma, SkillProposalStatus } from '@prisma/client';
import {
  ESkillProposalDecision,
  ESkillProposalReviewStatus,
  ESkillProposalStatus,
  SKILL_LEARNING_CONSTANTS,
} from '@agent/core/constants';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { sanitizePrismaError } from '../../common/errors/prisma-error.util';
import {
  appendLearnedRuleToInstructions,
  buildEditPatternFingerprint,
  computeHitlArgDiffs,
} from '../../common/text/hitl-skill-rule.util';
import type { ISkillPlaybookDetail } from '../../contracts/skill/skill-catalog-reader.interface';
import type {
  HitlEditEventInput,
  IHitlEditRecorder,
  ISkillProposalReviewer,
  ProposalReviewActionOutcome,
  SkillLearningProposalRecord,
  SkillLearningProposalStatus,
  SkillProposalDecision,
} from '../../contracts/skill/skill-learning.interface';
import {
  DEFAULT_SKILL_TENANT_ID,
  SkillCatalogService,
} from './skill-catalog.service';
import {
  buildPendingProposalDrafts,
  mapPrismaProposalToRecord,
} from './skill-learning.mapper';

/** Manages closed-loop HITL correction recording, offline proposal aggregation, and human-gated skill updates. */
@Injectable()
export class SkillLearningService
  implements IHitlEditRecorder, ISkillProposalReviewer
{
  private readonly logger = new Logger(SkillLearningService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly skillCatalog: SkillCatalogService,
  ) {}

  async recordHitlCorrection(input: HitlEditEventInput): Promise<void> {
    const diffs = computeHitlArgDiffs(input.originalArgs, input.editedArgs);
    if (diffs.length === 0) return;

    const tenantId = input.tenantId?.trim() || DEFAULT_SKILL_TENANT_ID;
    const fingerprint = buildEditPatternFingerprint(
      tenantId,
      input.provider,
      input.toolName,
      input.actionType,
      diffs,
    );

    try {
      await this.prisma.hitlEditEvent.create({
        data: {
          tenantId,
          userId: input.userId,
          checkpointId: input.checkpointId,
          provider: input.provider,
          toolName: input.toolName,
          actionType: input.actionType,
          originalArgs: input.originalArgs as Prisma.InputJsonObject,
          editedArgs: input.editedArgs as Prisma.InputJsonObject,
          diffKeys: diffs.map((d) => d.field),
          fingerprint,
        },
      });
    } catch (error: unknown) {
      throw sanitizePrismaError(error, 'SkillLearningService.recordHitlCorrection');
    }
  }

  async aggregatePendingProposals(
    tenantId?: string,
  ): Promise<SkillLearningProposalRecord[]> {
    const cutoffMs =
      SKILL_LEARNING_CONSTANTS.LOOKBACK_DAYS * SKILL_LEARNING_CONSTANTS.MS_PER_DAY;
    const where: Prisma.HitlEditEventWhereInput = {
      createdAt: { gte: new Date(Date.now() - cutoffMs) },
    };
    if (tenantId) where.tenantId = tenantId;

    const events = await this.prisma.hitlEditEvent.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
    if (events.length === 0) return [];

    const distinctTenants = [...new Set(events.map((e) => e.tenantId))];
    const skillEntries = await Promise.all(
      distinctTenants.map(async (tid): Promise<[string, readonly ISkillPlaybookDetail[]]> => [
        tid,
        await this.skillCatalog.listVisibleActive(tid),
      ]),
    );
    const drafts = buildPendingProposalDrafts(events, new Map(skillEntries));
    if (drafts.length === 0) return [];

    const saved = await this.prisma.skillLearningProposal.createManyAndReturn({
      data: drafts,
      skipDuplicates: true,
    });
    return saved.map(mapPrismaProposalToRecord);
  }

  async listProposals(
    status?: SkillLearningProposalStatus,
    tenantId = DEFAULT_SKILL_TENANT_ID,
  ): Promise<SkillLearningProposalRecord[]> {
    const where: Prisma.SkillLearningProposalWhereInput = { tenantId };
    if (status) where.status = status;

    const rows = await this.prisma.skillLearningProposal.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: SKILL_LEARNING_CONSTANTS.PROPOSALS_LIST_LIMIT,
    });
    return rows.map(mapPrismaProposalToRecord);
  }

  async listUnnotifiedPendingProposals(): Promise<SkillLearningProposalRecord[]> {
    const rows = await this.prisma.skillLearningProposal.findMany({
      where: { status: ESkillProposalStatus.PENDING, notifiedAt: null },
      orderBy: { createdAt: 'asc' },
      take: SKILL_LEARNING_CONSTANTS.UNNOTIFIED_PROPOSALS_BATCH_LIMIT,
    });
    return rows.map(mapPrismaProposalToRecord);
  }

  async markProposalsNotified(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.skillLearningProposal.updateMany({
      where: { id: { in: [...ids] } },
      data: { notifiedAt: new Date() },
    });
  }

  async reviewProposal(
    id: string,
    decision: SkillProposalDecision,
    tenantId?: string,
  ): Promise<ProposalReviewActionOutcome> {
    const claimWhere: Prisma.SkillLearningProposalWhereInput = {
      id,
      status: ESkillProposalStatus.PENDING,
    };
    if (tenantId) claimWhere.tenantId = tenantId;

    const nextStatus =
      SKILL_LEARNING_CONSTANTS.DECISION_TO_STATUS[decision] as SkillProposalStatus;
    const claimed = await this.prisma.skillLearningProposal.updateMany({
      where: claimWhere,
      data: { status: nextStatus, reviewedAt: new Date() },
    });
    if (claimed.count === 0) return this.resolveMissedClaim(id, tenantId);

    const row = await this.prisma.skillLearningProposal.findUniqueOrThrow({ where: { id } });
    const proposal = mapPrismaProposalToRecord(row);
    if (decision === ESkillProposalDecision.REJECT) {
      return { status: ESkillProposalReviewStatus.REJECTED, proposal };
    }

    try {
      const appliedSkillSlug = await this.applyApprovedRuleToCatalog(proposal);
      return {
        status: ESkillProposalReviewStatus.APPROVED,
        proposal,
        appliedSkillSlug,
      };
    } catch (error: unknown) {
      await this.prisma.skillLearningProposal.updateMany({
        where: { id, status: ESkillProposalStatus.APPROVED },
        data: { status: ESkillProposalStatus.PENDING, reviewedAt: null },
      });
      throw error;
    }
  }

  private async resolveMissedClaim(
    id: string,
    tenantId?: string,
  ): Promise<ProposalReviewActionOutcome> {
    const row = await this.prisma.skillLearningProposal.findUnique({ where: { id } });
    if (!row || (tenantId && row.tenantId !== tenantId)) {
      return { status: ESkillProposalReviewStatus.NOT_FOUND };
    }
    return {
      status: ESkillProposalReviewStatus.ALREADY_REVIEWED,
      proposal: mapPrismaProposalToRecord(row),
    };
  }

  private async applyApprovedRuleToCatalog(
    proposal: SkillLearningProposalRecord,
  ): Promise<string | undefined> {
    const target = await this.skillCatalog.getSkillBySlug(
      proposal.skillSlug,
      proposal.tenantId,
    );
    if (!target) {
      this.logger.warn(
        `Không tìm thấy skill active "${proposal.skillSlug}" cho tenant "${proposal.tenantId}".`,
      );
      return undefined;
    }

    const instructions = appendLearnedRuleToInstructions(
      target.instructions,
      proposal.proposedRule,
    );
    await this.skillCatalog.upsertTenantOverride(target, proposal.tenantId, instructions);
    return target.slug;
  }
}
