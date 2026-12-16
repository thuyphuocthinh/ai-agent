import { EStepExecutionStatus } from '../../../constants/orchestration.enum';
import { COMPUTE_MISSING_OUTPUT_NUDGE } from '../../../constants/prompts/react-loop.prompt';
import type { McpToolDto } from '../../../contracts/dtos/mcp.dto';
import type { ICapabilityProfile } from '../../../contracts/engine/tool-execution-guard.interface';
import type { IArtifactTmpManager } from '../../../contracts/storage/artifact-tmp.interface';
import { CapabilityQuotaGuard } from './capability-quota.guard';

function createTypedTmpManager(
  listTurnFiles: jest.Mock<Promise<string[]>, [string]>,
): IArtifactTmpManager {
  return {
    getBaseDir: jest.fn().mockReturnValue('/tmp/artifacts'),
    getTurnDir: jest.fn((turnId: string) => `/tmp/artifacts/${turnId}`),
    saveJsonToFile: jest.fn().mockResolvedValue('/tmp/artifacts/turn-1/out.json'),
    readJsonFromFile: jest.fn().mockResolvedValue({}),
    pinTurnDir: jest.fn().mockResolvedValue(undefined),
    cleanTurnDirIfUnpinned: jest.fn().mockResolvedValue(undefined),
    listTurnFiles,
    cleanTurnDir: jest.fn().mockResolvedValue(undefined),
    cleanExpiredDirs: jest.fn().mockResolvedValue(0),
  };
}

describe('CapabilityQuotaGuard', () => {
  const etlTools: McpToolDto[] = [
    {
      name: 'etl__etl_query',
      inputSchema: { type: 'object', properties: { sql: { type: 'string' } } },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'etl__etl_transform',
      inputSchema: { type: 'object', properties: { sql: { type: 'string' } } },
      annotations: { readOnlyHint: false },
    },
    {
      name: 'compute__run_python',
      inputSchema: { type: 'object', properties: { code: { type: 'string' } } },
    },
  ];

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('AC-26: hoàn toàn bỏ qua non-capability tool dù chạy nhiều lần và không chạm tmpManager', async () => {
    const listTurnFiles = jest.fn<Promise<string[]>, [string]>().mockResolvedValue([]);
    const guard = new CapabilityQuotaGuard({
      hasAttachedFiles: false,
      artifactTurnId: 'turn-sql',
      mcpTools: etlTools,
      tmpManager: createTypedTmpManager(listTurnFiles),
    });

    for (let i = 0; i < 8; i++) {
      const check = await guard.beforeExecute({
        name: 'sql_server__execute_query',
        rawName: 'execute_query',
        displayName: 'sql_server.execute_query',
        provider: 'sql_server',
        args: { query: `SELECT ${i}` },
      });
      expect(check).toBeNull();

      const feed = await guard.afterOutcome({
        name: 'sql_server__execute_query',
        rawName: 'execute_query',
        displayName: 'sql_server.execute_query',
        provider: 'sql_server',
        args: { query: `SELECT ${i}` },
        status: EStepExecutionStatus.SUCCESS,
        rawText: '{"rows": []}',
        preparedFeed: 'RAW_FEED',
      });
      expect(feed).toBe('RAW_FEED');
    }

    expect(listTurnFiles).not.toHaveBeenCalled();
  });

  it('AC-26: etl:readonly chạy tối đa 6 lần liên tiếp và chặn lần 7 với [DỪNG LẶP ETL SANDBOX]', async () => {
    const guard = new CapabilityQuotaGuard({
      hasAttachedFiles: true,
      artifactTurnId: 'turn-etl-ro',
      mcpTools: etlTools,
    });

    for (let i = 0; i < 6; i++) {
      const rejection = await guard.beforeExecute({
        name: 'etl__etl_query',
        rawName: 'etl_query',
        displayName: 'etl.etl_query',
        provider: 'etl',
        args: { sql: `SELECT ${i}` },
      });
      expect(rejection).toBeNull();

      await guard.afterOutcome({
        name: 'etl__etl_query',
        rawName: 'etl_query',
        displayName: 'etl.etl_query',
        provider: 'etl',
        args: { sql: `SELECT ${i}` },
        status: EStepExecutionStatus.SUCCESS,
        rawText: '{"exitCode":0,"rows":[]}',
        preparedFeed: 'ok',
      });
    }

    const blocked = await guard.beforeExecute({
      name: 'etl__etl_query',
      rawName: 'etl_query',
      displayName: 'etl.etl_query',
      provider: 'etl',
      args: { sql: 'SELECT 7' },
    });
    expect(blocked?.rejectMessage).toContain('[DỪNG LẶP ETL SANDBOX]');
  });

  it('AC-26: dùng chung turnCap (10) trong cùng conflictGroup giữa etl và compute', async () => {
    const listTurnFiles = jest
      .fn<Promise<string[]>, [string]>()
      .mockResolvedValue(['transformed_matrix.json']);
    const guard = new CapabilityQuotaGuard({
      hasAttachedFiles: true,
      artifactTurnId: 'turn-group-cap',
      mcpTools: etlTools,
      tmpManager: createTypedTmpManager(listTurnFiles),
    });

    const sequence: Array<{
      name: string;
      rawName: string;
      displayName: string;
      provider: string;
    }> = [
      ...Array.from({ length: 3 }, () => ({
        name: 'etl__etl_query',
        rawName: 'etl_query',
        displayName: 'etl.etl_query',
        provider: 'etl',
      })),
      ...Array.from({ length: 3 }, () => ({
        name: 'compute__run_python',
        rawName: 'run_python',
        displayName: 'compute.run_python',
        provider: 'compute',
      })),
      ...Array.from({ length: 2 }, () => ({
        name: 'etl__etl_query',
        rawName: 'etl_query',
        displayName: 'etl.etl_query',
        provider: 'etl',
      })),
      ...Array.from({ length: 2 }, () => ({
        name: 'compute__run_python',
        rawName: 'run_python',
        displayName: 'compute.run_python',
        provider: 'compute',
      })),
    ];

    for (const [idx, item] of sequence.entries()) {
      await guard.afterOutcome({
        ...item,
        args: { step: idx },
        status: EStepExecutionStatus.SUCCESS,
        rawText: '{"exitCode":0}',
        preparedFeed: 'ok',
      });
    }

    const blocked = await guard.beforeExecute({
      name: 'compute__run_python',
      rawName: 'run_python',
      displayName: 'compute.run_python',
      provider: 'compute',
      args: { code: 'print(11)' },
    });
    expect(blocked?.rejectMessage).toContain('[DỪNG LẶP PYTHON SANDBOX]');
    expect(blocked?.rejectMessage).toContain('10');
    expect(blocked?.rejectMessage).toContain('giới hạn 10 lượt thực thi trong phiên này');
    expect(blocked?.rejectMessage).not.toContain('10 lần liên tiếp');
  });

  it('AC-26: chỉ nối missing-output nudge khi hasAttachedFiles=true và chưa có file output', async () => {
    const listTurnFiles = jest
      .fn<Promise<string[]>, [string]>()
      .mockResolvedValue(['manifest.json']);

    const attachedGuard = new CapabilityQuotaGuard({
      hasAttachedFiles: true,
      artifactTurnId: 'turn-out-1',
      mcpTools: etlTools,
      tmpManager: createTypedTmpManager(listTurnFiles),
    });
    const attachedFeed = await attachedGuard.afterOutcome({
      name: 'compute__run_python',
      rawName: 'run_python',
      displayName: 'compute.run_python',
      provider: 'compute',
      args: { code: 'print("inspect")' },
      status: EStepExecutionStatus.SUCCESS,
      rawText: '{"exitCode":0}',
      preparedFeed: 'STDOUT',
    });
    expect(attachedFeed).toContain(COMPUTE_MISSING_OUTPUT_NUDGE);

    const noFileGuard = new CapabilityQuotaGuard({
      hasAttachedFiles: false,
      artifactTurnId: 'turn-out-2',
      mcpTools: etlTools,
      tmpManager: createTypedTmpManager(listTurnFiles),
    });
    const noFileFeed = await noFileGuard.afterOutcome({
      name: 'compute__run_python',
      rawName: 'run_python',
      displayName: 'compute.run_python',
      provider: 'compute',
      args: { code: 'print(2+2)' },
      status: EStepExecutionStatus.SUCCESS,
      rawText: '{"exitCode":0}',
      preparedFeed: 'STDOUT',
    });
    expect(noFileFeed).not.toContain(COMPUTE_MISSING_OUTPUT_NUDGE);
    expect(noFileFeed).toContain('[CHỈ DẪN BƯỚC TIẾP]');
  });

  it('AC-24: custom profile browser hoạt động độc lập theo quotaLimits và tag riêng', async () => {
    const browserTool: McpToolDto = {
      name: 'browser__browser_navigate',
      inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
    };
    const browserProfile: ICapabilityProfile = {
      provider: 'browser',
      pinOnAttachedFiles: false,
      explicitIntentPattern: /\b(browser|web)\b/i,
      executionToolNames: ['browser_navigate'],
      executionSchemaKeys: ['url'],
      quotaLimits: { exec: 2 },
      turnCap: 2,
      successOutputMode: 'any_success',
      expectedTurnOutputs: [],
      guidancePrompt: '[BROWSER]',
      consecutiveLimitTag: '[DỪNG LẶP BROWSER]',
      limitSubjectLabel: 'Trình duyệt',
      shortLimitName: 'browser_navigate',
    };

    const guard = new CapabilityQuotaGuard({
      hasAttachedFiles: false,
      artifactTurnId: 'turn-browser',
      mcpTools: [browserTool],
      profiles: new Map([['browser', browserProfile]]),
    });

    for (let i = 0; i < 2; i++) {
      expect(
        await guard.beforeExecute({
          name: 'browser__browser_navigate',
          rawName: 'browser_navigate',
          displayName: 'browser.browser_navigate',
          provider: 'browser',
          args: { url: `https://example.com/${i}` },
        }),
      ).toBeNull();

      const feed = await guard.afterOutcome({
        name: 'browser__browser_navigate',
        rawName: 'browser_navigate',
        displayName: 'browser.browser_navigate',
        provider: 'browser',
        args: { url: `https://example.com/${i}` },
        status: EStepExecutionStatus.SUCCESS,
        rawText: 'Page loaded',
        preparedFeed: 'Page loaded',
      });
      expect(feed).toBe('Page loaded');
    }

    const blocked = await guard.beforeExecute({
      name: 'browser__browser_navigate',
      rawName: 'browser_navigate',
      displayName: 'browser.browser_navigate',
      provider: 'browser',
      args: { url: 'https://example.com/3' },
    });
    expect(blocked?.rejectMessage).toContain('[DỪNG LẶP BROWSER]');
    expect(blocked?.rejectMessage).toContain('Trình duyệt');
  });

  it('AC-26: chỉ gợi ý etl_transform khi dừng etl_query và chừa quota cho etl_transform thực thi sau khi readonly chạm ngưỡng', async () => {
    const noisyTools: McpToolDto[] = [
      ...etlTools,
      { name: 'google_mail__list_emails', annotations: { readOnlyHint: true }, inputSchema: {} },
      { name: 'github__list_repositories', inputSchema: {} },
      { name: 'sql_server__get_tables', inputSchema: {} },
    ];
    const guard = new CapabilityQuotaGuard({
      hasAttachedFiles: true,
      artifactTurnId: 'turn-batch-cap',
      mcpTools: noisyTools,
    });

    guard.beginBatch();
    for (let i = 0; i < 4; i++) {
      await guard.afterOutcome({
        name: 'etl__etl_query',
        rawName: 'etl_query',
        displayName: 'etl.etl_query',
        provider: 'etl',
        args: { sql: `SELECT ${i}` },
        status: EStepExecutionStatus.SUCCESS,
        rawText: '{"exitCode":0,"rows":[]}',
        preparedFeed: 'ok',
      });
    }
    guard.commitBatch();

    guard.beginBatch();
    for (let i = 0; i < 3; i++) {
      expect(
        await guard.beforeExecute({
          name: 'etl__etl_query',
          rawName: 'etl_query',
          displayName: 'etl.etl_query',
          provider: 'etl',
          args: { sql: `SELECT b2-${i}` },
        }),
      ).toBeNull();
      await guard.afterOutcome({
        name: 'etl__etl_query',
        rawName: 'etl_query',
        displayName: 'etl.etl_query',
        provider: 'etl',
        args: { sql: `SELECT b2-${i}` },
        status: EStepExecutionStatus.SUCCESS,
        rawText: '{"exitCode":0,"rows":[]}',
        preparedFeed: 'ok',
      });
    }
    guard.commitBatch();

    // Đạt 7/10 (readonly reserve = 3): chặn etl_query nhưng gợi ý etl_transform và vẫn cho chạy etl_transform
    const blockedQuery = await guard.beforeExecute({
      name: 'etl__etl_query',
      rawName: 'etl_query',
      displayName: 'etl.etl_query',
      provider: 'etl',
      args: { sql: 'SELECT 8' },
    });
    expect(blockedQuery?.rejectMessage).toContain('giới hạn 7 lượt thực thi trong phiên này');
    expect(blockedQuery?.rejectMessage).toContain('etl__etl_transform');
    expect(blockedQuery?.rejectMessage).not.toContain('list_emails');
    expect(blockedQuery?.rejectMessage).not.toContain('list_repositories');
    expect(blockedQuery?.rejectMessage).not.toContain('get_tables');

    const allowTransform = await guard.beforeExecute({
      name: 'etl__etl_transform',
      rawName: 'etl_transform',
      displayName: 'etl.etl_transform',
      provider: 'etl',
      args: { sql: 'SELECT * FROM inv' },
    });
    expect(allowTransform).toBeNull();
  });
});
