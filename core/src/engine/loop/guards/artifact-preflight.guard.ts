import type {
  IToolExecutionGuard,
  IToolGuardContext,
  IToolGuardRejection,
} from '../../../contracts/engine/tool-execution-guard.interface';
import type { IArtifactTmpManager } from '../../../contracts/storage/artifact-tmp.interface';
import { checkMissingRequiredArtifact } from '../utils/artifact-preflight.util';

/**
 * Guard đơn nhiệm: kiểm tra sự tồn tại của file artifact đầu vào trước khi thực thi
 * hoặc đẩy lệnh lên HITL (tránh lỗi ENOENT sau khi người dùng đã bấm Approve).
 */
export class ArtifactPreflightGuard implements IToolExecutionGuard {
  constructor(
    private readonly fallbackTurnId: string,
    private readonly tmpManager?: IArtifactTmpManager,
  ) {}

  async beforeExecute(
    context: IToolGuardContext,
  ): Promise<IToolGuardRejection | null> {
    const missingArtifactMsg = await checkMissingRequiredArtifact({
      rawName: context.rawName,
      displayName: context.displayName,
      args: context.args,
      fallbackTurnId: this.fallbackTurnId,
      tmpManager: this.tmpManager,
    });
    if (!missingArtifactMsg) {
      return null;
    }
    return {
      rejectMessage: missingArtifactMsg,
      logReason: `TRƯỚC thực thi/HITL: ${missingArtifactMsg}`,
    };
  }
}
