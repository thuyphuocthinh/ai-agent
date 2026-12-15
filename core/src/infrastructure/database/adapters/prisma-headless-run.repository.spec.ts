import { Prisma } from '@prisma/client';
import { EHeadlessRunStatus } from '@agent/core/constants';
import type { HeadlessRunRecord } from '../../../contracts';
import type { PrismaService } from '../prisma.service';
import { PrismaHeadlessRunRepository } from './prisma-headless-run.repository';

describe('PrismaHeadlessRunRepository', () => {
  const mockPrisma = {
    headlessRun: {
      create: jest.fn(),
      update: jest.fn(),
      findUnique: jest.fn(),
    },
  };

  let repo: PrismaHeadlessRunRepository;

  const validRunId = '01950f4b-1234-7000-8000-000000000001';
  const now = new Date('2026-12-15T10:00:00.000Z');

  beforeEach(() => {
    jest.clearAllMocks();
    repo = new PrismaHeadlessRunRepository(
      mockPrisma as unknown as PrismaService,
    );
  });

  it('creates and maps a HeadlessRun record including BigInt telegram chatId conversion', async () => {
    const input: HeadlessRunRecord = {
      runId: validRunId,
      sessionId: 'sess-1',
      userId: 'user-1',
      status: EHeadlessRunStatus.QUEUED,
      prompt: 'Chạy ETL cuối ngày',
      files: ['https://example.com/orders.csv'],
      allowedProviders: ['compute'],
      callbackUrl: 'https://hooks.example.com/done',
      notifyTelegramChatId: 987654321,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    mockPrisma.headlessRun.create.mockResolvedValueOnce({
      id: validRunId,
      sessionId: 'sess-1',
      userId: 'user-1',
      status: EHeadlessRunStatus.QUEUED,
      prompt: 'Chạy ETL cuối ngày',
      workflowId: null,
      files: ['https://example.com/orders.csv'],
      allowedProviders: ['compute'],
      replyMessageId: null,
      callbackUrl: 'https://hooks.example.com/done',
      notifyTelegramChatId: BigInt(987654321),
      resultText: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
    });

    const created = await repo.create(input);

    expect(mockPrisma.headlessRun.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: validRunId,
        notifyTelegramChatId: BigInt(987654321),
      }),
    });
    expect(created.notifyTelegramChatId).toBe(987654321);
    expect(created.files).toEqual(['https://example.com/orders.csv']);
  });

  it('returns null without querying DB when runId is not a valid UUID', async () => {
    expect(await repo.findById('missing-id')).toBeNull();
    expect(
      await repo.update('not-a-uuid', { status: EHeadlessRunStatus.RUNNING }),
    ).toBeNull();
    expect(mockPrisma.headlessRun.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.headlessRun.update).not.toHaveBeenCalled();
  });

  it('returns null when Prisma update reports P2025 record not found', async () => {
    const notFoundErr = new Prisma.PrismaClientKnownRequestError(
      'Record not found',
      { code: 'P2025', clientVersion: '6.19.3' },
    );
    mockPrisma.headlessRun.update.mockRejectedValueOnce(notFoundErr);

    const updated = await repo.update(validRunId, {
      status: EHeadlessRunStatus.COMPLETED,
    });

    expect(updated).toBeNull();
  });
});
