import {
  DECISION_ROUTER_SCHEMA,
  DECISION_ROUTER_SYSTEM_PROMPT,
  EMessageRole,
  ORCHESTRATION_CONSTANTS,
} from '@agent/core/constants';
import { AvailableAgentDto } from '../../../contracts/dtos/supervisor.dto';
import { WorkflowSummaryDto } from '../../../contracts/dtos/workflow.dto';
import { DecisionModelService } from './decision-model.service';

const ENV_KEYS = [
  'DECISION_ROUTER_ENABLED',
  'DECISION_ROUTER_SHADOW',
  'DECISION_ROUTER_MODEL',
  'DECISION_ROUTER_TIMEOUT_MS',
  'DECISION_WORKFLOW_THRESHOLD',
  'DECISION_SUPERVISOR_THRESHOLD',
] as const;

describe('DecisionModelService', () => {
  let savedEnv: Record<string, string | undefined>;
  let mockStrategy: { id: string; generateStructured: jest.Mock };
  let mockLlmFactory: { resolve: jest.Mock };
  let mockCircuitBreaker: { run: jest.Mock };
  let mockMetrics: { incrementBehaviorSignal: jest.Mock };
  let service: DecisionModelService;

  const sampleWorkflows: WorkflowSummaryDto[] = [
    {
      id: 'order-refund',
      name: 'Order Refund',
      description: 'Hoàn tiền đơn hàng E-commerce',
    },
    {
      id: 'customer-support',
      name: 'Customer Support',
      description: 'CSKH qua Gmail',
    },
  ];

  const sampleAgents: AvailableAgentDto[] = [
    {
      provider: 'ecom_ops_orders',
      label: 'Ecom Orders',
      description: 'Tra cứu đơn hàng Ecom',
    },
    {
      provider: 'ecom_ops_inventory',
      label: 'Ecom Inventory',
      description: 'Kiểm tra tồn kho SKU',
    },
  ];

  beforeEach(() => {
    savedEnv = {};
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.DECISION_ROUTER_ENABLED = 'true';

    mockStrategy = {
      id: 'gemini',
      generateStructured: jest.fn(),
    };
    mockLlmFactory = {
      resolve: jest
        .fn()
        .mockReturnValue({ strategy: mockStrategy, model: 'gemini-2.0-flash' }),
    };
    mockCircuitBreaker = {
      run: jest.fn((_key: string, action: () => Promise<unknown>) => action()),
    };
    mockMetrics = {
      incrementBehaviorSignal: jest.fn(),
    };

    service = new DecisionModelService(
      mockLlmFactory as never,
      mockCircuitBreaker as never,
      mockMetrics as never,
    );
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  describe('Feature flag & Fast Gate', () => {
    it('trả undefined và không gọi LLM khi DECISION_ROUTER_ENABLED chưa bật', async () => {
      process.env.DECISION_ROUTER_ENABLED = 'false';

      const result = await service.classify({
        prompt: 'Hoàn tiền đơn #123',
        workflows: sampleWorkflows,
        agents: sampleAgents,
      });

      expect(result).toBeUndefined();
      expect(mockLlmFactory.resolve).not.toHaveBeenCalled();
    });

    it('Fast Gate: bỏ qua LLM khi không có workflow nào và chỉ có <= 1 agent', async () => {
      const noAgents = await service.classify({
        prompt: 'Xin chào',
        workflows: [],
        agents: [],
      });
      const singleAgent = await service.classify({
        prompt: 'Tìm áo thun trắng',
        workflows: [],
        agents: [sampleAgents[0]],
      });

      expect(noAgents).toBeUndefined();
      expect(singleAgent).toBeUndefined();
      expect(mockLlmFactory.resolve).not.toHaveBeenCalled();
    });

    it('vẫn gọi Decision Model khi chỉ có 1 agent nhưng có >= 1 workflow khả dụng', async () => {
      mockStrategy.generateStructured.mockResolvedValueOnce({
        target: 'workflow',
        workflowId: 'order-refund',
        confidence: 0.92,
        reason: 'Khớp quy trình hoàn tiền',
      });

      const result = await service.classify({
        prompt: 'Tôi muốn hoàn tiền đơn #99',
        workflows: sampleWorkflows,
        agents: [sampleAgents[0]],
      });

      expect(result?.target).toBe('workflow');
      expect(result?.workflowId).toBe('order-refund');
    });
  });

  describe('Happy paths & Resilience integration', () => {
    it('gọi LlmStrategyFactory + CircuitBreaker đúng key llm:<strategy> và trả kết quả workflow hợp lệ', async () => {
      process.env.DECISION_ROUTER_MODEL = 'gpt-4.1-nano';
      mockStrategy.id = 'openai';
      mockLlmFactory.resolve.mockReturnValueOnce({
        strategy: mockStrategy,
        model: 'openai/gpt-4.1-nano',
      });
      mockStrategy.generateStructured.mockResolvedValueOnce({
        target: 'workflow',
        workflowId: '  order-refund  ',
        confidence: 0.91,
        reason: '  Yêu cầu hoàn tiền đơn hàng  ',
      });

      const result = await service.classify({
        prompt: 'Hoàn tiền cho đơn #ORD-123 giúp tôi',
        history: [{ role: EMessageRole.USER, text: 'Đơn này bị lỗi' }],
        workflows: sampleWorkflows,
        agents: sampleAgents,
      });

      expect(mockLlmFactory.resolve).toHaveBeenCalledWith('gpt-4.1-nano');
      expect(mockCircuitBreaker.run).toHaveBeenCalledWith(
        'llm:openai',
        expect.any(Function),
      );
      expect(mockStrategy.generateStructured).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'openai/gpt-4.1-nano',
          systemInstruction: DECISION_ROUTER_SYSTEM_PROMPT,
          schema: DECISION_ROUTER_SCHEMA,
          prompt: expect.stringContaining('Hoàn tiền cho đơn #ORD-123'),
          signal: expect.any(AbortSignal),
        }),
      );
      expect(result).toEqual({
        target: 'workflow',
        workflowId: 'order-refund',
        confidence: 0.91,
        reason: 'Yêu cầu hoàn tiền đơn hàng',
      });
      expect(mockMetrics.incrementBehaviorSignal).toHaveBeenCalledWith(
        'decision_workflow_routed',
      );
    });

    it('trả kết quả dynamic_supervisor khi đạt ngưỡng confidence', async () => {
      mockStrategy.generateStructured.mockResolvedValueOnce({
        target: 'dynamic_supervisor',
        workflowId: null,
        confidence: ORCHESTRATION_CONSTANTS.DECISION_SUPERVISOR_THRESHOLD,
        reason: 'Cần phối hợp tra cứu đơn hàng và kiểm tra tồn kho đa hệ thống',
      });

      const result = await service.classify({
        prompt: 'Đối soát toàn bộ đơn tồn với kho SKU rồi lập kế hoạch nhập hàng',
        workflows: [],
        agents: sampleAgents,
      });

      expect(result).toEqual({
        target: 'dynamic_supervisor',
        confidence: ORCHESTRATION_CONSTANTS.DECISION_SUPERVISOR_THRESHOLD,
        reason: 'Cần phối hợp tra cứu đơn hàng và kiểm tra tồn kho đa hệ thống',
      });
      expect(mockMetrics.incrementBehaviorSignal).toHaveBeenCalledWith(
        'decision_supervisor_routed',
      );
    });

    it('trả kết quả frontline_react với reason mặc định nếu model không trả reason', async () => {
      mockStrategy.generateStructured.mockResolvedValueOnce({
        target: 'frontline_react',
        confidence: 0.85,
        reason: '   ',
      });

      const result = await service.classify({
        prompt: 'Đơn #100 giao tới đâu rồi?',
        workflows: sampleWorkflows,
        agents: sampleAgents,
      });

      expect(result).toEqual({
        target: 'frontline_react',
        confidence: 0.85,
        reason: 'Decision model classification',
      });
    });
  });

  describe('Validation guards & Fail-open safety', () => {
    it('chặn workflowId bịa ngoài allowlist và fail-open về undefined', async () => {
      mockStrategy.generateStructured.mockResolvedValueOnce({
        target: 'workflow',
        workflowId: 'hack-admin-workflow',
        confidence: 0.99,
        reason: 'Hallucinated workflow',
      });

      const result = await service.classify({
        prompt: 'Chạy quy trình bí mật',
        workflows: sampleWorkflows,
        agents: sampleAgents,
      });

      expect(result).toBeUndefined();
      expect(mockMetrics.incrementBehaviorSignal).toHaveBeenCalledWith(
        'decision_fallback',
      );
    });

    it('fail-open khi chọn workflow nhưng thiếu workflowId hoặc confidence dưới ngưỡng', async () => {
      mockStrategy.generateStructured
        .mockResolvedValueOnce({
          target: 'workflow',
          workflowId: null,
          confidence: 0.95,
          reason: 'Missing id',
        })
        .mockResolvedValueOnce({
          target: 'workflow',
          workflowId: 'order-refund',
          confidence: 0.79,
          reason: 'Low confidence',
        });

      const missingId = await service.classify({
        prompt: 'Hoàn tiền',
        workflows: sampleWorkflows,
        agents: sampleAgents,
      });
      const lowConf = await service.classify({
        prompt: 'Hoàn tiền',
        workflows: sampleWorkflows,
        agents: sampleAgents,
      });

      expect(missingId).toBeUndefined();
      expect(lowConf).toBeUndefined();
      expect(mockMetrics.incrementBehaviorSignal).toHaveBeenNthCalledWith(
        1,
        'decision_fallback',
      );
      expect(mockMetrics.incrementBehaviorSignal).toHaveBeenNthCalledWith(
        2,
        'decision_fallback',
      );
    });

    it('fail-open khi chọn dynamic_supervisor nhưng confidence dưới ngưỡng', async () => {
      mockStrategy.generateStructured.mockResolvedValueOnce({
        target: 'dynamic_supervisor',
        confidence: 0.74,
        reason: 'Uncertain',
      });

      const result = await service.classify({
        prompt: 'Kiểm tra đơn và kho',
        workflows: [],
        agents: sampleAgents,
      });

      expect(result).toBeUndefined();
      expect(mockMetrics.incrementBehaviorSignal).toHaveBeenCalledWith(
        'decision_fallback',
      );
    });

    it('fail-open khi LLM trả dữ liệu rác hoặc target lạ', async () => {
      mockStrategy.generateStructured
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ target: 'unknown_mode', confidence: 0.95 });

      expect(
        await service.classify({
          prompt: 'Test null',
          workflows: sampleWorkflows,
          agents: sampleAgents,
        }),
      ).toBeUndefined();
      expect(
        await service.classify({
          prompt: 'Test unknown',
          workflows: sampleWorkflows,
          agents: sampleAgents,
        }),
      ).toBeUndefined();
      expect(mockMetrics.incrementBehaviorSignal).toHaveBeenCalledTimes(2);
    });

    it('fail-open ngay khi CircuitBreaker đang OPEN hoặc LLM ném lỗi', async () => {
      mockCircuitBreaker.run.mockRejectedValueOnce(
        new Error('Circuit breaker OPEN (key=llm:gemini)'),
      );

      const result = await service.classify({
        prompt: 'Hoàn tiền',
        workflows: sampleWorkflows,
        agents: sampleAgents,
      });

      expect(result).toBeUndefined();
      expect(mockStrategy.generateStructured).not.toHaveBeenCalled();
      expect(mockMetrics.incrementBehaviorSignal).toHaveBeenCalledWith(
        'decision_fallback',
      );
    });

    it('timeout không retry (maxAttempts=1), abort signal và fail-open', async () => {
      process.env.DECISION_ROUTER_TIMEOUT_MS = '25';
      let capturedSignal: AbortSignal | undefined;

      mockStrategy.generateStructured.mockImplementationOnce(
        (opts: { signal?: AbortSignal }) => {
          capturedSignal = opts.signal;
          return new Promise(() => undefined);
        },
      );

      const result = await service.classify({
        prompt: 'Hoàn tiền',
        workflows: sampleWorkflows,
        agents: sampleAgents,
      });

      expect(result).toBeUndefined();
      expect(mockStrategy.generateStructured).toHaveBeenCalledTimes(1);
      expect(capturedSignal?.aborted).toBe(true);
      expect(mockMetrics.incrementBehaviorSignal).toHaveBeenCalledWith(
        'decision_fallback',
      );
    });
  });
});
