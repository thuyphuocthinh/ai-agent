import { EStepExecutionStatus } from '@agent/core/constants';
import {
  buildCascadeHandoverPrompt,
  resolveCascadeUpgradeModel,
} from './model-cascade.util';

describe('model-cascade.util', () => {
  afterEach(() => {
    delete process.env.MODEL_CASCADE_ENABLED;
  });

  it('returns undefined when MODEL_CASCADE_ENABLED is not enabled', () => {
    expect(
      resolveCascadeUpgradeModel('gemini-2.0-flash', {
        consecutiveToolFailures: 3,
        repeatGuardTriggered: true,
        criticRejected: false,
      }),
    ).toBeUndefined();
  });

  it('upgrades model on failure threshold when cascade is enabled and target is available', () => {
    process.env.MODEL_CASCADE_ENABLED = 'true';

    expect(
      resolveCascadeUpgradeModel(
        'gemini-2.0-flash',
        {
          consecutiveToolFailures: 2,
          repeatGuardTriggered: false,
          criticRejected: false,
        },
        (model) => model === 'gemini-2.5-flash',
      ),
    ).toBe('gemini-2.5-flash');
  });

  it('skips upgrade when target provider key/model is unavailable (budget/key guard)', () => {
    process.env.MODEL_CASCADE_ENABLED = 'true';

    expect(
      resolveCascadeUpgradeModel(
        'deepseek-chat',
        {
          consecutiveToolFailures: 2,
          repeatGuardTriggered: false,
          criticRejected: false,
        },
        () => false,
      ),
    ).toBeUndefined();
  });

  it('does not upgrade before failure threshold is reached', () => {
    process.env.MODEL_CASCADE_ENABLED = 'true';

    expect(
      resolveCascadeUpgradeModel('gpt-4o-mini', {
        consecutiveToolFailures: 1,
        repeatGuardTriggered: false,
        criticRejected: false,
      }),
    ).toBeUndefined();
  });

  it('builds handover prompt preserving successful steps and recent errors', () => {
    const prompt = buildCascadeHandoverPrompt('Xuất báo cáo', [
      {
        tool: 'compute.run_python',
        status: EStepExecutionStatus.SUCCESS,
        argsPreview: '{}',
        resultPreview: 'rows=42',
      },
      {
        tool: 'google_sheets.batch_update_values',
        status: EStepExecutionStatus.ERROR,
        argsPreview: '{}',
        resultPreview: 'Invalid sheetId',
      },
    ]);

    expect(prompt).toContain('Xuất báo cáo');
    expect(prompt).toContain('compute.run_python [THÀNH CÔNG]: rows=42');
    expect(prompt).toContain(
      'google_sheets.batch_update_values [LỖI]: Invalid sheetId',
    );
  });
});
