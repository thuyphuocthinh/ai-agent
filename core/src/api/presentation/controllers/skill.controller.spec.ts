import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  ESkillProposalDecision,
  ESkillProposalReviewStatus,
  ESkillProposalStatus,
} from '@agent/core/constants';
import {
  SKILL_PROPOSAL_REVIEWER,
  type ISkillProposalReviewer,
  type SkillLearningProposalRecord,
} from '../../../contracts/skill/skill-learning.interface';
import { SkillController } from './skill.controller';
import { SkillCatalogService } from '../../../memory/skill/skill-catalog.service';
import { SkillNotFoundException } from '../../../common/errors/skill.exception';
import {
  ADMIN_API_KEY_ENV,
  ADMIN_API_KEY_HEADER,
  AdminApiKeyGuard,
} from '../guards/admin-api-key.guard';

describe('SkillController', () => {
  const mockSkills = {
    list: jest.fn(),
    create: jest.fn(),
    findBySlug: jest.fn(),
    update: jest.fn(),
    toggleActive: jest.fn(),
  };
  const controller = new SkillController(
    mockSkills as unknown as SkillCatalogService,
  );

  const skill = { id: 'skill-1', slug: 'hotel-cancellation', tenantId: 'default' };
  const uuid = '018f23a5-7b12-7000-8000-123456789abc';

  afterEach(() => jest.resetAllMocks());

  it('is protected by AdminApiKeyGuard at controller level (every endpoint)', () => {
    const guards = Reflect.getMetadata('__guards__', SkillController) as unknown[];

    expect(guards).toContain(AdminApiKeyGuard);
  });

  it('serves under /api/skills', () => {
    expect(Reflect.getMetadata('path', SkillController)).toBe('api/skills');
  });

  it('lists skills of the requested tenant', async () => {
    mockSkills.list.mockResolvedValue([skill]);

    await expect(controller.list({ tenantId: 'tenant-a' })).resolves.toEqual([skill]);
    expect(mockSkills.list).toHaveBeenCalledWith('tenant-a');
  });

  it('lets the service default the tenant when none is given', async () => {
    mockSkills.list.mockResolvedValue([]);

    await controller.list({});

    expect(mockSkills.list).toHaveBeenCalledWith(undefined);
  });

  it('delegates creation to the service', async () => {
    const dto = {
      slug: 'hotel-cancellation',
      name: 'Hotel',
      description: 'd',
      instructions: 'i',
    };
    mockSkills.create.mockResolvedValue(skill);

    await expect(controller.create(dto)).resolves.toBe(skill);
    expect(mockSkills.create).toHaveBeenCalledWith(dto);
  });

  it('returns a skill by slug within the tenant', async () => {
    mockSkills.findBySlug.mockResolvedValue(skill);

    await expect(
      controller.getBySlug('hotel-cancellation', { tenantId: 'tenant-a' }),
    ).resolves.toBe(skill);
    expect(mockSkills.findBySlug).toHaveBeenCalledWith('hotel-cancellation', 'tenant-a');
  });

  it('throws SkillNotFoundException (404) when the slug does not exist', async () => {
    mockSkills.findBySlug.mockResolvedValue(null);

    await expect(controller.getBySlug('nope', {})).rejects.toBeInstanceOf(
      SkillNotFoundException,
    );
  });

  it('delegates update with the id, body and tenant', async () => {
    mockSkills.update.mockResolvedValue(skill);

    await controller.update(uuid, { name: 'Mới' }, { tenantId: 'tenant-a' });

    expect(mockSkills.update).toHaveBeenCalledWith(uuid, { name: 'Mới' }, 'tenant-a');
  });

  it('delegates toggle with the id and tenant', async () => {
    mockSkills.toggleActive.mockResolvedValue(skill);

    await controller.toggle(uuid, { tenantId: 'tenant-a' });

    expect(mockSkills.toggleActive).toHaveBeenCalledWith(uuid, 'tenant-a');
  });

  describe('/api/skills/proposals HTTP routing, AdminApiKeyGuard & ValidationPipe', () => {
    const proposalRecord: SkillLearningProposalRecord = {
      id: uuid,
      tenantId: 'default',
      skillSlug: 'template-preserving-etl',
      provider: 'google_sheets',
      toolName: 'batch_update_values',
      fingerprint: 'fp-http-1',
      proposedRule: 'Khi gọi google_sheets.batch_update_values, ưu tiên sheetName="Tong_Hop".',
      sampleSummary: 'sheetName',
      evidenceCount: 3,
      status: ESkillProposalStatus.PENDING,
      notifiedAt: null,
      reviewedAt: null,
      createdAt: new Date('2026-12-13T00:00:00Z'),
      updatedAt: new Date('2026-12-13T00:00:00Z'),
    };
    const mockProposalReviewer: jest.Mocked<ISkillProposalReviewer> = {
      aggregatePendingProposals: jest.fn(),
      listProposals: jest.fn(),
      listUnnotifiedPendingProposals: jest.fn(),
      markProposalsNotified: jest.fn(),
      reviewProposal: jest.fn(),
    };

    let app: INestApplication;
    let baseUrl: string;
    const savedAdminKey = process.env[ADMIN_API_KEY_ENV];

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [SkillController],
        providers: [
          { provide: SkillCatalogService, useValue: mockSkills },
          { provide: SKILL_PROPOSAL_REVIEWER, useValue: mockProposalReviewer },
        ],
      }).compile();
      app = moduleRef.createNestApplication();
      app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
      await app.listen(0, '127.0.0.1');
      baseUrl = await app.getUrl();
    });

    beforeEach(() => {
      process.env[ADMIN_API_KEY_ENV] = 'test-admin-secret';
      jest.clearAllMocks();
    });

    afterAll(async () => {
      if (savedAdminKey === undefined) delete process.env[ADMIN_API_KEY_ENV];
      else process.env[ADMIN_API_KEY_ENV] = savedAdminKey;
      await app.close();
    });

    it('rejects requests without valid x-admin-key via AdminApiKeyGuard (401/403)', async () => {
      const noHeader = await fetch(`${baseUrl}/api/skills/proposals`);
      expect(noHeader.status).toBe(401);

      delete process.env[ADMIN_API_KEY_ENV];
      const noEnv = await fetch(`${baseUrl}/api/skills/proposals`, {
        headers: { [ADMIN_API_KEY_HEADER]: 'test-admin-secret' },
      });
      expect(noEnv.status).toBe(403);
    });

    it('routes GET /api/skills/proposals BEFORE :slug and validates status enum query', async () => {
      mockProposalReviewer.listProposals.mockResolvedValueOnce([proposalRecord]);

      const okRes = await fetch(`${baseUrl}/api/skills/proposals?status=PENDING&tenantId=t1`, {
        headers: { [ADMIN_API_KEY_HEADER]: 'test-admin-secret' },
      });
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toHaveLength(1);
      expect(mockSkills.findBySlug).not.toHaveBeenCalled();
      expect(mockProposalReviewer.listProposals).toHaveBeenCalledWith(
        ESkillProposalStatus.PENDING,
        't1',
      );

      const badRes = await fetch(`${baseUrl}/api/skills/proposals?status=INVALID`, {
        headers: { [ADMIN_API_KEY_HEADER]: 'test-admin-secret' },
      });
      expect(badRes.status).toBe(400);
    });

    it('validates UUID path param and maps aggregate/approve/reject outcomes (200/400/404/409)', async () => {
      const badUuid = await fetch(`${baseUrl}/api/skills/proposals/not-a-uuid/approve`, {
        method: 'POST',
        headers: { [ADMIN_API_KEY_HEADER]: 'test-admin-secret' },
      });
      expect(badUuid.status).toBe(400);

      mockProposalReviewer.aggregatePendingProposals.mockResolvedValueOnce([proposalRecord]);
      const aggRes = await fetch(`${baseUrl}/api/skills/proposals/aggregate`, {
        method: 'POST',
        headers: { [ADMIN_API_KEY_HEADER]: 'test-admin-secret' },
      });
      expect(aggRes.status).toBe(200);
      expect(await aggRes.json()).toMatchObject({ createdCount: 1 });

      mockProposalReviewer.reviewProposal.mockResolvedValueOnce({
        status: ESkillProposalReviewStatus.NOT_FOUND,
      });
      const notFoundRes = await fetch(`${baseUrl}/api/skills/proposals/${uuid}/approve`, {
        method: 'POST',
        headers: { [ADMIN_API_KEY_HEADER]: 'test-admin-secret' },
      });
      expect(notFoundRes.status).toBe(404);

      mockProposalReviewer.reviewProposal.mockResolvedValueOnce({
        status: ESkillProposalReviewStatus.ALREADY_REVIEWED,
        proposal: proposalRecord,
      });
      const conflictRes = await fetch(`${baseUrl}/api/skills/proposals/${uuid}/approve`, {
        method: 'POST',
        headers: { [ADMIN_API_KEY_HEADER]: 'test-admin-secret' },
      });
      expect(conflictRes.status).toBe(409);

      mockProposalReviewer.reviewProposal.mockResolvedValueOnce({
        status: ESkillProposalReviewStatus.APPROVED,
        proposal: { ...proposalRecord, status: ESkillProposalStatus.APPROVED },
        appliedSkillSlug: 'template-preserving-etl',
      });
      const approvedRes = await fetch(`${baseUrl}/api/skills/proposals/${uuid}/approve`, {
        method: 'POST',
        headers: { [ADMIN_API_KEY_HEADER]: 'test-admin-secret' },
      });
      expect(approvedRes.status).toBe(200);
      expect(await approvedRes.json()).toMatchObject({
        status: ESkillProposalReviewStatus.APPROVED,
        appliedSkillSlug: 'template-preserving-etl',
      });
      expect(mockProposalReviewer.reviewProposal).toHaveBeenLastCalledWith(
        uuid,
        ESkillProposalDecision.APPROVE,
        undefined,
      );
    });
  });
});
