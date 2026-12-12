import { RpcException } from '@nestjs/microservices';
import { ECheckpointKind } from '@agent/core/constants';
import {
  CheckpointResponseDto,
  OrchestrationCheckpointStatus,
} from '../../../contracts/dtos/checkpoint.dto';
import {
  resolveElicitClaimUpdate,
  validateAndMergeElicitedArgs,
} from './elicitation-validation.util';

describe('elicitation-validation.util (AC-3)', () => {
  const buildCheckpoint = (): CheckpointResponseDto => ({
    id: 'cp-elicit-1',
    replyMessageId: 'msg-elicit-1',
    userId: 'user-1',
    botUserId: 'bot-1',
    channelId: 'conv-1',
    workspaceId: 'ws-1',
    channelType: 'web',
    originalPrompt: 'Nạp dữ liệu vào Google Sheets',
    pendingTool: {
      provider: 'google_sheets',
      name: 'append_row',
      args: { spreadsheetId: 'sheet-1' },
    },
    pendingTask: 'Bổ sung tham số cho google_sheets.append_row',
    kind: ECheckpointKind.ELICITATION,
    elicitationSpec: {
      message: 'Nhập tham số còn thiếu',
      source: 'schema',
      fields: [
        {
          name: 'sheetName',
          label: 'Tên sheet',
          type: 'string',
          required: true,
        },
        {
          name: 'rowCount',
          label: 'Số dòng',
          type: 'integer',
          required: true,
        },
        {
          name: 'dryRun',
          label: 'Chạy thử',
          type: 'boolean',
          required: false,
        },
        {
          name: 'mode',
          label: 'Chế độ',
          type: 'enum',
          required: false,
          enumValues: ['append', 'overwrite'],
        },
      ],
    },
    roundsSoFar: [],
    remainingSteps: [],
    history: [],
    status: OrchestrationCheckpointStatus.PENDING,
    expiresAt: new Date(Date.now() + 60_000),
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('TC-07: coerces primitive values and merges only whitelisted fields into pendingTool.args', () => {
    const merged = validateAndMergeElicitedArgs(buildCheckpoint(), {
      sheetName: 'Orders_2026',
      rowCount: '15',
      dryRun: 'true',
      mode: 'append',
    });

    expect(merged).toEqual({
      provider: 'google_sheets',
      name: 'append_row',
      args: {
        spreadsheetId: 'sheet-1',
        sheetName: 'Orders_2026',
        rowCount: 15,
        dryRun: true,
        mode: 'append',
      },
    });
  });

  it('TC-08: rejects unknown keys outside elicitationSpec.fields whitelist', () => {
    const payload = JSON.parse(
      '{"sheetName":"Orders","rowCount":1,"extraInjected":"bad"}',
    ) as Record<string, unknown>;

    expect(() => validateAndMergeElicitedArgs(buildCheckpoint(), payload)).toThrow(
      RpcException,
    );
  });

  it('TC-08: rejects missing required field, invalid integer, invalid boolean, or invalid enum', () => {
    expect(() =>
      validateAndMergeElicitedArgs(buildCheckpoint(), {
        sheetName: '  ',
        rowCount: 5,
      }),
    ).toThrow(RpcException);

    expect(() =>
      validateAndMergeElicitedArgs(buildCheckpoint(), {
        sheetName: 'Orders',
        rowCount: '3.14',
      }),
    ).toThrow(RpcException);

    expect(() =>
      validateAndMergeElicitedArgs(buildCheckpoint(), {
        sheetName: 'Orders',
        rowCount: 3,
        dryRun: 'maybe',
      }),
    ).toThrow(RpcException);

    expect(() =>
      validateAndMergeElicitedArgs(buildCheckpoint(), {
        sheetName: 'Orders',
        rowCount: 3,
        mode: 'delete_all',
      }),
    ).toThrow(RpcException);
  });

  it('TC-08: throws RpcException when checkpoint has no elicitationSpec or pendingTool', () => {
    const broken = { ...buildCheckpoint(), elicitationSpec: null };

    expect(() =>
      validateAndMergeElicitedArgs(broken, { sheetName: 'Orders', rowCount: 3 }),
    ).toThrow(RpcException);
  });

  describe('resolveElicitClaimUpdate with pendingTool = null (AC-10)', () => {
    it('TC-08: validates whitelist fields and persists submittedValues into updatedElicitationSpec when pendingTool is null', () => {
      const llmPromptCp: CheckpointResponseDto = {
        ...buildCheckpoint(),
        pendingTool: null,
        elicitationSpec: {
          message: 'Cho biết spreadsheetId và tab',
          source: 'llm_prompt',
          fields: [
            { name: 'spreadsheetId', label: 'ID Bảng tính', type: 'string', required: true },
            { name: 'rowCount', label: 'Số dòng', type: 'integer', required: false },
          ],
        },
      };

      const update = resolveElicitClaimUpdate(llmPromptCp, {
        spreadsheetId: 'sheet-abc',
        rowCount: '3',
      });

      expect(update.updatedPendingTool).toBeUndefined();
      expect(update.updatedElicitationSpec).toEqual({
        ...llmPromptCp.elicitationSpec,
        submittedValues: {
          spreadsheetId: 'sheet-abc',
          rowCount: 3,
        },
      });
    });

    it('TC-09: rejects unknown keys, missing required field, or invalid type when pendingTool is null', () => {
      const llmPromptCp: CheckpointResponseDto = {
        ...buildCheckpoint(),
        pendingTool: null,
        elicitationSpec: {
          message: 'Nhập số dòng',
          source: 'llm_prompt',
          fields: [{ name: 'rowCount', label: 'Số dòng', type: 'integer', required: true }],
        },
      };

      expect(() =>
        resolveElicitClaimUpdate(llmPromptCp, { rowCount: 3, unexpectedKey: 'bad' }),
      ).toThrow(RpcException);
      expect(() => resolveElicitClaimUpdate(llmPromptCp, { rowCount: '3.14' })).toThrow(
        RpcException,
      );
      expect(() => resolveElicitClaimUpdate(llmPromptCp, {})).toThrow(RpcException);
    });
  });
});
