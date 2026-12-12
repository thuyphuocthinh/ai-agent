import { Test, TestingModule } from '@nestjs/testing';
import { IProcessAiTriggerJobData } from '@agent/core/infrastructure/queue';
import { ECheckpointKind, ECheckpointRiskLevel } from '@agent/core/constants';
import { CheckpointPauseService } from './checkpoint-pause.service';
import { MessageClientService } from '../streaming/message-client.service';
import { CheckpointService } from './checkpoint.service';
import { TOOL_PROVIDER } from '../../contracts';
import { ApprovalRequiredDelegateResult } from '../../contracts/engine/orchestration-answer.types';

// checkpoint-pause.service.ts import @agent/core/common ở module scope (extractTextFromMcpResult)
// — mock thẳng barrel để tránh kéo theo "nanoid" (ESM-only) mà jest không transform được.
jest.mock('@agent/core/common', () => ({ extractTextFromMcpResult: jest.fn() }));
import { extractTextFromMcpResult } from '@agent/core/common';

describe('CheckpointPauseService', () => {
  let service: CheckpointPauseService;

  const mockMessageClient = {
    createMessage: jest.fn(),
    updateMessage: jest.fn(),
  };
  const mockCheckpoint = { create: jest.fn() };
  const mockMcpClient = { callTool: jest.fn() };

  const data: IProcessAiTriggerJobData = {
    userId: 'user-1',
    channelId: 'channel-1',
    workspaceId: 'workspace-1',
    messageId: 'trigger-msg-1',
    botUserId: 'bot-1',
    channelType: 'direct',
  };
  const originalPrompt = 'cập nhật status đơn OrderId=1 thành Completed';

  beforeEach(async () => {
    mockMessageClient.createMessage.mockResolvedValue({ id: 'approval-msg-1' });
    mockMessageClient.updateMessage.mockResolvedValue(undefined);
    mockCheckpoint.create.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CheckpointPauseService,
        { provide: MessageClientService, useValue: mockMessageClient },
        { provide: CheckpointService, useValue: mockCheckpoint },
        { provide: TOOL_PROVIDER, useValue: mockMcpClient },
      ],
    }).compile();

    service = module.get<CheckpointPauseService>(CheckpointPauseService);
  });

  afterEach(() => jest.clearAllMocks());

  const buildApprovalNeeded = (
    overrides: Partial<ApprovalRequiredDelegateResult['approvalRequired']> = {},
    task = 'cập nhật status đơn OrderId=1',
    toolCalls: ApprovalRequiredDelegateResult['toolCalls'] = [],
  ): ApprovalRequiredDelegateResult => ({
    approvalRequired: {
      provider: 'sql_server',
      name: 'execute_write_query',
      args: { query: "UPDATE Orders SET Status='Completed' WHERE OrderId=1" },
      ...overrides,
    },
    task,
    toolCalls,
  });

  describe('pauseForApproval', () => {
    it('creates a NEW approval_request message, saves a checkpoint with the rounds/history passed in, and returns a pause answer', async () => {
      const approvalNeeded = buildApprovalNeeded();

      const result = await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockMessageClient.createMessage).toHaveBeenCalledWith({
        channelId: data.channelId,
        senderId: data.botUserId,
        content: {
          type: 'approval_request',
          tool: approvalNeeded.approvalRequired,
          status: 'pending',
          // mcpClient.callTool không mock ở test này -> không đếm được -> fallback hiện raw args
          preview: expect.stringContaining(
            'Sẽ gọi "sql_server.execute_write_query" với tham số:',
          ),
          friendlySummary: expect.stringContaining('Cập nhật dữ liệu bảng "Orders"'),
          triggerUserId: data.userId,
        },
      });
      expect(mockCheckpoint.create).toHaveBeenCalledWith({
        replyMessageId: 'approval-msg-1',
        userId: data.userId,
        botUserId: data.botUserId,
        channelId: data.channelId,
        workspaceId: data.workspaceId,
        channelType: data.channelType,
        originalPrompt,
        pendingTool: approvalNeeded.approvalRequired,
        pendingTask: approvalNeeded.task,
        roundsSoFar: [],
        toolCalls: [],
        remainingSteps: undefined,
        history: [],
        riskLevel: null,
        engineMode: undefined,
      });
      expect(result).toEqual({
        content: '',
        toolCalls: undefined,
      });
    });

    it('persists non-secret turnContext and never persists transient authHeader into checkpoint', async () => {
      const approvalNeeded = buildApprovalNeeded();
      const dataWithAuthAndContext: IProcessAiTriggerJobData = {
        ...data,
        authHeader: 'Bearer super-secret-delegation-jwt',
        allowedProviders: ['provider_a', 'provider_b'],
        runtimeContext: {
          timezone: 'Asia/Ho_Chi_Minh',
          locale: 'vi-VN',
          systemInstructions: 'Format currency cleanly',
        },
        model: 'deepseek-chat',
        enableCriticReflection: true,
      };

      await service.pauseForApproval(
        dataWithAuthAndContext,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockCheckpoint.create).toHaveBeenCalledWith(
        expect.objectContaining({
          turnContext: {
            allowedProviders: ['provider_a', 'provider_b'],
            runtimeContext: {
              timezone: 'Asia/Ho_Chi_Minh',
              locale: 'vi-VN',
              systemInstructions: 'Format currency cleanly',
            },
            model: 'deepseek-chat',
            enableCriticReflection: true,
          },
        }),
      );
      const savedDto = mockCheckpoint.create.mock.calls[0][0] as Record<string, unknown>;
      expect(JSON.stringify(savedDto)).not.toContain('super-secret-delegation-jwt');
      expect(savedDto).not.toHaveProperty('authHeader');
    });

    it('persists the rounds/history/toolCalls passed in as-is (chained checkpoint case)', async () => {
      const approvalNeeded = buildApprovalNeeded();
      const roundsSoFar = [
        { agent: 'sql_server', task: 'tìm đơn', result: 'Đơn Pending' },
      ];
      const history = [{ role: 'user' as const, text: 'hi' }];
      const priorToolCalls = [
        { tool: 'sql_server.get_database_schema', status: 'success' as const },
      ];

      await service.pauseForApproval(
        data,
        originalPrompt,
        roundsSoFar,
        priorToolCalls,
        history,
        approvalNeeded,
      );

      expect(mockCheckpoint.create).toHaveBeenCalledWith(
        expect.objectContaining({ roundsSoFar, history }),
      );
    });

    it('attaches ONLY the awaiting pending tool (never duplicating prior toolCalls already saved on the turn reply)', async () => {
      const priorToolCalls = [
        { tool: 'sql_server.get_database_schema', status: 'success' as const },
      ];
      const approvalNeeded = buildApprovalNeeded({}, undefined, priorToolCalls);

      const result = await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        priorToolCalls,
        [],
        approvalNeeded,
      );

      const approvalContent =
        mockMessageClient.createMessage.mock.calls[0][0].content;
      expect(mockMessageClient.updateMessage).toHaveBeenCalledWith({
        id: 'approval-msg-1',
        userId: data.botUserId,
        channelId: data.channelId,
        content: approvalContent,
        toolCalls: [
          {
            tool: 'sql_server.execute_write_query',
            status: 'awaiting_approval',
          },
        ],
      });
      expect(result.toolCalls).toEqual(priorToolCalls);
    });

    it('does NOT block the approval flow when attaching the toolCalls trace itself fails (cosmetic only)', async () => {
      mockMessageClient.updateMessage.mockRejectedValueOnce(
        new Error('message service unreachable'),
      );
      const approvalNeeded = buildApprovalNeeded();

      await expect(
        service.pauseForApproval(
          data,
          originalPrompt,
          [],
          [],
          [],
          approvalNeeded,
        ),
      ).resolves.toBeDefined();
      expect(mockCheckpoint.create).toHaveBeenCalled();
    });

    it('edits the orphaned approval message and rethrows when checkpoint.create() fails AFTER the message was already created', async () => {
      mockCheckpoint.create.mockRejectedValue(
        new Error('connect ECONNREFUSED'),
      );
      const approvalNeeded = buildApprovalNeeded();

      await expect(
        service.pauseForApproval(
          data,
          originalPrompt,
          [],
          [],
          [],
          approvalNeeded,
        ),
      ).rejects.toThrow('connect ECONNREFUSED');

      expect(mockMessageClient.updateMessage).toHaveBeenCalledWith({
        id: 'approval-msg-1',
        userId: data.botUserId,
        content: '⚠️ Không thể tạo yêu cầu duyệt, vui lòng hỏi lại.',
      });
    });
  });

  describe('buildRiskPreview (Giai đoạn 3 — HITL, Step 6)', () => {
    const getPreview = () =>
      (
        mockMessageClient.createMessage.mock.calls[0][0].content as {
          preview: string;
        }
      ).preview;
    const getRiskLevel = () => mockCheckpoint.create.mock.calls[0][0].riskLevel;

    it('runs a read-only COUNT derived from the WHERE clause and embeds the row estimate', async () => {
      mockMcpClient.callTool.mockResolvedValue({
        content: [{ type: 'text', text: '[{"affectedRows":12}]' }],
      });
      (extractTextFromMcpResult as jest.Mock).mockReturnValue(
        '[{"affectedRows":12}]',
      );
      const approvalNeeded = buildApprovalNeeded({
        args: { query: "UPDATE Orders SET Status='Completed' WHERE OrderId=1" },
      });

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockMcpClient.callTool).toHaveBeenCalledWith({
        provider: 'sql_server',
        name: 'execute_read_only_query',
        args: {
          query: 'SELECT COUNT(*) AS affectedRows FROM Orders WHERE OrderId=1',
        },
        ownerId: data.userId,
        workspaceId: data.workspaceId,
      });
      expect(getPreview()).toBe('Sẽ ảnh hưởng ~12 dòng.');
      expect(getRiskLevel()).toBe(ECheckpointRiskLevel.MEDIUM);
    });

    it('warns about the whole table when DELETE has no WHERE clause, but still counts it for real', async () => {
      mockMcpClient.callTool.mockResolvedValue({
        content: [{ type: 'text', text: '[{"affectedRows":9999}]' }],
      });
      (extractTextFromMcpResult as jest.Mock).mockReturnValue(
        '[{"affectedRows":9999}]',
      );
      const approvalNeeded = buildApprovalNeeded({
        args: { query: 'DELETE FROM Orders' },
      });

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockMcpClient.callTool).toHaveBeenCalledWith(
        expect.objectContaining({
          args: { query: 'SELECT COUNT(*) AS affectedRows FROM Orders' },
        }),
      );
      expect(getPreview()).toContain('KHÔNG có mệnh đề WHERE');
      expect(getPreview()).toContain('9999');
      expect(getRiskLevel()).toBe(ECheckpointRiskLevel.MEDIUM);
    });

    it('falls back to a generic preview showing the raw args for execute_stored_procedure (cannot estimate an arbitrary SP), without running a COUNT query', async () => {
      const approvalNeeded = buildApprovalNeeded({
        name: 'execute_stored_procedure',
        args: { query: "EXEC sp_x @a='1'" },
      });

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockMcpClient.callTool).not.toHaveBeenCalled();
      expect(getPreview()).toContain(
        'Sẽ gọi "sql_server.execute_stored_procedure" với tham số:',
      );
      expect(getPreview()).toContain('sp_x');
      expect(getRiskLevel()).toBeNull();
    });

    it('falls back to a generic preview showing the raw args for other domains (VD github.create_issue), without running a COUNT query', async () => {
      const approvalNeeded: ApprovalRequiredDelegateResult = {
        approvalRequired: {
          provider: 'github',
          name: 'create_issue',
          args: { title: 'Bug' },
        },
        task: 'task',
        toolCalls: [],
      };

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockMcpClient.callTool).not.toHaveBeenCalled();
      expect(getPreview()).toContain(
        'Sẽ gọi "github.create_issue" với tham số:',
      );
      expect(getPreview()).toContain('Bug');
      expect(getPreview()).toContain(
        'Không ước lượng được mức độ ảnh hưởng cụ thể — kiểm tra kỹ tham số trên trước khi duyệt.',
      );
      expect(getRiskLevel()).toBeNull();
    });

    it('falls back to a generic args preview if the COUNT query itself fails, instead of blocking the approval flow', async () => {
      mockMcpClient.callTool.mockRejectedValue(
        new Error('connect ECONNREFUSED'),
      );
      const approvalNeeded = buildApprovalNeeded({
        args: { query: 'DELETE FROM Orders WHERE OrderId=1' },
      });

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(getPreview()).toContain(
        'Sẽ gọi "sql_server.execute_write_query" với tham số:',
      );
      expect(getRiskLevel()).toBeNull();
    });

    // mục 15 — trước đây INSERT rơi về fallback chung ("không ước lượng
    // được"). Giờ đếm TRỰC TIẾP số tuple trong VALUES, không cần hỏi DB.
    // Trong luồng thật INSERT tự chạy ở Risk Gate (react-loop-run.ts), không
    // bao giờ tới đây — test này giữ cho case pendingTool bị sửa tay qua
    // edit_and_approve.
    it('accuracy_problem.md mục 15 — counts INSERT VALUES tuples DIRECTLY, no COUNT query needed', async () => {
      const approvalNeeded = buildApprovalNeeded({
        args: {
          query:
            "INSERT INTO Orders (Status) VALUES ('Pending'), ('Shipped'), ('Done')",
        },
      });

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockMcpClient.callTool).not.toHaveBeenCalled();
      expect(getPreview()).toBe('Sẽ thêm ~3 dòng mới vào bảng "Orders".');
      expect(getRiskLevel()).toBe(ECheckpointRiskLevel.MEDIUM);
    });

    it('accuracy_problem.md mục 15 — INSERT tuple counting respects nested parens (VD hàm NOW() lồng trong 1 tuple), không đếm nhầm', async () => {
      const approvalNeeded = buildApprovalNeeded({
        args: {
          query:
            "INSERT INTO Orders (Status, CreatedAt) VALUES ('Pending', NOW())",
        },
      });

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(getPreview()).toBe('Sẽ thêm ~1 dòng mới vào bảng "Orders".');
      expect(getRiskLevel()).toBe(ECheckpointRiskLevel.MEDIUM);
    });

    it('previews INSERT ... SELECT TOP N using its static upper bound', async () => {
      const approvalNeeded = buildApprovalNeeded({
        args: {
          query:
            "INSERT INTO Products (Name) SELECT TOP 50 CONCAT('Product ', NEWID()) FROM master..spt_values",
        },
      });

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockMcpClient.callTool).not.toHaveBeenCalled();
      expect(getPreview()).toBe(
        'Sẽ thêm tối đa ~50 dòng mới vào bảng "Products".',
      );
      expect(getRiskLevel()).toBe(ECheckpointRiskLevel.MEDIUM);
    });

    it('accuracy_problem.md mục 15 — UPDATE với table alias (cú pháp SQL bình thường mà regex gốc bỏ sót) vẫn ước lượng được', async () => {
      mockMcpClient.callTool.mockResolvedValue({
        content: [{ type: 'text', text: '[{"affectedRows":5}]' }],
      });
      (extractTextFromMcpResult as jest.Mock).mockReturnValue(
        '[{"affectedRows":5}]',
      );
      const approvalNeeded = buildApprovalNeeded({
        args: {
          query: "UPDATE Orders o SET o.Status='Completed' WHERE o.OrderId=1",
        },
      });

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockMcpClient.callTool).toHaveBeenCalledWith(
        expect.objectContaining({
          args: {
            query:
              'SELECT COUNT(*) AS affectedRows FROM Orders WHERE o.OrderId=1',
          },
        }),
      );
      expect(getPreview()).toBe('Sẽ ảnh hưởng ~5 dòng.');
      expect(getRiskLevel()).toBe(ECheckpointRiskLevel.MEDIUM);
    });

    it('accuracy_problem.md mục 15 — TRUNCATE TABLE cảnh báo THẲNG, không cần đếm gì (huỷ CẢ bảng)', async () => {
      const approvalNeeded = buildApprovalNeeded({
        args: { query: 'TRUNCATE TABLE Orders' },
      });

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockMcpClient.callTool).not.toHaveBeenCalled();
      expect(getPreview()).toBe(
        '⚠️ Sẽ XOÁ TOÀN BỘ DỮ LIỆU bảng "Orders" (TRUNCATE — KHÔNG THỂ khôi phục).',
      );
      expect(getRiskLevel()).toBe(ECheckpointRiskLevel.HIGH);
    });

    it('accuracy_problem.md mục 15 — DROP TABLE cảnh báo THẲNG, không cần đếm gì', async () => {
      const approvalNeeded = buildApprovalNeeded({
        args: { query: 'DROP TABLE Orders' },
      });

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockMcpClient.callTool).not.toHaveBeenCalled();
      expect(getPreview()).toBe(
        '⚠️ Sẽ XOÁ HẲN bảng "Orders" (DROP — KHÔNG THỂ khôi phục).',
      );
      expect(getRiskLevel()).toBe(ECheckpointRiskLevel.HIGH);
    });

    it('accuracy_problem.md mục 15 — nhiều câu lệnh gộp (2 statement) từ chối ước lượng, rơi về fallback AN TOÀN thay vì đoán sai', async () => {
      const approvalNeeded = buildApprovalNeeded({
        args: {
          query: "UPDATE Orders SET Status='x'; DELETE FROM Users WHERE Id=1;",
        },
      });

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockMcpClient.callTool).not.toHaveBeenCalled();
      expect(getPreview()).toContain(
        'Sẽ gọi "sql_server.execute_write_query" với tham số:',
      );
      expect(getPreview()).toContain(
        'Không ước lượng được mức độ ảnh hưởng cụ thể — kiểm tra kỹ tham số trên trước khi duyệt.',
      );
      expect(getRiskLevel()).toBeNull();
    });

    it('accuracy_problem.md mục 15 — INSERT ... SELECT (không có VALUES) vẫn CỐ Ý falls back — chưa hỗ trợ, an toàn vì vẫn bắt buộc duyệt tay', async () => {
      const approvalNeeded = buildApprovalNeeded({
        args: {
          query: 'INSERT INTO Orders (Status) SELECT Status FROM OldOrders',
        },
      });

      await service.pauseForApproval(
        data,
        originalPrompt,
        [],
        [],
        [],
        approvalNeeded,
      );

      expect(mockMcpClient.callTool).not.toHaveBeenCalled();
      expect(getPreview()).toContain(
        'Không ước lượng được mức độ ảnh hưởng cụ thể — kiểm tra kỹ tham số trên trước khi duyệt.',
      );
      expect(getRiskLevel()).toBeNull();
    });
  });

  describe('pauseForClarification (accuracy_problem.md mục 1)', () => {
    const candidates = [
      { provider: 'google_docs', label: 'Google Docs', description: 'desc' },
      { provider: 'notion', label: 'Notion', description: 'desc' },
    ];

    it('creates a NEW clarification_request message (not approval_request), saves a checkpoint with kind="clarification" and no pendingTool, and returns a pause answer', async () => {
      const remainingSteps = [
        { agent: 'sql_server', task: 'ghi log vào bảng logs' },
      ];
      const result = await service.pauseForClarification(
        data,
        originalPrompt,
        [],
        [],
        [],
        'lưu thông tin này lại',
        candidates,
        remainingSteps,
      );

      expect(mockMessageClient.createMessage).toHaveBeenCalledWith({
        channelId: data.channelId,
        senderId: data.botUserId,
        content: {
          type: 'clarification_request',
          question: expect.stringContaining('"Google Docs" hay "Notion"'),
          candidates: [
            { provider: 'google_docs', label: 'Google Docs' },
            { provider: 'notion', label: 'Notion' },
          ],
          status: 'pending',
          triggerUserId: data.userId,
        },
      });
      expect(mockCheckpoint.create).toHaveBeenCalledWith({
        replyMessageId: 'approval-msg-1',
        userId: data.userId,
        botUserId: data.botUserId,
        channelId: data.channelId,
        workspaceId: data.workspaceId,
        channelType: data.channelType,
        originalPrompt,
        pendingTool: null,
        pendingTask: 'lưu thông tin này lại',
        roundsSoFar: [],
        toolCalls: [],
        remainingSteps,
        history: [],
        kind: ECheckpointKind.CLARIFICATION,
        clarificationQuestion: expect.stringContaining(
          '"Google Docs" hay "Notion"',
        ),
        clarificationCandidates: [
          { provider: 'google_docs', label: 'Google Docs' },
          { provider: 'notion', label: 'Notion' },
        ],
        engineMode: undefined,
      });
      expect(result).toEqual({
        content: '',
        toolCalls: undefined,
      });
    });

    it('persists non-secret turnContext and excludes authHeader on clarification checkpoint too', async () => {
      const dataWithAuthAndContext: IProcessAiTriggerJobData = {
        ...data,
        authHeader: 'Bearer super-secret-clarify-jwt',
        allowedProviders: ['notion', 'google_docs'],
        runtimeContext: { systemInstructions: 'Clarify concisely' },
      };

      await service.pauseForClarification(
        dataWithAuthAndContext,
        originalPrompt,
        [],
        [],
        [],
        'lưu thông tin này lại',
        candidates,
        [],
      );

      expect(mockCheckpoint.create).toHaveBeenCalledWith(
        expect.objectContaining({
          turnContext: {
            allowedProviders: ['notion', 'google_docs'],
            runtimeContext: { systemInstructions: 'Clarify concisely' },
          },
        }),
      );
      const savedDto = mockCheckpoint.create.mock.calls[0][0] as Record<string, unknown>;
      expect(savedDto).not.toHaveProperty('authHeader');
    });

    it('persists the rounds/history passed in as-is', async () => {
      const roundsSoFar = [
        { agent: 'sql_server', task: 'tìm đơn', result: 'Đơn Pending' },
      ];
      const history = [{ role: 'user' as const, text: 'hi' }];

      await service.pauseForClarification(
        data,
        originalPrompt,
        roundsSoFar,
        [],
        history,
        'lưu thông tin này lại',
        candidates,
        [],
      );

      expect(mockCheckpoint.create).toHaveBeenCalledWith(
        expect.objectContaining({ roundsSoFar, history }),
      );
    });

    it('edits the orphaned message and rethrows when checkpoint.create() fails AFTER the message was already created', async () => {
      mockCheckpoint.create.mockRejectedValue(
        new Error('connect ECONNREFUSED'),
      );

      await expect(
        service.pauseForClarification(
          data,
          originalPrompt,
          [],
          [],
          [],
          'lưu thông tin này lại',
          candidates,
          [],
        ),
      ).rejects.toThrow('connect ECONNREFUSED');

      expect(mockMessageClient.updateMessage).toHaveBeenCalledWith({
        id: 'approval-msg-1',
        userId: data.botUserId,
        content: '⚠️ Không thể tạo yêu cầu làm rõ, vui lòng hỏi lại.',
      });
    });
  });

  describe('pauseForAuth', () => {
    it('creates an auth_required_request message with fallback OAuth URL and persists AUTH_REQUIRED checkpoint', async () => {
      const result = await service.pauseForAuth(
        data,
        'Đọc sheet doanh thu',
        [],
        [],
        [],
        {
          provider: 'google_sheets',
          toolName: 'get_sheet_structure',
          args: { spreadsheetId: 'sheet-1' },
          missingScopes: ['https://www.googleapis.com/auth/spreadsheets'],
        },
        [],
      );

      expect(mockMessageClient.createMessage).toHaveBeenCalledWith({
        channelId: data.channelId,
        senderId: data.botUserId,
        content: expect.objectContaining({
          type: 'auth_required_request',
          provider: 'google_sheets',
          authUrl: '/oauth/google_sheets/connect?userId=user-1',
          missingScopes: ['https://www.googleapis.com/auth/spreadsheets'],
          status: 'pending',
        }),
      });
      expect(mockCheckpoint.create).toHaveBeenCalledWith(
        expect.objectContaining({
          replyMessageId: 'approval-msg-1',
          kind: ECheckpointKind.AUTH_REQUIRED,
          pendingTool: {
            provider: 'google_sheets',
            name: 'get_sheet_structure',
            args: { spreadsheetId: 'sheet-1' },
          },
        }),
      );
      expect(result.content).toBe('');
    });
  });

  describe('pauseForElicitation (TC-06)', () => {
    it('creates elicitation_request message and persists ELICITATION checkpoint with elicitationSpec', async () => {
      const spec = {
        message: 'Vui lòng cung cấp tên sheet',
        source: 'schema' as const,
        fields: [{ name: 'sheetName', label: 'Tên sheet', type: 'string' as const, required: true }],
      };

      const result = await service.pauseForElicitation(
        data,
        originalPrompt,
        [],
        [],
        [],
        {
          provider: 'google_sheets',
          toolName: 'append_row',
          args: { spreadsheetId: 's1' },
          spec,
        },
        [],
      );

      expect(mockMessageClient.createMessage).toHaveBeenCalledWith({
        channelId: data.channelId,
        senderId: data.botUserId,
        content: expect.objectContaining({
          type: 'elicitation_request',
          kind: ECheckpointKind.ELICITATION,
          elicitationSpec: spec,
          status: 'pending',
        }),
      });
      expect(mockCheckpoint.create).toHaveBeenCalledWith(
        expect.objectContaining({
          replyMessageId: 'approval-msg-1',
          kind: ECheckpointKind.ELICITATION,
          elicitationSpec: spec,
        }),
      );
      expect(result.content).toBe('');
    });

    it('TC-12: stores pendingTool=null and empty tool object in message when source is llm_prompt', async () => {
      const spec = {
        message: 'Bạn muốn ghi vào bảng tính nào?',
        source: 'llm_prompt' as const,
        fields: [
          { name: 'spreadsheetId', label: 'Spreadsheet ID', type: 'string' as const, required: true },
        ],
      };

      const result = await service.pauseForElicitation(
        data,
        originalPrompt,
        [],
        [],
        [],
        { args: {}, spec },
        [],
      );

      expect(mockMessageClient.createMessage).toHaveBeenCalledWith({
        channelId: data.channelId,
        senderId: data.botUserId,
        content: expect.objectContaining({
          type: 'elicitation_request',
          kind: ECheckpointKind.ELICITATION,
          tool: {},
          elicitationSpec: spec,
        }),
      });
      expect(mockCheckpoint.create).toHaveBeenCalledWith(
        expect.objectContaining({
          replyMessageId: 'approval-msg-1',
          kind: ECheckpointKind.ELICITATION,
          pendingTool: null,
          elicitationSpec: spec,
        }),
      );
      expect(result.content).toBe('');
    });

    it('does not copy prior toolCalls onto elicitation message when source is llm_prompt (pendingTool=null)', async () => {
      const priorToolCalls = [
        { tool: 'google_sheets.get_spreadsheet_info', status: 'error' as const },
        { tool: 'google_drive.list_drive_files', status: 'success' as const },
      ];
      const spec = {
        message: 'Chọn lại file bảng tính',
        source: 'llm_prompt' as const,
        fields: [
          {
            name: 'spreadsheetId',
            label: 'File bảng tính',
            type: 'enum' as const,
            required: true,
            enumValues: ['sheet-a', 'sheet-b'],
          },
        ],
      };

      const result = await service.pauseForElicitation(
        data,
        originalPrompt,
        [],
        priorToolCalls,
        [],
        { args: {}, spec },
        [],
      );

      expect(mockMessageClient.updateMessage).not.toHaveBeenCalled();
      expect(result.toolCalls).toEqual(priorToolCalls);
    });
  });
});
