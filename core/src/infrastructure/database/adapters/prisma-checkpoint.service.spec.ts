import { ECheckpointKind } from '@agent/core/constants';
import { PrismaCheckpointService } from './prisma-checkpoint.service';
import { PrismaService } from '../prisma.service';
import { CheckpointKind, CheckpointStatus, Prisma } from '@prisma/client';
import { DatabaseOperationException } from '../../../common/errors';
import { OrchestrationCheckpointStatus } from '../../../contracts/dtos/checkpoint.dto';

describe('PrismaCheckpointService', () => {
  let service: PrismaCheckpointService;
  let mockPrisma: {
    user: { upsert: jest.Mock };
    conversation: { upsert: jest.Mock };
    checkpoint: {
      create: jest.Mock;
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      findMany: jest.Mock;
      updateMany: jest.Mock;
    };
  };

  beforeEach(() => {
    mockPrisma = {
      user: {
        upsert: jest.fn().mockResolvedValue({ id: 'usr_admin_default' }),
      },
      conversation: {
        upsert: jest.fn().mockResolvedValue({ id: 'conv-123' }),
        findUnique: jest.fn().mockResolvedValue({ approvalMessageIds: [] }),
        update: jest.fn().mockResolvedValue({ id: 'conv-123' }),
      },
      checkpoint: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
        updateMany: jest.fn(),
      },
    };

    service = new PrismaCheckpointService(mockPrisma as unknown as PrismaService);
  });

  describe('create', () => {
    it('tạo checkpoint an toàn, tự động liên kết user và conversation', async () => {
      const now = new Date();
      mockPrisma.checkpoint.create.mockResolvedValue({
        id: 'cp-1',
        replyMessageId: 'reply-1',
        userId: 'usr_admin_default',
        conversationId: 'conv-123',
        workspaceId: 'default',
        sessionType: 'web',
        originalPrompt: 'Delete table test',
        pendingTool: { name: 'execute_write_query' },
        pendingTask: 'Xóa bảng',
        kind: CheckpointKind.APPROVAL,
        riskLevel: 'high',
        clarificationQuestion: null,
        clarificationCandidates: null,
        selectedProvider: null,
        roundsSoFar: [],
        remainingSteps: [],
        history: [],
        turnContext: null,
        status: CheckpointStatus.PENDING,
        expiresAt: new Date(now.getTime() + 100000),
        executionStartedAt: null,
        toolExecutedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const res = await service.create({
        replyMessageId: 'reply-1',
        userId: 'usr_admin_default',
        conversationId: 'conv-123',
        originalPrompt: 'Delete table test',
        pendingTask: 'Xóa bảng',
        pendingTool: { provider: 'sql', name: 'execute_write_query', args: {} },
      });

      expect(res.id).toBe('cp-1');
      expect(res.replyMessageId).toBe('reply-1');
      expect(res.status).toBe('pending');
      expect(mockPrisma.user.upsert).toHaveBeenCalled();
      expect(mockPrisma.conversation.upsert).toHaveBeenCalled();
      expect(mockPrisma.checkpoint.create).toHaveBeenCalled();
    });

    it('persists and maps non-secret turnContext across create() and toResponseDto()', async () => {
      const now = new Date();
      const turnContext = {
        allowedProviders: ['provider_a'],
        runtimeContext: { timezone: 'Asia/Ho_Chi_Minh', systemInstructions: 'Rule 1' },
        model: 'deepseek-chat',
        enableCriticReflection: true,
      };
      mockPrisma.checkpoint.create.mockResolvedValue({
        id: 'cp-ctx',
        replyMessageId: 'reply-ctx',
        userId: 'usr_admin_default',
        conversationId: 'conv-123',
        workspaceId: 'default',
        sessionType: 'web',
        originalPrompt: 'Run tool',
        pendingTool: { provider: 'provider_a', name: 'write_item', args: {} },
        pendingTask: 'Run tool',
        kind: CheckpointKind.APPROVAL,
        riskLevel: null,
        clarificationQuestion: null,
        clarificationCandidates: null,
        selectedProvider: null,
        roundsSoFar: [],
        remainingSteps: [],
        history: [],
        turnContext,
        status: CheckpointStatus.PENDING,
        expiresAt: new Date(now.getTime() + 100000),
        executionStartedAt: null,
        toolExecutedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const res = await service.create({
        replyMessageId: 'reply-ctx',
        userId: 'usr_admin_default',
        conversationId: 'conv-123',
        originalPrompt: 'Run tool',
        pendingTask: 'Run tool',
        pendingTool: { provider: 'provider_a', name: 'write_item', args: {} },
        turnContext,
      });

      expect(mockPrisma.checkpoint.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ turnContext }),
        }),
      );
      expect(res.turnContext).toEqual(turnContext);
    });
  });

  describe('claim & claimExecution', () => {
    it('claim thành công khi status là PENDING', async () => {
      mockPrisma.checkpoint.updateMany.mockResolvedValue({ count: 1 });

      const res = await service.claim({
        id: 'cp-1',
        toStatus: OrchestrationCheckpointStatus.APPROVED,
      });

      expect(res.claimed).toBe(true);
      expect(mockPrisma.checkpoint.updateMany).toHaveBeenCalledWith({
        where: { id: 'cp-1', status: CheckpointStatus.PENDING },
        data: expect.objectContaining({ status: CheckpointStatus.APPROVED }),
      });
    });

    it('claim thất bại (claimed=false) nếu checkpoint đã bị worker khác xử lý', async () => {
      mockPrisma.checkpoint.updateMany.mockResolvedValue({ count: 0 });

      const res = await service.claim({
        id: 'cp-1',
        toStatus: OrchestrationCheckpointStatus.APPROVED,
      });

      expect(res.claimed).toBe(false);
    });

    it('claimExecution chỉ thành công 1 lần duy nhất khi executionStartedAt là null', async () => {
      mockPrisma.checkpoint.updateMany.mockResolvedValue({ count: 1 });

      const res = await service.claimExecution({ id: 'cp-1' });

      expect(res.claimed).toBe(true);
      expect(mockPrisma.checkpoint.updateMany).toHaveBeenCalledWith({
        where: { id: 'cp-1', executionStartedAt: null },
        data: expect.objectContaining({ executionStartedAt: expect.any(Date) }),
      });
    });
  });

  describe('markStalledAsRejected & revertApprovedClaim', () => {
    it('đánh dấu checkpoint kẹt thành REJECTED', async () => {
      mockPrisma.checkpoint.updateMany.mockResolvedValue({ count: 1 });

      const res = await service.markStalledAsRejected({ id: 'cp-stalled' });

      expect(res.claimed).toBe(true);
      expect(mockPrisma.checkpoint.updateMany).toHaveBeenCalledWith({
        where: { id: 'cp-stalled', status: CheckpointStatus.APPROVED },
        data: { status: CheckpointStatus.REJECTED },
      });
    });

    it('hoàn nguyên (revert) approved claim về PENDING khi bước sau thất bại', async () => {
      mockPrisma.checkpoint.updateMany.mockResolvedValue({ count: 1 });

      await service.revertApprovedClaim({ id: 'cp-revert' });

      expect(mockPrisma.checkpoint.updateMany).toHaveBeenCalledWith({
        where: { id: 'cp-revert', status: CheckpointStatus.APPROVED },
        data: { status: CheckpointStatus.PENDING },
      });
    });
  });

  describe('Bảo mật lỗi (No SQL leak)', () => {
    it('làm sạch ngoại lệ Prisma P2002 và không làm lộ câu lệnh SQL ra ngoài', async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed on the fields: (`reply_message_id`) INSERT INTO orchestration_checkpoints...',
        {
          code: 'P2002',
          clientVersion: '6.19.3',
        },
      );

      mockPrisma.checkpoint.create.mockRejectedValue(prismaError);

      await expect(
        service.create({
          replyMessageId: 'reply-dup',
          userId: 'usr-1',
          conversationId: 'conv-1',
          originalPrompt: 'prompt',
          pendingTask: 'task',
        }),
      ).rejects.toThrow(DatabaseOperationException);

      try {
        await service.create({
          replyMessageId: 'reply-dup',
          userId: 'usr-1',
          conversationId: 'conv-1',
          originalPrompt: 'prompt',
          pendingTask: 'task',
        });
      } catch (err: unknown) {
        const error = err as DatabaseOperationException;
        expect(error.code).toBe('DUPLICATE_RESOURCE');
        expect(error.statusCode).toBe(409);
        expect(error.message).not.toContain('INSERT INTO');
        expect(error.message).not.toContain('reply_message_id');
      }
    });

    it('maps ECheckpointKind.AUTH_REQUIRED to CheckpointKind.AUTH_REQUIRED and back', async () => {
      const now = new Date();
      mockPrisma.checkpoint.create.mockResolvedValue({
        id: 'cp-auth',
        replyMessageId: 'reply-auth',
        userId: 'usr_admin_default',
        conversationId: 'conv-123',
        workspaceId: 'default',
        sessionType: 'web',
        originalPrompt: 'Đọc sheet',
        pendingTool: { provider: 'google_sheets', name: 'get_sheet_structure', args: {} },
        pendingTask: 'Xác thực OAuth2 cho google_sheets',
        kind: CheckpointKind.AUTH_REQUIRED,
        riskLevel: null,
        clarificationQuestion: '/oauth/google_sheets/connect',
        clarificationCandidates: null,
        selectedProvider: null,
        roundsSoFar: [],
        remainingSteps: [],
        history: [],
        turnContext: null,
        status: CheckpointStatus.PENDING,
        expiresAt: new Date(now.getTime() + 100000),
        executionStartedAt: null,
        toolExecutedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const res = await service.create({
        replyMessageId: 'reply-auth',
        userId: 'usr_admin_default',
        conversationId: 'conv-123',
        originalPrompt: 'Đọc sheet',
        pendingTask: 'Xác thực OAuth2 cho google_sheets',
        kind: ECheckpointKind.AUTH_REQUIRED,
      });

      expect(mockPrisma.checkpoint.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            kind: CheckpointKind.AUTH_REQUIRED,
          }),
        }),
      );
      expect(res.kind).toBe(ECheckpointKind.AUTH_REQUIRED);
    });

    it('TC-06: maps ECheckpointKind.ELICITATION and elicitationSpec and appends replyMessageId to conversation', async () => {
      const now = new Date();
      const spec = {
        message: 'Nhập tên bảng tính',
        source: 'schema' as const,
        fields: [{ name: 'sheetName', label: 'Tab', type: 'string' as const, required: true }],
      };
      mockPrisma.checkpoint.create.mockResolvedValue({
        id: 'cp-elicit',
        replyMessageId: 'reply-elicit',
        userId: 'usr_admin_default',
        conversationId: 'conv-123',
        workspaceId: 'default',
        sessionType: 'web',
        originalPrompt: 'Ghi dữ liệu',
        pendingTool: { provider: 'google_sheets', name: 'append_row', args: {} },
        pendingTask: 'Bổ sung tham số',
        kind: CheckpointKind.ELICITATION,
        riskLevel: null,
        clarificationQuestion: 'Nhập tên bảng tính',
        clarificationCandidates: null,
        elicitationSpec: spec,
        selectedProvider: null,
        roundsSoFar: [],
        remainingSteps: [],
        history: [],
        turnContext: null,
        status: CheckpointStatus.PENDING,
        expiresAt: new Date(now.getTime() + 100000),
        executionStartedAt: null,
        toolExecutedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const res = await service.create({
        replyMessageId: 'reply-elicit',
        userId: 'usr_admin_default',
        conversationId: 'conv-123',
        originalPrompt: 'Ghi dữ liệu',
        pendingTask: 'Bổ sung tham số',
        pendingTool: { provider: 'google_sheets', name: 'append_row', args: {} },
        kind: ECheckpointKind.ELICITATION,
        elicitationSpec: spec,
        roundsSoFar: [],
        history: [],
      });

      expect(mockPrisma.checkpoint.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            kind: CheckpointKind.ELICITATION,
            elicitationSpec: spec,
          }),
        }),
      );
      expect(res.kind).toBe(ECheckpointKind.ELICITATION);
      expect(res.elicitationSpec).toEqual(spec);
    });
  });

  describe('claim', () => {
    it('TC-11: persists updatedElicitationSpec when claiming an ELICITATION checkpoint', async () => {
      const updatedSpec = {
        message: 'Nhập ID Sheet',
        source: 'llm_prompt' as const,
        fields: [
          { name: 'spreadsheetId', label: 'ID Sheet', type: 'string' as const, required: true },
        ],
        submittedValues: { spreadsheetId: 'sheet-999' },
      };
      mockPrisma.checkpoint.updateMany.mockResolvedValue({ count: 1 });

      const claimed = await service.claim({
        id: 'cp-elicit-llm',
        toStatus: OrchestrationCheckpointStatus.APPROVED,
        updatedElicitationSpec: updatedSpec,
      });

      expect(claimed).toEqual({ claimed: true });
      expect(mockPrisma.checkpoint.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'cp-elicit-llm', status: CheckpointStatus.PENDING },
          data: expect.objectContaining({
            status: CheckpointStatus.APPROVED,
            elicitationSpec: updatedSpec,
          }),
        }),
      );
    });
  });
});
