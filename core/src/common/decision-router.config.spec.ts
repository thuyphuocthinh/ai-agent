import { ORCHESTRATION_CONSTANTS } from '@agent/core/constants';
import { readDecisionRouterConfig } from './decision-router.config';

describe('readDecisionRouterConfig', () => {
  it('trả về giá trị mặc định khi không set biến môi trường', () => {
    expect(readDecisionRouterConfig({})).toEqual({
      enabled: false,
      shadowMode: false,
      modelId: ORCHESTRATION_CONSTANTS.DECISION_ROUTER_MODEL,
      timeoutMs: ORCHESTRATION_CONSTANTS.DECISION_ROUTER_TIMEOUT_MS,
      workflowMinConfidence: ORCHESTRATION_CONSTANTS.DECISION_WORKFLOW_THRESHOLD,
      supervisorMinConfidence:
        ORCHESTRATION_CONSTANTS.DECISION_SUPERVISOR_THRESHOLD,
    });
  });

  it('đọc đầy đủ các override hợp lệ từ env', () => {
    expect(
      readDecisionRouterConfig({
        DECISION_ROUTER_ENABLED: 'true',
        DECISION_ROUTER_SHADOW: '1',
        DECISION_ROUTER_MODEL: '  gpt-4.1-nano  ',
        DECISION_ROUTER_TIMEOUT_MS: '600',
        DECISION_WORKFLOW_THRESHOLD: '0.88',
        DECISION_SUPERVISOR_THRESHOLD: '0.72',
      }),
    ).toEqual({
      enabled: true,
      shadowMode: true,
      modelId: 'gpt-4.1-nano',
      timeoutMs: 600,
      workflowMinConfidence: 0.88,
      supervisorMinConfidence: 0.72,
    });
  });

  it.each(['', '   '])(
    'rơi về model mặc định khi DECISION_ROUTER_MODEL=%j',
    (raw) => {
      expect(
        readDecisionRouterConfig({ DECISION_ROUTER_MODEL: raw }).modelId,
      ).toBe(ORCHESTRATION_CONSTANTS.DECISION_ROUTER_MODEL);
    },
  );

  it.each(['0', '-10', '1.2', 'NaN', 'abc', ''])(
    'rơi về mặc định khi ngưỡng confidence không hợp lệ (%j)',
    (raw) => {
      const cfg = readDecisionRouterConfig({
        DECISION_WORKFLOW_THRESHOLD: raw,
        DECISION_SUPERVISOR_THRESHOLD: raw,
      });
      expect(cfg.workflowMinConfidence).toBe(
        ORCHESTRATION_CONSTANTS.DECISION_WORKFLOW_THRESHOLD,
      );
      expect(cfg.supervisorMinConfidence).toBe(
        ORCHESTRATION_CONSTANTS.DECISION_SUPERVISOR_THRESHOLD,
      );
    },
  );

  it('chấp nhận ngưỡng confidence đúng bằng 1', () => {
    const cfg = readDecisionRouterConfig({
      DECISION_WORKFLOW_THRESHOLD: '1',
      DECISION_SUPERVISOR_THRESHOLD: '1',
    });
    expect(cfg.workflowMinConfidence).toBe(1);
    expect(cfg.supervisorMinConfidence).toBe(1);
  });

  it.each(['0', '-200', '12.5', 'abc', ''])(
    'rơi về timeout mặc định khi DECISION_ROUTER_TIMEOUT_MS=%j',
    (raw) => {
      expect(
        readDecisionRouterConfig({ DECISION_ROUTER_TIMEOUT_MS: raw }).timeoutMs,
      ).toBe(ORCHESTRATION_CONSTANTS.DECISION_ROUTER_TIMEOUT_MS);
    },
  );

  it('đọc process.env tại thời điểm gọi (không cache)', () => {
    const prevEnabled = process.env.DECISION_ROUTER_ENABLED;
    const prevShadow = process.env.DECISION_ROUTER_SHADOW;
    try {
      process.env.DECISION_ROUTER_ENABLED = 'true';
      process.env.DECISION_ROUTER_SHADOW = 'true';
      expect(readDecisionRouterConfig()).toMatchObject({
        enabled: true,
        shadowMode: true,
      });

      process.env.DECISION_ROUTER_ENABLED = 'false';
      process.env.DECISION_ROUTER_SHADOW = '0';
      expect(readDecisionRouterConfig()).toMatchObject({
        enabled: false,
        shadowMode: false,
      });
    } finally {
      if (prevEnabled === undefined) delete process.env.DECISION_ROUTER_ENABLED;
      else process.env.DECISION_ROUTER_ENABLED = prevEnabled;
      if (prevShadow === undefined) delete process.env.DECISION_ROUTER_SHADOW;
      else process.env.DECISION_ROUTER_SHADOW = prevShadow;
    }
  });
});
