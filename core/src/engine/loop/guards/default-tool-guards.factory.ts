import type { McpToolDto } from '../../../contracts/dtos/mcp.dto';
import type { RunReactLoopRequestDto } from '../../../contracts/dtos/react-loop.dto';
import type { IToolExecutionGuard } from '../../../contracts/engine/tool-execution-guard.interface';
import type { IArtifactTmpManager } from '../../../contracts/storage/artifact-tmp.interface';
import { ArtifactPreflightGuard } from './artifact-preflight.guard';
import { CapabilityQuotaGuard } from './capability-quota.guard';

export function resolveTurnArtifactId(
  dto: Pick<RunReactLoopRequestDto, 'artifactTurnId' | 'messageId'>,
): string {
  return dto.artifactTurnId || dto.messageId || 'turn-default';
}

export function createDefaultToolGuards(options: {
  readonly dto: Pick<
    RunReactLoopRequestDto,
    'hasAttachedFiles' | 'artifactTurnId' | 'messageId'
  >;
  readonly mcpTools: readonly McpToolDto[];
  readonly tmpManager?: IArtifactTmpManager;
}): readonly IToolExecutionGuard[] {
  const artifactTurnId = resolveTurnArtifactId(options.dto);
  return [
    new ArtifactPreflightGuard(artifactTurnId, options.tmpManager),
    new CapabilityQuotaGuard({
      hasAttachedFiles: Boolean(options.dto.hasAttachedFiles),
      artifactTurnId,
      mcpTools: options.mcpTools,
      tmpManager: options.tmpManager,
    }),
  ];
}
