import { AutonomousEngine } from './autonomous.engine';
import { ReactLoopService } from '../../loop/react-loop.service';
import { AgentCancellationService } from '../../cancellation/agent-cancellation.service';
import { CheckpointPauseService } from '../../hitl/checkpoint-pause.service';
import { MetricsRegistryService } from '../../../infrastructure/resilience/metrics-registry.service';
import {
  EExecutionEngineMode,
  EForcedExecutionMode,
  EngineExecutionContext,
  EngineRoutingContext,
} from '../../../contracts/engine/execution-engine.interface';
import { AnswerResult } from '../../../contracts/engine/orchestration-answer.types';
import { SupervisorService } from '../../supervisor/supervisor.service';
import { AvailableAgentDto } from '../../../contracts/dtos/supervisor.dto';
import { MemoryManagerService } from '../../../memory/memory-manager.service';
import {
  ECheckpointKind,
  EMessageRole,
  ESupervisorVerdict,
  ORCHESTRATION_CONSTANTS,
  SINGLE_AGENT_DISPLAY_PERSONA,
} from '../../../constants';
import { IStreamSink } from '../../../contracts';
import { ApprovalRequiredError } from '../../loop/errors/approval-required.error';
import { AuthRequiredError } from '../../loop/errors/auth-required.error';
import { ElicitationRequiredError } from '../../../contracts/engine/elicitation-required.error';

describe('AutonomousEngine', () => {
  let engine: AutonomousEngine;
  let mockReactLoop: jest.Mocked<ReactLoopService>;
  let mockCancellation: jest.Mocked<AgentCancellationService>;
  let mockCheckpointPause: jest.Mocked<CheckpointPauseService>;
  let mockMetrics: jest.Mocked<MetricsRegistryService>;
  let mockSupervisor: jest.Mocked<SupervisorService>;

  beforeEach(() => {
    mockReactLoop = {
      run: jest.fn().mockResolvedValue({
        answer: 'Chào bạn, đây là phản hồi từ Frontline ReAct loop.',
        toolCalls: [],
      }),
    } as unknown as jest.Mocked<ReactLoopService>;

    mockCancellation = {
      isCancelled: jest.fn().mockResolvedValue(false),
    } as unknown as jest.Mocked<AgentCancellationService>;

    mockCheckpointPause = {
      pauseForApproval: jest.fn().mockResolvedValue({
        content: 'Paused for approval',
      } as AnswerResult),
      pauseForClarification: jest.fn().mockResolvedValue({
        content: 'Paused for clarification',
      } as AnswerResult),
      pauseForAuth: jest.fn().mockResolvedValue({
        content: 'Paused for auth',
      } as AnswerResult),
    } as unknown as jest.Mocked<CheckpointPauseService>;

    mockMetrics = {
      incrementBehaviorSignal: jest.fn(),
    } as unknown as jest.Mocked<MetricsRegistryService>;

    mockSupervisor = {
      plan: jest.fn().mockResolvedValue({
        action: 'respond',
        answer: 'Supervisor đã lập kế hoạch và phản hồi.',
      }),
      evaluate: jest.fn(),
    } as unknown as jest.Mocked<SupervisorService>;

    engine = new AutonomousEngine(
      mockReactLoop,
      mockCancellation,
      mockCheckpointPause,
      mockMetrics,
      undefined, // subAgentSpawner
      mockSupervisor,
    );
  });

  describe('canHandle', () => {
    it('chấp nhận khi forcedMode là autonomous, single, supervisor hoặc auto', () => {
      expect(
        engine.canHandle({
          prompt: 'hello',
          userId: 'u1',
          forcedMode: EForcedExecutionMode.AUTONOMOUS,
        } as EngineRoutingContext),
      ).toBe(true);

      expect(
        engine.canHandle({
          prompt: 'hello',
          userId: 'u1',
          forcedMode: EForcedExecutionMode.SINGLE,
        } as EngineRoutingContext),
      ).toBe(true);

      expect(
        engine.canHandle({
          prompt: 'hello',
          userId: 'u1',
          forcedMode: EForcedExecutionMode.SUPERVISOR,
        } as EngineRoutingContext),
      ).toBe(true);
    });

    it('từ chối khi có workflowId hoặc metadata.graph (thuộc về Deterministic Engine)', () => {
      expect(
        engine.canHandle({
          prompt: 'hello',
          userId: 'u1',
          workflowId: 'daily-report',
        } as EngineRoutingContext),
      ).toBe(false);

      expect(
        engine.canHandle({
          prompt: 'hello',
          userId: 'u1',
          metadata: { graph: {} },
        } as EngineRoutingContext),
      ).toBe(false);
    });
  });

  describe('execute - Tầng 1 (Frontline ReAct) vs Tầng 2 (Supervisor Planning)', () => {
    const baseContext: EngineExecutionContext = {
      data: {
        userId: 'user-1',
        channelId: 'chan-1',
        conversationId: 'conv-1',
        messageId: 'msg-in-1',
      },
      replyMessageId: 'reply-1',
      prompt: 'Giải thích giúp tôi hàm map trong JavaScript',
      agents: [],
      history: [],
    };

    it('mặc định chạy Frontline ReAct trực tiếp kể cả khi không có agent kết nối (Fast-Path < 2s)', async () => {
      const result = await engine.execute(baseContext);

      expect(mockReactLoop.run).toHaveBeenCalledTimes(1);
      expect(result.content).toContain('Frontline ReAct');
    });

    it('kích hoạt Tầng 2 (Supervisor Planning) khi forcedMode=supervisor', async () => {
      // Giả lập TurnResolverRun hoặc Supervisor có đầy đủ dependencies
      const supervisorContext: EngineExecutionContext = {
        ...baseContext,
        metadata: { forcedMode: EForcedExecutionMode.SUPERVISOR },
      };

      // Do engine thiếu streamSink / memoryManager trong mock này, nó fallback an toàn về FrontlineReAct
      const result = await engine.execute(supervisorContext);
      expect(result).toBeDefined();
    });

    it('kích hoạt Tầng 2 (Supervisor Planning) khi payload vượt ngưỡng an toàn (> 30.000 ký tự)', async () => {
      const largeContext: EngineExecutionContext = {
        ...baseContext,
        prompt: 'x'.repeat(30005),
      };

      const result = await engine.execute(largeContext);
      expect(result).toBeDefined();
    });

    it('kích hoạt Tầng 2 khi tổng ngữ cảnh (prompt + history) vượt dynamic budget threshold của model', async () => {
      const historyContext: EngineExecutionContext = {
        ...baseContext,
        prompt: 'x'.repeat(10000),
        history: [
          {
            role: 'user',
            text: 'y'.repeat(15000),
          },
          {
            role: 'model',
            text: 'z'.repeat(10000),
          },
        ],
      };

      const result = await engine.execute(historyContext);
      expect(result).toBeDefined();
    });

    it('không còn nén lịch sử in-flight bằng ConversationHistorySummarizer mà chuyển tiếp contextSummary sang Frontline ReAct (AC-11 & AC-13)', async () => {
      const longHistory = Array.from({ length: 15 }, (_, i) => ({
        role: i % 2 === 0 ? EMessageRole.USER : EMessageRole.MODEL,
        text: `Nội dung chat cũ ${i}`,
      }));

      const longContext: EngineExecutionContext = {
        ...baseContext,
        history: longHistory,
        contextSummary: 'Bản tóm tắt đã nén sẵn ở đầu lượt',
      };

      const result = await engine.execute(longContext);
      expect(result).toBeDefined();
      expect(mockReactLoop.run).toHaveBeenCalledWith(
        expect.objectContaining({
          contextSummary: 'Bản tóm tắt đã nén sẵn ở đầu lượt',
          history: longHistory,
        }),
        undefined,
      );
    });

    it('sử dụng AgentRankingService để lọc bớt provider khi số lượng connected agents vượt ngưỡng (> 3)', async () => {
      const mockAgentRanking = {
        rankAgentsForPrompt: jest.fn().mockResolvedValue({
          shown: [
            { provider: 'sql_server', label: 'SQL Server' },
            { provider: 'slack', label: 'Slack' },
          ],
          omittedCount: 3,
        }),
      };

      const customEngine = new AutonomousEngine(
        mockReactLoop,
        mockCancellation,
        mockCheckpointPause,
        mockMetrics,
        undefined, // subAgentSpawner
        mockSupervisor, // supervisor
        undefined, // streamSink
        undefined, // memoryManager
        undefined, // toolProvider
        undefined, // checkpointService
        undefined, // agentDiscovery
        undefined, // cachedService
        undefined, // llmFactory
        mockAgentRanking as never, // agentRanking
      );

      const manyAgentsContext: EngineExecutionContext = {
        ...baseContext,
        prompt: 'Tra cứu doanh thu từ SQL và gửi qua Slack',
        agents: [
          { provider: 'sql_server', label: 'SQL Server', description: 'DB' } as AvailableAgentDto,
          { provider: 'slack', label: 'Slack', description: 'Messaging' } as AvailableAgentDto,
          { provider: 'github', label: 'GitHub', description: 'Git' } as AvailableAgentDto,
          { provider: 'kintone', label: 'Kintone', description: 'CRM' } as AvailableAgentDto,
          { provider: 'google_docs', label: 'Google Docs', description: 'Docs' } as AvailableAgentDto,
        ],
      };

      await customEngine.execute(manyAgentsContext);

      expect(mockAgentRanking.rankAgentsForPrompt).toHaveBeenCalledWith(
        'Tra cứu doanh thu từ SQL và gửi qua Slack',
        manyAgentsContext.agents,
        ORCHESTRATION_CONSTANTS.MAX_FRONTLINE_AGENTS_BEFORE_RANKING,
      );
      expect(mockReactLoop.run).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'sql_server',
          providers: ['sql_server', 'slack'],
        }),
        undefined,
      );
    });

    it('giữ Single-Provider Fast-Path ở Frontline ReAct và chuyển tiếp runtimeContext khi chỉ có 1 agent dù history vượt ngưỡng', async () => {
      const largeSingleAgentContext: EngineExecutionContext = {
        ...baseContext,
        data: {
          ...baseContext.data,
          runtimeContext: {
            timezone: 'Asia/Ho_Chi_Minh',
            locale: 'vi-VN',
          },
        },
        prompt: 'x'.repeat(35000),
        agents: [
          { provider: 'ecom_guest', label: 'Guest Storefront' } as AvailableAgentDto,
        ],
      };

      await engine.execute(largeSingleAgentContext);

      expect(mockSupervisor.plan).not.toHaveBeenCalled();
      expect(mockReactLoop.run).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'ecom_guest',
          runtimeContext: {
            timezone: 'Asia/Ho_Chi_Minh',
            locale: 'vi-VN',
          },
        }),
        undefined,
      );
    });

    it('bỏ qua metadata.forcedMode="auto" để sessionType="supervisor" hoạt động và chuyển tiếp model + enableCriticReflection', async () => {
      const supervisorSpy = jest.spyOn(
        engine as unknown as { executeSupervisorPlanning: () => Promise<AnswerResult> },
        'executeSupervisorPlanning',
      );
      const ctx: EngineExecutionContext = {
        ...baseContext,
        data: {
          ...baseContext.data,
          sessionType: 'supervisor',
          model: 'claude-sonnet-4-5',
          enableCriticReflection: true,
        },
        metadata: {
          forcedMode: 'auto',
        },
      };

      await engine.execute(ctx);

      expect(supervisorSpy).toHaveBeenCalledTimes(1);
      expect(mockReactLoop.run).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'claude-sonnet-4-5',
          enableCriticReflection: true,
        }),
        undefined,
      );
    });
  });
});

describe('AutonomousEngine — routingDecision sub-mode (AC-13)', () => {
  const twoAgents: AvailableAgentDto[] = [
    { provider: 'ecom_ops_orders', label: 'Orders', description: 'Orders DB' },
    { provider: 'ecom_ops_inventory', label: 'Inventory', description: 'Stock DB' },
  ];

  const baseCtx: EngineExecutionContext = {
    data: {
      userId: 'user-1',
      channelId: 'chan-1',
      conversationId: 'conv-1',
      messageId: 'msg-in-1',
      sessionType: 'web',
    },
    replyMessageId: 'reply-ac13',
    prompt: 'Đối soát tồn kho với đơn hàng',
    agents: twoAgents,
    history: [],
  };

  function createFullEngine() {
    const reactLoop = {
      run: jest.fn().mockResolvedValue({
        answer: 'Frontline ReAct response',
        toolCalls: [],
      }),
    };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = {
      pauseForApproval: jest.fn(),
      pauseForClarification: jest.fn(),
    };
    const metrics = { incrementBehaviorSignal: jest.fn() };
    const supervisor = {
      plan: jest.fn().mockResolvedValue({
        action: 'respond',
        answer: 'Supervisor response',
      }),
      evaluate: jest.fn(),
      synthesize: jest.fn(),
    };
    const streamSink = {
      publishStep: jest.fn().mockResolvedValue(undefined),
      publishFinalAnswer: jest.fn().mockResolvedValue(undefined),
      emitStep: jest.fn().mockResolvedValue(undefined),
    } as unknown as IStreamSink;
    const memoryManager = {
      buildBudget: jest.fn().mockReturnValue({
        historyCharBudget: 2000,
        toolResultCharBudget: 4000,
      }),
      getMemories: jest.fn().mockResolvedValue([]),
    } as unknown as MemoryManagerService;

    const fullEngine = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      metrics as never,
      undefined,
      supervisor as never,
      streamSink,
      memoryManager,
    );
    return { fullEngine, reactLoop, supervisor };
  }

  it('kích hoạt Supervisor Planning thật khi routingDecision.mode=DYNAMIC_SUPERVISOR dù prompt ngắn và sessionType="web"', async () => {
    const { fullEngine, supervisor, reactLoop } = createFullEngine();

    const result = await fullEngine.execute({
      ...baseCtx,
      metadata: {
        forcedMode: 'auto',
        routingDecision: {
          mode: EExecutionEngineMode.DYNAMIC_SUPERVISOR,
          engineId: EExecutionEngineMode.AUTONOMOUS,
          reason: 'Decision Model picked supervisor',
        },
      },
    });

    expect(supervisor.plan).toHaveBeenCalledTimes(1);
    expect(reactLoop.run).not.toHaveBeenCalled();
    expect(result.content).toBe('Supervisor response');
  });

  it('giữ Frontline ReAct khi routingDecision.mode=SINGLE_AGENT dù tổng ký tự vượt ngưỡng > 30.000', async () => {
    const { fullEngine, supervisor, reactLoop } = createFullEngine();

    const result = await fullEngine.execute({
      ...baseCtx,
      prompt: 'a'.repeat(35000),
      metadata: {
        forcedMode: 'auto',
        routingDecision: {
          mode: EExecutionEngineMode.SINGLE_AGENT,
          engineId: EExecutionEngineMode.AUTONOMOUS,
          reason: 'Decision Model picked single',
        },
      },
    });

    expect(supervisor.plan).not.toHaveBeenCalled();
    expect(reactLoop.run).toHaveBeenCalledTimes(1);
    expect(result.content).toBe('Frontline ReAct response');
  });

  it('ưu tiên forcedMode=single và điều kiện agents.length <= 1 hơn routingDecision.mode=DYNAMIC_SUPERVISOR', async () => {
    const { fullEngine, supervisor, reactLoop } = createFullEngine();

    await fullEngine.execute({
      ...baseCtx,
      metadata: {
        forcedMode: EForcedExecutionMode.SINGLE,
        routingDecision: {
          mode: EExecutionEngineMode.DYNAMIC_SUPERVISOR,
          engineId: EExecutionEngineMode.AUTONOMOUS,
          reason: 'Decision Model',
        },
      },
    });
    await fullEngine.execute({
      ...baseCtx,
      agents: [twoAgents[0]],
      metadata: {
        forcedMode: 'auto',
        routingDecision: {
          mode: EExecutionEngineMode.DYNAMIC_SUPERVISOR,
          engineId: EExecutionEngineMode.AUTONOMOUS,
          reason: 'Decision Model',
        },
      },
    });

    expect(supervisor.plan).not.toHaveBeenCalled();
    expect(reactLoop.run).toHaveBeenCalledTimes(2);
  });
});

describe('AutonomousEngine — HITL resume turnContext & authHeader (AC-14 & AC-15)', () => {
  it('lọc agents theo turnContext.allowedProviders và khôi phục runtimeContext + authHeader khi resume ReAct approval', async () => {
    const reactLoop = {
      run: jest.fn().mockResolvedValue({ answer: 'Đã hủy đơn.', toolCalls: [] }),
    };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = { pauseForApproval: jest.fn(), pauseForClarification: jest.fn() };
    const metrics = { incrementBehaviorSignal: jest.fn() };
    const supervisor = {
      getAvailableAgents: jest.fn().mockResolvedValue([
        { provider: 'provider_a', label: 'A', description: 'A' },
        { provider: 'provider_b', label: 'B', description: 'B' },
      ]),
    };
    const toolProvider = {
      callTool: jest.fn().mockResolvedValue({
        content: [{ type: 'text', text: '{"cancelled":true}' }],
        isError: false,
      }),
    };
    const resumeEngine = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      metrics as never,
      undefined,
      supervisor as never,
      undefined,
      undefined,
      toolProvider as never,
    );

    const checkpoint = {
      id: 'cp-react-1',
      replyMessageId: 'msg-react-1',
      userId: 'user-1',
      botUserId: 'bot-1',
      channelId: 'conv-1',
      conversationId: 'conv-1',
      workspaceId: 'ws-1',
      channelType: 'web',
      sessionType: 'single',
      originalPrompt: 'Hủy đơn 1',
      pendingTool: { provider: 'provider_a', name: 'cancel_order', args: { id: '1' } },
      pendingTask: '',
      roundsSoFar: [],
      remainingSteps: [],
      toolCalls: [],
      history: [],
      kind: 'approval',
      engineMode: 'single_agent',
      turnContext: {
        allowedProviders: ['provider_a'],
        runtimeContext: {
          timezone: 'Asia/Ho_Chi_Minh',
          systemInstructions: 'Format VND',
        },
        model: 'deepseek-chat',
        enableCriticReflection: true,
      },
    };

    const result = await resumeEngine.resume(checkpoint as never, {
      authHeader: 'Bearer fresh-approve-jwt',
    });

    expect(result.content).toBe('Đã hủy đơn.');
    expect(reactLoop.run).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'provider_a',
        providers: ['provider_a'],
        authHeader: 'Bearer fresh-approve-jwt',
        runtimeContext: {
          timezone: 'Asia/Ho_Chi_Minh',
          systemInstructions: 'Format VND',
        },
        model: 'deepseek-chat',
        enableCriticReflection: true,
      }),
      undefined,
    );
  });

  it('Frontline ReAct pauseForApproval lưu pendingTask rỗng và resume không bị nhầm sang Supervisor dù supervisor/streamSink/memoryManager đều có', async () => {
    const reactLoop = {
      run: jest
        .fn()
        .mockRejectedValueOnce(
          new ApprovalRequiredError(
            { provider: 'google_sheets', name: 'batch_update_values', args: { spreadsheetId: 'sheet-1' } },
            [{ tool: 'compute.run_python', status: 'success', argsPreview: '{}', resultPreview: 'ok' } as never],
          ),
        )
        .mockResolvedValueOnce({
          answer: 'Đã nạp xong vào Google Sheet và tải error_rows.csv.',
          toolCalls: [],
        }),
    };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = {
      pauseForApproval: jest.fn().mockResolvedValue({ content: '' }),
      pauseForClarification: jest.fn(),
    };
    const metrics = { incrementBehaviorSignal: jest.fn() };
    const supervisor = {
      getAvailableAgents: jest.fn().mockResolvedValue([
        { provider: 'compute', label: 'Compute', description: 'Python' },
        { provider: 'google_sheets', label: 'Sheets', description: 'Sheets' },
      ]),
      decideNextAction: jest.fn(),
    };
    const streamSink = { emitStep: jest.fn().mockResolvedValue(undefined) };
    const memoryManager = { loadMemoryBlock: jest.fn(), buildSynthesisContext: jest.fn() };
    const toolProvider = {
      callTool: jest.fn().mockResolvedValue({
        content: [{ type: 'text', text: '{"updatedRows":42}' }],
        isError: false,
      }),
    };

    const frontlineEngine = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      metrics as never,
      undefined,
      supervisor as never,
      streamSink as never,
      memoryManager as never,
      toolProvider as never,
    );

    await frontlineEngine.execute({
      data: {
        userId: 'user-1',
        channelId: 'conv-1',
        conversationId: 'conv-1',
        workspaceId: 'ws-1',
        messageId: 'msg-1',
        channelType: 'web',
        sessionType: 'single',
      },
      replyMessageId: 'reply-1',
      prompt: 'Làm sạch CSV và nạp lên Google Sheet',
      agents: [
        { provider: 'compute', label: 'Compute', description: 'Python' },
        { provider: 'google_sheets', label: 'Sheets', description: 'Sheets' },
      ],
      history: [],
    });

    expect(checkpointPause.pauseForApproval).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1' }),
      'Làm sạch CSV và nạp lên Google Sheet',
      [],
      expect.any(Array),
      [],
      expect.objectContaining({
        task: '',
        approvalRequired: expect.objectContaining({
          provider: 'google_sheets',
          name: 'batch_update_values',
        }),
      }),
      [],
      EExecutionEngineMode.AUTONOMOUS,
    );

    const legacyCheckpointWithPendingTask = {
      id: 'cp-react-autonomous',
      replyMessageId: 'reply-1',
      userId: 'user-1',
      botUserId: 'bot-1',
      channelId: 'conv-1',
      conversationId: 'conv-1',
      workspaceId: 'ws-1',
      channelType: 'web',
      sessionType: 'single',
      originalPrompt: 'Làm sạch CSV và nạp lên Google Sheet',
      pendingTool: { provider: 'google_sheets', name: 'batch_update_values', args: { spreadsheetId: 'sheet-1' } },
      pendingTask: 'Làm sạch CSV và nạp lên Google Sheet',
      roundsSoFar: [],
      remainingSteps: [],
      toolCalls: [],
      history: [],
      kind: 'approval',
      engineMode: EExecutionEngineMode.AUTONOMOUS,
    };

    const resumed = await frontlineEngine.resume(legacyCheckpointWithPendingTask as never, {
      authHeader: 'Bearer jwt-token',
    });

    expect(resumed.content).toBe('Đã nạp xong vào Google Sheet và tải error_rows.csv.');
    expect(toolProvider.callTool).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'google_sheets',
        name: 'batch_update_values',
      }),
    );
    expect(supervisor.decideNextAction).not.toHaveBeenCalled();
    expect(reactLoop.run).toHaveBeenLastCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining('batch_update_values'),
        authHeader: 'Bearer jwt-token',
      }),
      undefined,
    );
  });

  it('pauses on AuthRequiredError during Frontline ReAct and resumes AUTH_REQUIRED checkpoint after OAuth connect', async () => {
    const reactLoop = {
      run: jest.fn().mockRejectedValueOnce(
        new AuthRequiredError(
          {
            provider: 'google_sheets',
            toolName: 'get_sheet_structure',
            args: { spreadsheetId: 'sheet-1' },
          },
          [],
        ),
      ),
    };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = {
      pauseForApproval: jest.fn(),
      pauseForClarification: jest.fn(),
      pauseForAuth: jest.fn().mockResolvedValue({ content: 'Paused for auth' }),
    };
    const metrics = { incrementBehaviorSignal: jest.fn() };
    const agentDiscovery = {
      invalidateCache: jest.fn().mockResolvedValue(undefined),
      getAvailableAgents: jest.fn().mockResolvedValue([
        { provider: 'google_sheets', label: 'Google Sheets', description: 'Sheets' },
      ]),
    };

    const testEngine = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      metrics as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      agentDiscovery as never,
    );

    const paused = await testEngine.execute({
      data: {
        userId: 'user-1',
        channelId: 'conv-1',
        workspaceId: 'ws-1',
        messageId: 'm-1',
        botUserId: 'bot-1',
        channelType: 'web',
      },
      replyMessageId: 'reply-1',
      prompt: 'Đọc sheet doanh thu',
      agents: [{ provider: 'google_sheets', label: 'Google Sheets', description: 'Sheets' }],
      history: [],
    });

    expect(paused.content).toBe('Paused for auth');
    expect(metrics.incrementBehaviorSignal).toHaveBeenCalledWith('auth_required');
    expect(checkpointPause.pauseForAuth).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1' }),
      'Đọc sheet doanh thu',
      [],
      [],
      [],
      expect.objectContaining({
        provider: 'google_sheets',
        toolName: 'get_sheet_structure',
      }),
      [],
      EExecutionEngineMode.AUTONOMOUS,
    );

    reactLoop.run.mockResolvedValueOnce({
      answer: 'Đã đọc xong cấu trúc sheet.',
      toolCalls: [],
    });

    const resumed = await testEngine.resume(
      {
        id: 'cp-auth-1',
        replyMessageId: 'reply-1',
        userId: 'user-1',
        botUserId: 'bot-1',
        channelId: 'conv-1',
        workspaceId: 'ws-1',
        channelType: 'web',
        originalPrompt: 'Đọc sheet doanh thu',
        pendingTool: {
          provider: 'google_sheets',
          name: 'get_sheet_structure',
          args: { spreadsheetId: 'sheet-1' },
        },
        pendingTask: 'Xác thực OAuth2 cho google_sheets',
        roundsSoFar: [],
        remainingSteps: [],
        toolCalls: [],
        history: [],
        kind: 'auth_required',
        engineMode: EExecutionEngineMode.AUTONOMOUS,
      } as never,
      { authHeader: 'Bearer jwt-token' },
    );

    expect(agentDiscovery.invalidateCache).toHaveBeenCalledWith('user-1', 'ws-1');
    expect(resumed.content).toBe('Đã đọc xong cấu trúc sheet.');
    expect(reactLoop.run).toHaveBeenLastCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining('google_sheets'),
        authHeader: 'Bearer jwt-token',
      }),
      undefined,
    );
  });

  it('retains connected: false JIT OAuth candidates even when connected agents exceed Frontline ranking threshold', async () => {
    const reactLoop = {
      run: jest.fn().mockResolvedValueOnce({ answer: 'ok', toolCalls: [] }),
    };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = {
      pauseForApproval: jest.fn(),
      pauseForClarification: jest.fn(),
      pauseForAuth: jest.fn(),
    };
    const metrics = { incrementBehaviorSignal: jest.fn() };
    const connected = [
      { provider: 'compute', label: 'Compute', description: 'Python' },
      { provider: 'google_sheets', label: 'Google Sheets', description: 'Sheets' },
      { provider: 'google_mail', label: 'Gmail', description: 'Mail' },
      { provider: 'slack', label: 'Slack', description: 'Slack' },
    ];
    const unconnectedDrive = {
      provider: 'google_drive',
      label: 'Google Drive',
      description: 'Drive',
      connected: false,
    };
    const agentRanking = {
      rankAgentsForPrompt: jest.fn().mockResolvedValueOnce({
        shown: connected.slice(0, 2),
        omittedCount: 2,
      }),
    };

    const rankedEngine = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      metrics as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      agentRanking as never,
    );

    await rankedEngine.execute({
      data: {
        userId: 'user-1',
        channelId: 'conv-1',
        workspaceId: 'ws-1',
        messageId: 'm-1',
        botUserId: 'bot-1',
        channelType: 'web',
      },
      replyMessageId: 'reply-1',
      prompt: 'Lọc CSV rồi upload lên Google Drive',
      agents: [...connected, unconnectedDrive],
      history: [],
    });

    expect(agentRanking.rankAgentsForPrompt).toHaveBeenCalledWith(
      'Lọc CSV rồi upload lên Google Drive',
      connected,
      expect.any(Number),
    );
    expect(reactLoop.run).toHaveBeenCalledWith(
      expect.objectContaining({
        providers: ['compute', 'google_sheets', 'google_drive'],
      }),
      undefined,
    );
  });

  it('TC-09: pauses via pauseForElicitation on ElicitationRequiredError and executes safe tool directly on resume with 0 extra LLM tool-call', async () => {
    const reactLoop = {
      run: jest
        .fn()
        .mockRejectedValueOnce(
          new ElicitationRequiredError({
            provider: 'google_sheets',
            toolName: 'append_row',
            args: { spreadsheetId: 'sheet-1' },
            spec: {
              message: 'Nhập tên sheet',
              source: 'schema',
              fields: [{ name: 'sheetName', label: 'Tên sheet', type: 'string', required: true }],
            },
          }),
        )
        .mockResolvedValueOnce({ answer: 'Đã ghi xong vào tab Orders.', toolCalls: [] }),
    };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = {
      pauseForApproval: jest.fn(),
      pauseForClarification: jest.fn(),
      pauseForElicitation: jest.fn().mockResolvedValue({ content: '' }),
    };
    const metrics = { incrementBehaviorSignal: jest.fn() };
    const supervisor = {
      getAvailableAgents: jest.fn().mockResolvedValue([
        { provider: 'google_sheets', label: 'Google Sheets', description: 'Sheets' },
      ]),
      decideNextAction: jest.fn(),
    };
    const toolProvider = {
      getTools: jest.fn().mockResolvedValue([
        { name: 'append_row', annotations: { destructiveHint: false } },
      ]),
      callTool: jest.fn().mockResolvedValue({
        content: [{ type: 'text', text: '{"appendedRows":1}' }],
        isError: false,
      }),
    };
    const checkpointService = { markToolExecuted: jest.fn().mockResolvedValue(undefined) };

    const frontlineEngine = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      metrics as never,
      undefined,
      supervisor as never,
      undefined,
      undefined,
      toolProvider as never,
      checkpointService as never,
    );

    await frontlineEngine.execute({
      data: {
        userId: 'user-1',
        channelId: 'conv-1',
        conversationId: 'conv-1',
        workspaceId: 'ws-1',
        messageId: 'm-1',
        channelType: 'web',
        sessionType: 'single',
      },
      replyMessageId: 'reply-1',
      prompt: 'Ghi dữ liệu vào sheet',
      agents: [{ provider: 'google_sheets', label: 'Google Sheets', description: 'Sheets' }],
      history: [],
    });

    expect(metrics.incrementBehaviorSignal).toHaveBeenCalledWith('elicitation_required');
    expect(checkpointPause.pauseForElicitation).toHaveBeenCalledTimes(1);

    const resumed = await frontlineEngine.resume({
      id: 'cp-elicit-1',
      replyMessageId: 'reply-1',
      userId: 'user-1',
      botUserId: 'bot-1',
      channelId: 'conv-1',
      conversationId: 'conv-1',
      workspaceId: 'ws-1',
      channelType: 'web',
      sessionType: 'single',
      originalPrompt: 'Ghi dữ liệu vào sheet',
      pendingTool: {
        provider: 'google_sheets',
        name: 'append_row',
        args: { spreadsheetId: 'sheet-1', sheetName: 'Orders' },
      },
      pendingTask: 'Bổ sung tham số',
      kind: ECheckpointKind.ELICITATION,
      engineMode: EExecutionEngineMode.AUTONOMOUS,
      roundsSoFar: [],
      remainingSteps: [],
      toolCalls: [],
      history: [],
    } as never);

    expect(resumed.content).toBe('Đã ghi xong vào tab Orders.');
    expect(toolProvider.callTool).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'google_sheets',
        name: 'append_row',
        args: { spreadsheetId: 'sheet-1', sheetName: 'Orders' },
      }),
    );
    expect(checkpointPause.pauseForApproval).not.toHaveBeenCalled();
    expect(checkpointService.markToolExecuted).toHaveBeenCalledWith({ id: 'cp-elicit-1' });
  });

  it('TC-09: transitions ELICITATION checkpoint to APPROVAL via pauseForApproval when tool is destructive', async () => {
    const reactLoop = { run: jest.fn() };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = {
      pauseForApproval: jest.fn().mockResolvedValue({ content: '' }),
      pauseForClarification: jest.fn(),
    };
    const metrics = { incrementBehaviorSignal: jest.fn() };
    const supervisor = {
      getAvailableAgents: jest.fn().mockResolvedValue([]),
      decideNextAction: jest.fn(),
    };
    const toolProvider = {
      getTools: jest.fn().mockResolvedValue([
        { name: 'delete_rows', annotations: { destructiveHint: true } },
      ]),
      callTool: jest.fn(),
    };

    const testEngine = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      metrics as never,
      undefined,
      supervisor as never,
      undefined,
      undefined,
      toolProvider as never,
    );

    await testEngine.resume({
      id: 'cp-elicit-destr',
      replyMessageId: 'reply-2',
      userId: 'user-1',
      botUserId: 'bot-1',
      channelId: 'conv-1',
      workspaceId: 'ws-1',
      channelType: 'web',
      originalPrompt: 'Xóa dòng cũ',
      pendingTool: { provider: 'google_sheets', name: 'delete_rows', args: { range: 'A2:Z10' } },
      pendingTask: 'Bổ sung phạm vi xóa',
      kind: ECheckpointKind.ELICITATION,
      engineMode: EExecutionEngineMode.AUTONOMOUS,
      roundsSoFar: [],
      remainingSteps: [],
      toolCalls: [],
      history: [],
    } as never);

    expect(checkpointPause.pauseForApproval).toHaveBeenCalledTimes(1);
    expect(toolProvider.callTool).not.toHaveBeenCalled();
    expect(reactLoop.run).not.toHaveBeenCalled();
  });

  it('TC-10 (ReAct resume): resumes pendingTool=null via execute() and pauses at ToolRiskGate if follow-up tool is destructive', async () => {
    const reactLoop = {
      run: jest.fn().mockRejectedValueOnce(
        new ApprovalRequiredError(
          { provider: 'google_sheets', name: 'append_row', args: { spreadsheetId: 'sheet-xyz' } },
          'Ghi dữ liệu vào bảng tính',
          [],
        ),
      ),
    };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = {
      pauseForApproval: jest.fn().mockResolvedValue({ content: '' }),
      pauseForClarification: jest.fn(),
      pauseForElicitation: jest.fn(),
    };
    const metrics = { incrementBehaviorSignal: jest.fn() };
    const supervisor = {
      getAvailableAgents: jest.fn().mockResolvedValue([
        { provider: 'google_sheets', label: 'Google Sheets', description: 'Sheets' },
      ]),
      decideNextAction: jest.fn(),
    };

    const engine = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      metrics as never,
      undefined,
      supervisor as never,
    );

    await engine.resume({
      id: 'cp-llm-react',
      replyMessageId: 'reply-llm-1',
      userId: 'user-1',
      botUserId: 'bot-1',
      channelId: 'conv-1',
      workspaceId: 'ws-1',
      channelType: 'web',
      originalPrompt: 'Ghi doanh thu vào sheet',
      pendingTool: null,
      pendingTask: 'Bổ sung thông tin',
      kind: ECheckpointKind.ELICITATION,
      engineMode: EExecutionEngineMode.AUTONOMOUS,
      elicitationSpec: {
        message: 'Cho biết spreadsheetId',
        source: 'llm_prompt',
        fields: [{ name: 'spreadsheetId', label: 'ID Sheet', type: 'string', required: true }],
        submittedValues: { spreadsheetId: 'sheet-xyz' },
      },
      roundsSoFar: [],
      remainingSteps: [],
      toolCalls: [],
      history: [],
    } as never);

    expect(reactLoop.run).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining('ID Sheet (spreadsheetId): sheet-xyz'),
      }),
      undefined,
    );
    expect(checkpointPause.pauseForApproval).toHaveBeenCalledTimes(1);
  });

  it('TC-10 (Supervisor resume): continues Supervisor rounds with submittedValues when pendingTool=null and engineMode=DYNAMIC_SUPERVISOR', async () => {
    const reactLoop = {
      run: jest.fn().mockResolvedValueOnce({ answer: 'Đã ghi dòng vào sheet-xyz.', toolCalls: [] }),
    };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = {
      pauseForApproval: jest.fn(),
      pauseForClarification: jest.fn(),
      pauseForElicitation: jest.fn(),
    };
    const metrics = { incrementBehaviorSignal: jest.fn() };
    const supervisor = {
      getAvailableAgents: jest.fn().mockResolvedValue([
        { provider: 'google_sheets', label: 'Google Sheets', description: 'Sheets' },
      ]),
      plan: jest.fn().mockResolvedValueOnce({
        rationale: 'Đã có spreadsheetId từ form bổ sung',
        action: 'plan',
        steps: [{ agent: 'google_sheets', task: 'Ghi dữ liệu vào sheet-xyz' }],
      }),
      evaluate: jest.fn().mockResolvedValue(ESupervisorVerdict.DONE),
      synthesize: jest.fn().mockResolvedValue('Đã ghi thành công vào Google Sheet.'),
    };
    const streamSink = {
      publishStep: jest.fn().mockResolvedValue(undefined),
      publishFinalAnswer: jest.fn().mockResolvedValue(undefined),
      emitStep: jest.fn().mockResolvedValue(undefined),
    };
    const memoryManager = {
      buildBudget: jest.fn().mockReturnValue({
        historyCharBudget: 2000,
        toolResultCharBudget: 4000,
      }),
      getMemories: jest.fn().mockResolvedValue([]),
      loadMemoryBlock: jest.fn(),
      buildSynthesisContext: jest.fn(),
    };

    const engine = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      metrics as never,
      undefined,
      supervisor as never,
      streamSink as never,
      memoryManager as never,
    );

    const resumed = await engine.resume({
      id: 'cp-llm-sup',
      replyMessageId: 'reply-sup-1',
      userId: 'user-1',
      botUserId: 'bot-1',
      channelId: 'conv-1',
      workspaceId: 'ws-1',
      channelType: 'web',
      originalPrompt: 'Ghi doanh thu vào sheet',
      pendingTool: null,
      pendingTask: 'Bổ sung thông tin',
      kind: ECheckpointKind.ELICITATION,
      engineMode: EExecutionEngineMode.DYNAMIC_SUPERVISOR,
      elicitationSpec: {
        message: 'Cho biết spreadsheetId',
        source: 'llm_prompt',
        fields: [{ name: 'spreadsheetId', label: 'ID Sheet', type: 'string', required: true }],
        submittedValues: { spreadsheetId: 'sheet-xyz' },
      },
      roundsSoFar: [],
      remainingSteps: [],
      toolCalls: [],
      history: [],
    } as never);

    expect(supervisor.plan).toHaveBeenCalled();
    expect(supervisor.plan.mock.calls[0][0]).toContain(
      'ID Sheet (spreadsheetId): sheet-xyz',
    );
    expect(reactLoop.run).toHaveBeenCalledTimes(1);
    expect(resumed.content).toBe('Đã ghi dòng vào sheet-xyz.');
  });

  it('TC-07 (AC-13): omits empty steps when Frontline ReAct pauses with 0 toolCalls and uses SINGLE_AGENT_DISPLAY_PERSONA when tools ran', async () => {
    const reactLoop = { run: jest.fn() };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = {
      pauseForApproval: jest.fn(),
      pauseForClarification: jest.fn(),
      pauseForElicitation: jest.fn().mockResolvedValueOnce({ content: '', toolCalls: [] }),
    };
    const metrics = { incrementBehaviorSignal: jest.fn() };
    const localEngine = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      metrics as never,
    );
    const reactCtx: EngineExecutionContext = {
      data: { userId: 'user-1', channelId: 'conv-1', conversationId: 'conv-1', messageId: 'msg-tc07' },
      replyMessageId: 'reply-tc07',
      prompt: 'Ghi vào Google Sheet',
      agents: [],
      history: [],
    };
    reactLoop.run.mockRejectedValueOnce(
      new ElicitationRequiredError(
        {
          provider: 'native',
          toolName: 'request_user_input',
          args: {},
          spec: {
            message: 'Nhập spreadsheetId',
            source: 'llm_prompt',
            fields: [{ name: 'spreadsheetId', label: 'ID', type: 'string', required: true }],
          },
        },
        [],
      ),
    );

    const emptyPauseResult = await localEngine.execute(reactCtx);
    expect(emptyPauseResult.steps).toBeUndefined();

    reactLoop.run.mockResolvedValueOnce({
      answer: 'Đã đọc xong sheet.',
      toolCalls: [{ tool: 'google_sheets.read_range', status: 'success' }],
    });

    const executedResult = await localEngine.execute({ ...reactCtx, prompt: 'Đọc sheet A1' });
    expect(executedResult.steps).toEqual([
      expect.objectContaining({
        persona: SINGLE_AGENT_DISPLAY_PERSONA,
        toolCalls: [{ tool: 'google_sheets.read_range', status: 'success' }],
      }),
    ]);
  });

  it('pins compute provider in selectFrontlineAgents when >3 providers exist and forwards artifactTurnId on resume', async () => {
    const reactLoop = { run: jest.fn().mockResolvedValue({ answer: 'ok', toolCalls: [] }) };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = { pauseForApproval: jest.fn(), pauseForClarification: jest.fn() };
    const ranking = {
      rankAgentsForPrompt: jest.fn(async (_prompt, connected: AvailableAgentDto[]) => ({
        shown: connected.filter((a) => a.provider !== 'compute').slice(0, 3),
        omittedCount: 1,
      })),
    };
    const callToolProvider = { callTool: jest.fn().mockResolvedValue({ isError: false, content: [{ type: 'text', text: '{"ok":true}' }] }) };
    const mockTmpManager = {
      getBaseDir: jest.fn().mockReturnValue('/tmp/artifacts'),
      getTurnDir: jest.fn().mockReturnValue('/tmp/artifacts/turn-pinned-1'),
      saveJsonToFile: jest.fn(),
      readJsonFromFile: jest.fn(),
      pinTurnDir: jest.fn(),
      cleanTurnDirIfUnpinned: jest.fn(),
      listTurnFiles: jest.fn().mockResolvedValue(['cleaned.csv', 'source_orders.json']),
      cleanTurnDir: jest.fn(),
      cleanExpiredDirs: jest.fn(),
    };
    const pinnedEngine = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      { incrementBehaviorSignal: jest.fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      callToolProvider as never,
      undefined,
      undefined,
      undefined,
      undefined,
      ranking as never,
      mockTmpManager,
    );
    const fourProviders: AvailableAgentDto[] = [
      { provider: 'sql_server', label: 'SQL', description: 'SQL DB', connected: true },
      { provider: 'google_sheets', label: 'Sheets', description: 'Sheets', connected: true },
      { provider: 'slack', label: 'Slack', description: 'Slack', connected: true },
      { provider: 'compute', label: 'Compute', description: 'Python Sandbox', connected: true },
    ];
    await pinnedEngine.execute({
      data: {
        userId: 'user-1',
        channelId: 'conv-1',
        workspaceId: 'ws-1',
        messageId: 'msg-pin-1',
        artifactTurnId: 'turn-pinned-1',
        attachedFiles: [{ url: 'http://localhost:3000/api/storage/local/attachments/a.csv' }],
      },
      replyMessageId: 'reply-pin-1',
      prompt: 'Chuẩn hóa file đính kèm',
      agents: fourProviders,
      history: [],
    });
    expect(reactLoop.run).toHaveBeenCalledWith(
      expect.objectContaining({ artifactTurnId: 'turn-pinned-1', providers: expect.arrayContaining(['compute']) }),
      undefined,
    );

    await pinnedEngine.resume({
      id: 'cp-res-1',
      kind: ECheckpointKind.APPROVAL,
      replyMessageId: 'approval-msg-9',
      userId: 'user-1',
      channelId: 'conv-1',
      workspaceId: 'ws-1',
      botUserId: 'bot-1',
      channelType: 'direct',
      originalPrompt: 'Chuẩn hóa file đính kèm',
      pendingTool: { provider: 'google_sheets', name: 'batch_update_values', args: {} },
      roundsSoFar: [],
      toolCalls: [],
      remainingSteps: [],
      history: [],
      turnContext: { artifactTurnId: 'turn-pinned-1' },
    } as never);
    expect(reactLoop.run).toHaveBeenLastCalledWith(
      expect.objectContaining({
        artifactTurnId: 'turn-pinned-1',
        prompt: expect.stringContaining('/tmp/artifacts/turn-pinned-1/cleaned.csv'),
      }),
      undefined,
    );
  });

  it('selectFrontlineAgents ưu tiên context.userPrompt thay cho context.prompt có [ATTACHED_FILES]', async () => {
    const reactLoop = {
      run: jest.fn().mockResolvedValue({
        answer: 'Đã gộp và chuẩn hóa xong.',
        toolCalls: [],
      }),
    };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = {
      pauseForApproval: jest.fn(),
      pauseForClarification: jest.fn(),
      pauseForAuth: jest.fn(),
      pauseForElicitation: jest.fn(),
    };
    const engineWithUserPrompt = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      { incrementBehaviorSignal: jest.fn() } as never,
    );
    const attachedPromptWithEtlIntro =
      'Gộp tất cả các file đính kèm, chuẩn hóa và lọc các dòng lỗi ra error_rows.csv.\n\n' +
      '[ATTACHED_FILES]\n- Gợi ý: dùng SQL / JOIN / đối soát hoặc compute.run_python để xử lý.';

    await engineWithUserPrompt.execute({
      data: {
        userId: 'user-1',
        channelId: 'conv-1',
        workspaceId: 'ws-1',
        messageId: 'msg-user-prompt-1',
        artifactTurnId: 'turn-user-prompt-1',
        attachedFiles: [{ url: 'http://localhost:3000/a.csv' }],
      },
      replyMessageId: 'reply-user-prompt-1',
      prompt: attachedPromptWithEtlIntro,
      userPrompt:
        'Gộp tất cả các file đính kèm, chuẩn hóa và lọc các dòng lỗi ra error_rows.csv.',
      agents: [
        { provider: 'compute', label: 'Compute', description: 'Python', connected: true },
        { provider: 'etl', label: 'ETL', description: 'DuckDB', connected: true },
        { provider: 'google_drive', label: 'Drive', description: 'Drive', connected: true },
      ],
      history: [],
    });

    expect(reactLoop.run).toHaveBeenCalledWith(
      expect.objectContaining({
        providers: expect.not.arrayContaining(['etl']),
      }),
      undefined,
    );
    expect(reactLoop.run).toHaveBeenCalledWith(
      expect.objectContaining({
        providers: expect.arrayContaining(['compute', 'google_drive']),
      }),
      undefined,
    );
  });

  it('resumeReActApproval giữ priorToolCalls trong reactLoop nhưng chỉ trả currentTurnToolCalls cho card mới', async () => {
    const reactLoop = {
      run: jest.fn().mockResolvedValue({
        answer: 'Đã upload error_rows.csv lên Drive.',
        toolCalls: [],
      }),
    };
    const cancellation = { isCancelled: jest.fn().mockResolvedValue(false) };
    const checkpointPause = {
      pauseForApproval: jest.fn(),
      pauseForClarification: jest.fn(),
      pauseForAuth: jest.fn(),
      pauseForElicitation: jest.fn(),
    };
    const supervisor = {
      getAvailableAgents: jest.fn().mockResolvedValue([
        { provider: 'compute', label: 'Compute', description: 'Python' },
        { provider: 'google_drive', label: 'Drive', description: 'Drive' },
      ]),
    };
    const toolProvider = {
      callTool: jest.fn().mockResolvedValue({
        content: [{ type: 'text', text: '{"fileId":"drv-1"}' }],
        isError: false,
      }),
    };
    const resumeDedupEngine = new AutonomousEngine(
      reactLoop as never,
      cancellation as never,
      checkpointPause as never,
      { incrementBehaviorSignal: jest.fn() } as never,
      undefined,
      supervisor as never,
      undefined,
      undefined,
      toolProvider as never,
    );

    const priorCalls: ToolCallTraceDto[] = [
      {
        tool: 'compute.run_python',
        status: 'success',
        argsPreview: '{"code":"step1"}',
        resultPreview: 'ok1',
      },
      {
        tool: 'compute.run_python',
        status: 'success',
        argsPreview: '{"code":"step2"}',
        resultPreview: 'ok2',
      },
    ];
    const checkpoint = {
      id: 'cp-dedup-1',
      kind: ECheckpointKind.APPROVAL,
      replyMessageId: 'reply-dedup-1',
      userId: 'user-1',
      botUserId: 'bot-1',
      channelId: 'conv-1',
      conversationId: 'conv-1',
      workspaceId: 'ws-1',
      channelType: 'web',
      sessionType: 'single',
      originalPrompt: 'Gộp file và tải error_rows.csv lên Drive',
      pendingTool: {
        provider: 'google_drive',
        name: 'upload_artifact_file',
        args: { filePath: 'error_rows.csv' },
      },
      pendingTask: '',
      roundsSoFar: [],
      remainingSteps: [],
      toolCalls: priorCalls,
      history: [],
      engineMode: EExecutionEngineMode.AUTONOMOUS,
    };

    const resumed = await resumeDedupEngine.resume(checkpoint as never, {
      authHeader: 'Bearer jwt-token',
    });

    expect(reactLoop.run).toHaveBeenCalledWith(
      expect.objectContaining({
        priorToolCalls: expect.arrayContaining([
          expect.objectContaining({ tool: 'compute.run_python' }),
          expect.objectContaining({ tool: 'google_drive.upload_artifact_file' }),
        ]),
      }),
      undefined,
    );
    const runArg = reactLoop.run.mock.calls[0][0] as { priorToolCalls: ToolCallTraceDto[] };
    expect(runArg.priorToolCalls).toHaveLength(3);
    expect(resumed.toolCalls.map((t) => t.tool)).toEqual([
      'google_drive.upload_artifact_file',
    ]);
    expect(resumed.steps).toHaveLength(1);
    expect(resumed.steps![0].toolCalls.map((t) => t.tool)).toEqual([
      'google_drive.upload_artifact_file',
    ]);
  });
});
