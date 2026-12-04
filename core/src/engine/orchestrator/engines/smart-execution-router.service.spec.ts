import { SmartExecutionRouter } from './smart-execution-router.service';
import { ExecutionEngineRegistryService } from './execution-engine-registry.service';
import {
  EExecutionEngineMode,
  EForcedExecutionMode,
  EngineRoutingContext,
  IExecutionEngine,
} from '../../../contracts/engine/execution-engine.interface';
import { IDecisionClassifier } from '../../../contracts/engine/decision-classifier.interface';
import { IWorkflowRegistry } from '../../../contracts/engine/agent-workflow.types';
import { AnswerResult } from '../../../contracts/engine/orchestration-answer.types';

const stubEngine = (
  id: EExecutionEngineMode,
  canHandle: IExecutionEngine['canHandle'] = () => true,
): IExecutionEngine => ({
  id,
  name: id,
  canHandle,
  execute: jest.fn().mockResolvedValue({} as AnswerResult),
});

describe('SmartExecutionRouter (Two-Engine Architecture)', () => {
  const agents = [{ provider: 'sql_server', label: 'SQL', description: 'SQL DB' }];
  const baseContext = (
    overrides: Partial<EngineRoutingContext> = {},
  ): EngineRoutingContext => ({
    prompt: 'Tổng doanh thu hôm nay là bao nhiêu?',
    userId: 'user-1',
    availableAgents: agents,
    ...overrides,
  });

  let registry: ExecutionEngineRegistryService;
  let router: SmartExecutionRouter;
  let prevEnabled: string | undefined;
  let prevShadow: string | undefined;

  beforeEach(() => {
    prevEnabled = process.env.DECISION_ROUTER_ENABLED;
    prevShadow = process.env.DECISION_ROUTER_SHADOW;
    delete process.env.DECISION_ROUTER_ENABLED;
    delete process.env.DECISION_ROUTER_SHADOW;

    registry = new ExecutionEngineRegistryService();
    registry.register(stubEngine(EExecutionEngineMode.DETERMINISTIC));
    registry.register(stubEngine(EExecutionEngineMode.AUTONOMOUS));
    router = new SmartExecutionRouter(registry);
  });

  afterEach(() => {
    if (prevEnabled === undefined) delete process.env.DECISION_ROUTER_ENABLED;
    else process.env.DECISION_ROUTER_ENABLED = prevEnabled;
    if (prevShadow === undefined) delete process.env.DECISION_ROUTER_SHADOW;
    else process.env.DECISION_ROUTER_SHADOW = prevShadow;
  });

  describe('Định tuyến mặc định (Hội thoại mở tự do)', () => {
    it('mặc định luôn chọn Autonomous Engine', async () => {
      const decision = await router.route(baseContext());
      expect(decision.mode).toBe(EExecutionEngineMode.AUTONOMOUS);
      expect(decision.engineId).toBe(EExecutionEngineMode.AUTONOMOUS);
    });

    it('không có provider/agent kết nối → vẫn chọn Autonomous Engine', async () => {
      const decision = await router.route(baseContext({ availableAgents: [] }));
      expect(decision.mode).toBe(EExecutionEngineMode.AUTONOMOUS);
    });

    it('prompt dài hoặc chứa từ khóa song song/đối kháng → không dùng regex, vẫn giao Autonomous Engine', async () => {
      expect(
        (await router.route(baseContext({ prompt: 'quét đồng thời 3 sàn thương mại' }))).mode,
      ).toBe(EExecutionEngineMode.AUTONOMOUS);

      expect(
        (await router.route(baseContext({ prompt: 'chạy script python vẽ đồ thị' }))).mode,
      ).toBe(EExecutionEngineMode.AUTONOMOUS);

      expect(
        (await router.route(baseContext({ prompt: 'a'.repeat(35000) }))).mode,
      ).toBe(EExecutionEngineMode.AUTONOMOUS);
    });
  });

  describe('Định tuyến Kịch bản định sẵn (Deterministic Engine)', () => {
    it('có workflowId → chọn Deterministic Engine', async () => {
      const decision = await router.route(baseContext({ workflowId: 'daily-report' }));
      expect(decision.mode).toBe(EExecutionEngineMode.DETERMINISTIC);
    });

    it('có metadata.graph (đồ thị hợp nhất mới) → chọn Deterministic Engine', async () => {
      const decision = await router.route(baseContext({ metadata: { graph: {} } }));
      expect(decision.mode).toBe(EExecutionEngineMode.DETERMINISTIC);
    });

    it('có metadata.pipeline hoặc metadata.fanout → chọn Deterministic Engine', async () => {
      expect(
        (await router.route(baseContext({ metadata: { pipeline: {} } }))).mode,
      ).toBe(EExecutionEngineMode.DETERMINISTIC);

      expect(
        (await router.route(baseContext({ metadata: { fanout: {} } }))).mode,
      ).toBe(EExecutionEngineMode.DETERMINISTIC);
    });
  });

  describe('Định tuyến Cưỡng bức (forcedMode)', () => {
    it('forcedMode="deterministic" → Deterministic Engine', async () => {
      expect(
        (await router.route(baseContext({ forcedMode: EForcedExecutionMode.DETERMINISTIC }))).mode,
      ).toBe(EExecutionEngineMode.DETERMINISTIC);
    });

    it('forcedMode="autonomous" → Autonomous Engine', async () => {
      expect(
        (await router.route(baseContext({ forcedMode: EForcedExecutionMode.AUTONOMOUS }))).mode,
      ).toBe(EExecutionEngineMode.AUTONOMOUS);
    });

    it('forcedMode legacy: "single", "supervisor", "pipeline", "fanout"', async () => {
      expect((await router.route(baseContext({ forcedMode: 'single' }))).mode).toBe(
        EExecutionEngineMode.SINGLE_AGENT,
      );
      expect((await router.route(baseContext({ forcedMode: 'supervisor' }))).mode).toBe(
        EExecutionEngineMode.DYNAMIC_SUPERVISOR,
      );
      expect((await router.route(baseContext({ forcedMode: 'pipeline' }))).mode).toBe(
        EExecutionEngineMode.PIPELINE_CHAINING,
      );
      expect((await router.route(baseContext({ forcedMode: 'fanout' }))).mode).toBe(
        EExecutionEngineMode.PARALLEL_FANOUT,
      );
    });
  });

  describe('Định tuyến qua Decision Model (AC-11)', () => {
    let mockClassifier: { classify: jest.Mock };
    let mockWorkflowRegistry: { list: jest.Mock };
    let decisionRouter: SmartExecutionRouter;

    beforeEach(() => {
      process.env.DECISION_ROUTER_ENABLED = 'true';
      mockClassifier = { classify: jest.fn() };
      mockWorkflowRegistry = {
        list: jest.fn().mockReturnValue([
          {
            id: 'order-refund',
            name: 'Order Refund',
            description: 'Hoàn tiền đơn hàng E-commerce',
          },
        ]),
      };
      decisionRouter = new SmartExecutionRouter(
        registry,
        mockClassifier as unknown as IDecisionClassifier,
        mockWorkflowRegistry as unknown as IWorkflowRegistry,
      );
    });

    it('không gọi Decision Classifier khi DECISION_ROUTER_ENABLED=false', async () => {
      process.env.DECISION_ROUTER_ENABLED = 'false';

      const decision = await decisionRouter.route(baseContext());

      expect(mockClassifier.classify).not.toHaveBeenCalled();
      expect(decision.mode).toBe(EExecutionEngineMode.AUTONOMOUS);
    });

    it('ưu tiên forcedMode và workflowId tường minh — bỏ qua Decision Classifier', async () => {
      await decisionRouter.route(
        baseContext({ forcedMode: EForcedExecutionMode.AUTONOMOUS }),
      );
      await decisionRouter.route(baseContext({ workflowId: 'explicit-wf' }));

      expect(mockClassifier.classify).not.toHaveBeenCalled();
    });

    it('chọn DeterministicEngine kèm workflowId khi Decision Model trả target="workflow"', async () => {
      mockClassifier.classify.mockResolvedValueOnce({
        target: 'workflow',
        workflowId: 'order-refund',
        confidence: 0.93,
        reason: 'Khớp quy trình hoàn tiền Ecom',
      });

      const decision = await decisionRouter.route(
        baseContext({ prompt: 'Hoàn tiền giúp tôi đơn hàng #ORD-99' }),
      );

      expect(mockClassifier.classify).toHaveBeenCalledWith({
        prompt: 'Hoàn tiền giúp tôi đơn hàng #ORD-99',
        history: undefined,
        workflows: mockWorkflowRegistry.list(),
        agents,
      });
      expect(decision).toEqual({
        mode: EExecutionEngineMode.DETERMINISTIC,
        engineId: EExecutionEngineMode.DETERMINISTIC,
        workflowId: 'order-refund',
        reason: 'Decision Model: Khớp quy trình hoàn tiền Ecom',
        metadata: { decisionConfidence: 0.93 },
      });
    });

    it('chọn DYNAMIC_SUPERVISOR với engineId="autonomous" khi Decision Model trả target="dynamic_supervisor"', async () => {
      mockClassifier.classify.mockResolvedValueOnce({
        target: 'dynamic_supervisor',
        confidence: 0.84,
        reason: 'Tác vụ đa mục tiêu cần Supervisor',
      });

      const decision = await decisionRouter.route(baseContext());

      expect(decision.mode).toBe(EExecutionEngineMode.DYNAMIC_SUPERVISOR);
      expect(decision.engineId).toBe(EExecutionEngineMode.AUTONOMOUS);
      expect(decision.metadata).toEqual({ decisionConfidence: 0.84 });
    });

    it('chọn SINGLE_AGENT với engineId="autonomous" khi Decision Model trả target="frontline_react"', async () => {
      mockClassifier.classify.mockResolvedValueOnce({
        target: 'frontline_react',
        confidence: 0.89,
        reason: 'Tra cứu nhanh 1 bước',
      });

      const decision = await decisionRouter.route(baseContext());

      expect(decision.mode).toBe(EExecutionEngineMode.SINGLE_AGENT);
      expect(decision.engineId).toBe(EExecutionEngineMode.AUTONOMOUS);
    });

    it('Shadow Mode: vẫn gọi classifier nhưng giữ nguyên mặc định Autonomous Engine', async () => {
      process.env.DECISION_ROUTER_SHADOW = 'true';
      mockClassifier.classify.mockResolvedValueOnce({
        target: 'workflow',
        workflowId: 'order-refund',
        confidence: 0.95,
        reason: 'Shadow match',
      });

      const decision = await decisionRouter.route(baseContext());

      expect(mockClassifier.classify).toHaveBeenCalledTimes(1);
      expect(decision.mode).toBe(EExecutionEngineMode.AUTONOMOUS);
      expect(decision.workflowId).toBeUndefined();
    });

    it('fail-open về mặc định Autonomous khi classifier trả undefined', async () => {
      mockClassifier.classify.mockResolvedValueOnce(undefined);

      const decision = await decisionRouter.route(baseContext());

      expect(decision.mode).toBe(EExecutionEngineMode.AUTONOMOUS);
      expect(decision.engineId).toBe(EExecutionEngineMode.AUTONOMOUS);
    });
  });
});
