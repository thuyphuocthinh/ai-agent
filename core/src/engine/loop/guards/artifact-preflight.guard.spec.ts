import type { IArtifactTmpManager } from '../../../contracts/storage/artifact-tmp.interface';
import { ArtifactPreflightGuard } from './artifact-preflight.guard';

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

describe('ArtifactPreflightGuard', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('AC-26: trả null trong O(1) và không gọi tmpManager cho non-artifact tool', async () => {
    const listTurnFiles = jest.fn<Promise<string[]>, [string]>().mockResolvedValue([]);
    const guard = new ArtifactPreflightGuard(
      'turn-sql-1',
      createTypedTmpManager(listTurnFiles),
    );

    const rejection = await guard.beforeExecute({
      name: 'sql_server__execute_query',
      rawName: 'execute_query',
      displayName: 'sql_server.execute_query',
      provider: 'sql_server',
      args: { query: 'SELECT 1' },
    });

    expect(rejection).toBeNull();
    expect(listTurnFiles).not.toHaveBeenCalled();
  });

  it('AC-26: trả IToolGuardRejection trước HITL/exec khi artifact đầu vào bị thiếu', async () => {
    const listTurnFiles = jest
      .fn<Promise<string[]>, [string]>()
      .mockResolvedValue(['manifest.json']);
    const guard = new ArtifactPreflightGuard(
      'turn-etl-1',
      createTypedTmpManager(listTurnFiles),
    );

    const rejection = await guard.beforeExecute({
      name: 'google_drive__upload_artifact_file',
      rawName: 'upload_artifact_file',
      displayName: 'google_drive.upload_artifact_file',
      provider: 'google_drive',
      args: { turnId: 'turn-etl-1', filePath: 'error_rows.csv' },
    });

    expect(rejection).not.toBeNull();
    expect(rejection?.rejectMessage).toContain('[THIẾU ARTIFACT ĐẦU VÀO]');
    expect(rejection?.rejectMessage).toContain('error_rows.csv');
    expect(listTurnFiles).toHaveBeenCalledWith('turn-etl-1');
  });

  it('AC-26: cho qua khi artifact đầu vào tồn tại trong thư mục turn', async () => {
    const listTurnFiles = jest
      .fn<Promise<string[]>, [string]>()
      .mockResolvedValue(['manifest.json', 'error_rows.csv']);
    const guard = new ArtifactPreflightGuard(
      'turn-etl-1',
      createTypedTmpManager(listTurnFiles),
    );

    const rejection = await guard.beforeExecute({
      name: 'google_drive__upload_artifact_file',
      rawName: 'upload_artifact_file',
      displayName: 'google_drive.upload_artifact_file',
      provider: 'google_drive',
      args: { turnId: 'turn-etl-1', filePath: 'error_rows.csv' },
    });

    expect(rejection).toBeNull();
  });
});
