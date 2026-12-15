import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ECheckpointKind } from '@agent/core/constants';
import { IProcessAiTriggerJobData } from '@agent/core/infrastructure/queue';
import { ArtifactTmpManagerService } from '../../infrastructure/storage/artifact-tmp-manager.service';
import type { CheckpointResponseDto } from '../../contracts/dtos/checkpoint.dto';
import { CheckpointPauseService } from './checkpoint-pause.service';
import { ApprovalExecutionService } from './approval-execution.service';
import { MessageClientService } from '../streaming/message-client.service';
import { AgentStreamService } from '../streaming/agent-stream.service';
import { CheckpointService } from './checkpoint.service';
import { AgentCancellationService } from '../cancellation/agent-cancellation.service';
import type { IExecutionEngineRegistry } from '../../contracts/engine/execution-engine.interface';
import type { IToolProvider } from '../../contracts';

jest.mock('@agent/core/common', () => ({ extractTextFromMcpResult: jest.fn() }));

describe('HITL + 24h Artifact Pinning Integration', () => {
  let tmpBaseDir: string;
  let tmpManager: ArtifactTmpManagerService;

  const createInMemoryCheckpointHarness = () => {
    let saved: CheckpointResponseDto | undefined;
    const messageClient = {
      createMessage: jest.fn().mockResolvedValue({ id: 'approval-msg-1' }),
      updateMessage: jest.fn().mockResolvedValue(undefined),
      tryUpdateMessage: jest.fn().mockResolvedValue(undefined),
    };
    const checkpointService = {
      create: jest.fn(async (req) => {
        saved = {
          id: 'cp-pin-1',
          kind: ECheckpointKind.APPROVAL,
          status: 'APPROVED',
          ...req,
        } as unknown as CheckpointResponseDto;
      }),
      findById: jest.fn(async () => saved ?? null),
      claimExecution: jest.fn().mockResolvedValue({ claimed: true }),
    };
    return {
      getSaved: () => saved,
      messageClient,
      checkpointService,
    };
  };

  beforeEach(() => {
    tmpBaseDir = path.join(
      os.tmpdir(),
      `hitl-pin-int-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    process.env.ARTIFACTS_DIR = tmpBaseDir;
    tmpManager = new ArtifactTmpManagerService();
  });

  afterEach(async () => {
    tmpManager.onModuleDestroy();
    delete process.env.ARTIFACTS_DIR;
    if (fs.existsSync(tmpBaseDir)) {
      await fs.promises.rm(tmpBaseDir, { recursive: true, force: true });
    }
  });

  it('pins turn artifacts across 24h pause, preserves files across cleanExpiredDirs, and cleans up after resume', async () => {
    const artifactTurnId = 'turn-etl-pin-1';
    await tmpManager.saveBinaryFile(artifactTurnId, 'orders.csv', Buffer.from('id,amount\n1,500\n'));
    const harness = createInMemoryCheckpointHarness();
    const pauseService = new CheckpointPauseService(
      harness.messageClient as unknown as MessageClientService,
      harness.checkpointService as unknown as CheckpointService,
      { callTool: jest.fn() } as unknown as IToolProvider,
      undefined,
      tmpManager,
    );

    const triggerData: IProcessAiTriggerJobData = {
      userId: 'user-1',
      channelId: 'chan-1',
      workspaceId: 'ws-1',
      messageId: 'trigger-1',
      botUserId: 'bot-1',
      channelType: 'direct',
      artifactTurnId,
    };
    await pauseService.pauseForApproval(triggerData, 'Chuẩn hóa orders.csv', [], [], [], {
      approvalRequired: { provider: 'google_sheets', name: 'batch_update_values', args: { spreadsheetId: 's1' } },
      task: 'Ghi sheet',
      toolCalls: [],
    });

    const turnDir = tmpManager.getTurnDir(artifactTurnId);
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(turnDir, twoHoursAgo, twoHoursAgo);
    expect(await tmpManager.cleanExpiredDirs(60 * 60 * 1000)).toBe(0);
    expect(await tmpManager.listTurnFiles(artifactTurnId)).toEqual(['orders.csv']);
    expect(harness.getSaved()?.turnContext?.artifactTurnId).toBe(artifactTurnId);

    let resumedTurnId: string | undefined;
    const engineRegistry = {
      get: jest.fn().mockReturnValue({
        id: 'autonomous',
        resume: jest.fn(async (cp: CheckpointResponseDto) => {
          resumedTurnId = cp.turnContext?.artifactTurnId;
          return { content: 'Hoàn tất sau duyệt' };
        }),
      }),
    } as unknown as IExecutionEngineRegistry;

    const executionService = new ApprovalExecutionService(
      harness.messageClient as unknown as MessageClientService,
      { emitStep: jest.fn().mockResolvedValue(undefined) } as unknown as AgentStreamService,
      harness.checkpointService as unknown as CheckpointService,
      { startTurn: jest.fn().mockResolvedValue(undefined) } as unknown as AgentCancellationService,
      engineRegistry,
      undefined,
      undefined,
      undefined,
      undefined,
      tmpManager,
    );
    await executionService.processApprovalJob({ checkpointId: 'cp-pin-1', userId: 'user-1' });
    expect(resumedTurnId).toBe(artifactTurnId);
    expect(fs.existsSync(turnDir)).toBe(false);
  });

  it('preserves artifacts if a newer checkpoint re-pins the directory during resume', async () => {
    const artifactTurnId = 'turn-double-pause';
    await tmpManager.saveJsonToFile(artifactTurnId, 'source_sql.json', [{ id: 1 }]);
    await tmpManager.pinTurnDir(artifactTurnId, 60_000, 'approval-old');

    await tmpManager.pinTurnDir(artifactTurnId, 60_000, 'approval-new');
    await tmpManager.cleanTurnDirIfUnpinned(artifactTurnId, 'approval-old');

    expect(await tmpManager.listTurnFiles(artifactTurnId)).toEqual(['source_sql.json']);
  });
});
