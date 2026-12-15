import { Test, TestingModule } from '@nestjs/testing';
import {
  EHitlCorrectionAction,
  ESkillProposalDecision,
  ESkillProposalReviewStatus,
  ESkillProposalStatus,
  SKILL_LEARNING_CONSTANTS,
} from '@agent/core/constants';
import type { SkillLearningProposalRecord } from '../../contracts/skill/skill-learning.interface';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { DEFAULT_SKILL_TENANT_ID, SkillCatalogService } from './skill-catalog.service';
import type { SkillRecord } from './skill.interface';
import { SkillLearningService } from './skill-learning.service';

function makeProposalRow(
  overrides: Partial<SkillLearningProposalRecord> = {},
): SkillLearningProposalRecord {
  return {
    id: 'prop-1',
    tenantId: 'tenant-a',
    skillSlug: 'template-preserving-etl',
    provider: 'google_sheets',
    toolName: 'batch_update_values',
    fingerprint: 'fp-abc',
    proposedRule:
      'Khi gọi `google_sheets.batch_update_values`, ưu tiên sửa tham số: sheetName="Tong_Hop".',
    sampleSummary: 'sheetName',
    evidenceCount: 3,
    status: ESkillProposalStatus.PENDING,
    notifiedAt: null,
    reviewedAt: null,
    createdAt: new Date('2026-12-13T10:00:00Z'),
    updatedAt: new Date('2026-12-13T10:00:00Z'),
    ...overrides,
  };
}

function makeSkillRecord(overrides: Partial<SkillRecord> = {}): SkillRecord {
  return {
    id: 'skill-1',
    tenantId: DEFAULT_SKILL_TENANT_ID,
    slug: 'template-preserving-etl',
    name: 'ETL Google Sheet',
    description: 'ETL playbook',
    instructions: '# ETL Playbook\n1. Kiểm tra template.',
    tools: ['batch_update_values'],
    tags: ['etl', 'google sheets'],
    isActive: true,
    metadata: {},
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  };
}

describe('SkillLearningService', () => {
  let service: SkillLearningService;

  const mockPrisma = {
    hitlEditEvent: {
      create: jest.fn(),
      findMany: jest.fn(),
    },
    skillLearningProposal: {
      createManyAndReturn: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      updateMany: jest.fn(),
    },
  };

  const mockCatalog: jest.Mocked<
    Pick<
      SkillCatalogService,
      'listVisibleActive' | 'getSkillBySlug' | 'upsertTenantOverride'
    >
  > = {
    listVisibleActive: jest.fn(),
    getSkillBySlug: jest.fn(),
    upsertTenantOverride: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SkillLearningService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: SkillCatalogService, useValue: mockCatalog },
      ],
    }).compile();

    service = module.get(SkillLearningService);
  });

  afterEach(() => jest.clearAllMocks());

  it('skips DB insert when originalArgs and editedArgs have no valid diff', async () => {
    await service.recordHitlCorrection({
      tenantId: 'tenant-a',
      userId: 'user-1',
      checkpointId: 'cp-1',
      provider: 'google_sheets',
      toolName: 'batch_update_values',
      actionType: EHitlCorrectionAction.EDIT_AND_APPROVE,
      originalArgs: { sheetName: 'Sheet1', id: 'old' },
      editedArgs: { sheetName: 'Sheet1', id: 'tampered' },
    });

    expect(mockPrisma.hitlEditEvent.create).not.toHaveBeenCalled();
  });

  it('skips proposal creation when repeated corrections are below threshold (< 3)', async () => {
    const sharedEvent = {
      tenantId: 'tenant-a',
      provider: 'google_sheets',
      toolName: 'batch_update_values',
      actionType: EHitlCorrectionAction.EDIT_AND_APPROVE,
      originalArgs: { sheetName: 'Sheet1' },
      editedArgs: { sheetName: 'Tong_Hop' },
      fingerprint: 'fp-2x',
    };
    mockCatalog.listVisibleActive.mockResolvedValue([makeSkillRecord()]);
    mockPrisma.hitlEditEvent.findMany.mockResolvedValueOnce([sharedEvent, sharedEvent]);

    await expect(service.aggregatePendingProposals()).resolves.toEqual([]);
    expect(mockPrisma.skillLearningProposal.createManyAndReturn).not.toHaveBeenCalled();
  });

  it('creates deduplicated proposal at >= 3 corrections without N+1 catalog queries', async () => {
    const sharedEvent = {
      tenantId: 'tenant-a',
      provider: 'google_sheets',
      toolName: 'batch_update_values',
      actionType: EHitlCorrectionAction.EDIT_AND_APPROVE,
      originalArgs: { sheetName: 'Sheet1' },
      editedArgs: { sheetName: 'Tong_Hop' },
      fingerprint: 'fp-3x',
    };
    mockCatalog.listVisibleActive.mockResolvedValue([makeSkillRecord()]);
    mockPrisma.hitlEditEvent.findMany.mockResolvedValueOnce([
      sharedEvent,
      sharedEvent,
      sharedEvent,
    ]);
    const saved = makeProposalRow({ fingerprint: 'fp-3x', evidenceCount: 3 });
    mockPrisma.skillLearningProposal.createManyAndReturn.mockResolvedValueOnce([saved]);

    const result = await service.aggregatePendingProposals();

    expect(mockCatalog.listVisibleActive).toHaveBeenCalledTimes(1);
    expect(mockPrisma.skillLearningProposal.createManyAndReturn).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          tenantId: 'tenant-a',
          skillSlug: 'template-preserving-etl',
          fingerprint: 'fp-3x',
          evidenceCount: 3,
        }),
      ],
      skipDuplicates: true,
    });
    expect(result).toHaveLength(1);
  });

  it('approves proposal atomically via conditional claim and upserts tenant skill override', async () => {
    const approvedRow = makeProposalRow({ status: ESkillProposalStatus.APPROVED });
    mockPrisma.skillLearningProposal.updateMany.mockResolvedValueOnce({ count: 1 });
    mockPrisma.skillLearningProposal.findUniqueOrThrow.mockResolvedValueOnce(approvedRow);
    mockCatalog.getSkillBySlug.mockResolvedValueOnce(makeSkillRecord());
    mockCatalog.upsertTenantOverride.mockResolvedValueOnce(
      makeSkillRecord({ tenantId: 'tenant-a' }),
    );

    const outcome = await service.reviewProposal(
      'prop-1',
      ESkillProposalDecision.APPROVE,
      'tenant-a',
    );

    expect(mockPrisma.skillLearningProposal.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'prop-1',
        status: ESkillProposalStatus.PENDING,
        tenantId: 'tenant-a',
      },
      data: {
        status: ESkillProposalStatus.APPROVED,
        reviewedAt: expect.any(Date),
      },
    });
    expect(mockCatalog.upsertTenantOverride).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'template-preserving-etl' }),
      'tenant-a',
      expect.stringContaining(SKILL_LEARNING_CONSTANTS.LEARNED_RULES_SECTION_HEADING),
    );
    expect(outcome.status).toBe(ESkillProposalReviewStatus.APPROVED);
    expect(outcome.appliedSkillSlug).toBe('template-preserving-etl');
  });

  it('rejects proposal without modifying SkillCatalogService', async () => {
    const rejectedRow = makeProposalRow({ status: ESkillProposalStatus.REJECTED });
    mockPrisma.skillLearningProposal.updateMany.mockResolvedValueOnce({ count: 1 });
    mockPrisma.skillLearningProposal.findUniqueOrThrow.mockResolvedValueOnce(rejectedRow);

    const outcome = await service.reviewProposal('prop-1', ESkillProposalDecision.REJECT);

    expect(outcome.status).toBe(ESkillProposalReviewStatus.REJECTED);
    expect(mockCatalog.upsertTenantOverride).not.toHaveBeenCalled();
  });

  it('returns not_found or already_reviewed on missed claim and rolls back PENDING if catalog fails', async () => {
    mockPrisma.skillLearningProposal.updateMany.mockResolvedValueOnce({ count: 0 });
    mockPrisma.skillLearningProposal.findUnique.mockResolvedValueOnce(
      makeProposalRow({ tenantId: 'other-tenant' }),
    );
    await expect(
      service.reviewProposal('prop-1', ESkillProposalDecision.APPROVE, 'tenant-a'),
    ).resolves.toEqual({ status: ESkillProposalReviewStatus.NOT_FOUND });

    const alreadyRow = makeProposalRow({ status: ESkillProposalStatus.APPROVED });
    mockPrisma.skillLearningProposal.updateMany.mockResolvedValueOnce({ count: 0 });
    mockPrisma.skillLearningProposal.findUnique.mockResolvedValueOnce(alreadyRow);
    await expect(
      service.reviewProposal('prop-1', ESkillProposalDecision.APPROVE, 'tenant-a'),
    ).resolves.toEqual({
      status: ESkillProposalReviewStatus.ALREADY_REVIEWED,
      proposal: alreadyRow,
    });

    const claimedRow = makeProposalRow({ status: ESkillProposalStatus.APPROVED });
    mockPrisma.skillLearningProposal.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    mockPrisma.skillLearningProposal.findUniqueOrThrow.mockResolvedValueOnce(claimedRow);
    mockCatalog.getSkillBySlug.mockResolvedValueOnce(makeSkillRecord());
    mockCatalog.upsertTenantOverride.mockRejectedValueOnce(new Error('redis/db failure'));

    await expect(
      service.reviewProposal('prop-1', ESkillProposalDecision.APPROVE, 'tenant-a'),
    ).rejects.toThrow('redis/db failure');

    expect(mockPrisma.skillLearningProposal.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'prop-1', status: ESkillProposalStatus.APPROVED },
      data: { status: ESkillProposalStatus.PENDING, reviewedAt: null },
    });
  });
});
