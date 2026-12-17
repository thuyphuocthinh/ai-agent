import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import * as path from 'path';
import { ATTACHMENT_CONSTANTS } from '@agent/core/constants';
import {
  deduplicateAttachmentFilename,
  extractTextPreviewLines,
  inferAttachmentExtension,
  isTextPreviewableMime,
  sanitizeAttachmentFilename,
} from '../../../common/text/attachment-file.util';
import {
  profileTabularFileAsync,
  resolveTabularFormat,
} from '../../../common/text/tabular-schema-profiler.util';
import type { ITurnAttachmentRef } from '../../../contracts/queue/job-data.interface';
import {
  ARTIFACT_TMP_MANAGER,
  type IArtifactTmpManager,
  type IStagedTurnFileInfo,
} from '../../../contracts/storage/artifact-tmp.interface';
import type {
  StagedFileWritePlan,
  TabularFileSchemaSummary,
  TurnBatchManifest,
} from '../../../contracts/storage/tabular-manifest.interface';
import {
  type IStorageService,
  type IStoredBinaryFile,
  STORAGE_SERVICE,
} from '../../../contracts/storage/storage.interface';
import {
  type ITabularProfiler,
  TABULAR_PROFILER,
} from '../../../contracts/storage/tabular-profiler.interface';
import { readUrlSafely } from '../../../infrastructure/tools/openapi/ssrf-safe-http-reader.util';
import { mapWithConcurrencyLimit } from '../../../common/async/bounded-concurrency.util';
import { expandStagedPlans } from '../../../common/text/turn-archive-expand.util';
import { buildTurnAttachmentsPromptBlock } from './utils/turn-attachment-prompt.util';

const LOCAL_STORAGE_URL_PATTERN = /\/api\/storage\/local\/([^?#]+)/;
const MAX_CONCURRENT_STAGING_FILES = 2;

@Injectable()
export class TurnArtifactStagingService {
  private readonly logger = new Logger(TurnArtifactStagingService.name);

  constructor(
    @Optional()
    @Inject(ARTIFACT_TMP_MANAGER)
    private readonly tmpManager?: IArtifactTmpManager,
    @Optional()
    @Inject(STORAGE_SERVICE)
    private readonly storageService?: IStorageService,
    @Optional()
    @Inject(TABULAR_PROFILER)
    private readonly tabularProfiler?: ITabularProfiler,
  ) {}

  async stageAndBuildPromptBlock(
    turnId: string,
    files?: readonly ITurnAttachmentRef[],
  ): Promise<string> {
    const { staged, warning } = await this.stageBatchInternal(turnId, files);
    return buildTurnAttachmentsPromptBlock(turnId, staged, warning);
  }

  async stageFilesForTurn(
    turnId: string,
    files?: readonly ITurnAttachmentRef[],
  ): Promise<IStagedTurnFileInfo[]> {
    const { staged } = await this.stageBatchInternal(turnId, files);
    return staged;
  }

  private async stageBatchInternal(
    turnId: string,
    files?: readonly ITurnAttachmentRef[],
  ): Promise<{ staged: IStagedTurnFileInfo[]; warning?: string }> {
    const tmpManager = this.tmpManager;
    if (!files || files.length === 0 || !tmpManager || !tmpManager.saveBinaryFile) {
      return { staged: [] };
    }
    const saveBinaryFile = tmpManager.saveBinaryFile.bind(tmpManager);

    const bounded = files.slice(0, ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN);
    const omittedFileCount = Math.max(0, files.length - bounded.length);
    let warning: string | undefined;
    if (omittedFileCount > 0) {
      warning = `Đã bỏ qua ${omittedFileCount} file vượt giới hạn ${ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN} file/lượt.`;
      this.logger.warn(warning);
    }
    const fetchedPairs = await mapWithConcurrencyLimit(
      bounded,
      MAX_CONCURRENT_STAGING_FILES,
      async (ref) => ({
        ref,
        payload: await this.fetchAndValidateBuffer(ref),
      }),
    );
    const totalBytes = fetchedPairs.reduce(
      (sum, pair) => sum + pair.payload.buffer.length,
      0,
    );
    if (totalBytes > ATTACHMENT_CONSTANTS.MAX_TOTAL_FILE_BYTES_PER_TURN) {
      throw new Error('Tổng dung lượng batch file đính kèm vượt quá giới hạn 50MB/lượt.');
    }

    const usedNames = new Set<string>();
    const rawPlans = fetchedPairs.map((pair) =>
      this.prepareStagePlan(pair.ref, pair.payload, usedNames),
    );
    const expanded = await expandStagedPlans(rawPlans, usedNames);
    const plans = expanded.plans;
    const stagedTotalBytes = plans.reduce((sum, item) => sum + item.buffer.length, 0);
    if (stagedTotalBytes > ATTACHMENT_CONSTANTS.MAX_TOTAL_FILE_BYTES_PER_TURN) {
      throw new Error('Tổng dung lượng batch file đính kèm vượt quá giới hạn 50MB/lượt.');
    }
    if (expanded.warning) {
      warning = warning ? `${warning} ${expanded.warning}` : expanded.warning;
    }

    const staged = await mapWithConcurrencyLimit(
      plans,
      MAX_CONCURRENT_STAGING_FILES,
      (plan) => this.persistStagedFile(turnId, plan, tmpManager, saveBinaryFile),
    );
    await this.writeTurnBatchManifest(
      turnId,
      staged,
      stagedTotalBytes,
      omittedFileCount,
      warning,
    );
    return { staged, warning };
  }

  private async writeTurnBatchManifest(
    turnId: string,
    staged: readonly IStagedTurnFileInfo[],
    totalBytes: number,
    omittedFileCount: number,
    warning?: string,
  ): Promise<void> {
    if (staged.length === 0 || !this.tmpManager || !this.tmpManager.saveJsonToFile) {
      return;
    }
    const manifest: TurnBatchManifest = {
      turnId,
      generatedAt: new Date().toISOString(),
      totalFiles: staged.length,
      totalBytes,
      files: staged.map((item) => ({
        originalName: item.originalName,
        savedFilename: item.savedFilename,
        containerPath: item.containerPath,
        mimeType: item.mimeType,
        byteSize: item.byteSize,
        ...(item.schema ? { schema: item.schema } : {}),
      })),
    };
    if (omittedFileCount > 0) {
      manifest.omittedFileCount = omittedFileCount;
    }
    if (warning) {
      manifest.warning = warning;
    }
    try {
      await this.tmpManager.saveJsonToFile(
        turnId,
        ATTACHMENT_CONSTANTS.MANIFEST_FILENAME,
        manifest,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Không thể ghi ${ATTACHMENT_CONSTANTS.MANIFEST_FILENAME}: ${(err as Error).message}`,
      );
    }
  }

  private prepareStagePlan(
    ref: ITurnAttachmentRef,
    payload: IStoredBinaryFile,
    usedNames: Set<string>,
  ): StagedFileWritePlan {
    const ext = inferAttachmentExtension(
      ref,
      ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION,
      payload.contentType,
    );
    const originalName = sanitizeAttachmentFilename(ref.name ?? ref.url, ext);
    const safeFilename = deduplicateAttachmentFilename(usedNames, originalName);
    const mimeType =
      payload.contentType && payload.contentType !== 'application/octet-stream'
        ? payload.contentType
        : ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION[ext] ?? 'application/octet-stream';

    return { originalName, safeFilename, buffer: payload.buffer, mimeType };
  }

  private async persistStagedFile(
    turnId: string,
    plan: StagedFileWritePlan,
    tmpManager: IArtifactTmpManager,
    saveBinaryFile: (
      turnId: string,
      filename: string,
      buffer: Buffer,
    ) => Promise<string>,
  ): Promise<IStagedTurnFileInfo> {
    await saveBinaryFile(turnId, plan.safeFilename, plan.buffer);
    const sanitizedTurnId = path.basename(tmpManager.getTurnDir(turnId));

    const previewLines = isTextPreviewableMime(
      plan.mimeType,
      ATTACHMENT_CONSTANTS.TEXT_PREVIEW_MIME_PREFIXES,
    )
      ? extractTextPreviewLines(plan.buffer, ATTACHMENT_CONSTANTS.TEXT_PREVIEW_MAX_LINES)
      : undefined;

    const schema = await this.resolveFileSchema(turnId, plan);

    const staged: IStagedTurnFileInfo = {
      originalName: plan.originalName,
      savedFilename: plan.safeFilename,
      containerPath: `/tmp/artifacts/${sanitizedTurnId}/${plan.safeFilename}`,
      mimeType: plan.mimeType,
      byteSize: plan.buffer.length,
      previewLines,
    };
    if (schema) {
      staged.schema = schema;
    }
    return staged;
  }

  private async resolveFileSchema(
    turnId: string,
    plan: StagedFileWritePlan,
  ): Promise<TabularFileSchemaSummary | undefined> {
    if (resolveTabularFormat(plan.safeFilename, plan.mimeType) === 'other') {
      return undefined;
    }
    const sidecarSchema = await this.tabularProfiler?.profileFile({
      turnId,
      filename: plan.safeFilename,
      maxSampleRows: ATTACHMENT_CONSTANTS.SCHEMA_PREVIEW_SAMPLE_ROWS,
    });
    if (sidecarSchema) {
      return sidecarSchema;
    }
    return profileTabularFileAsync(
      plan.safeFilename,
      plan.mimeType,
      plan.buffer,
      ATTACHMENT_CONSTANTS.SCHEMA_PREVIEW_SAMPLE_ROWS,
    );
  }

  private async fetchAndValidateBuffer(
    ref: ITurnAttachmentRef,
  ): Promise<IStoredBinaryFile> {
    const resolved = await this.fetchFileBuffer(ref);
    if (resolved.buffer.length > ATTACHMENT_CONSTANTS.MAX_FILE_BYTES) {
      throw new Error(`File "${ref.name ?? ref.url}" vượt quá giới hạn 10MB.`);
    }
    return resolved;
  }

  private async fetchFileBuffer(
    ref: ITurnAttachmentRef,
  ): Promise<IStoredBinaryFile> {
    const localMatch = ref.url.match(LOCAL_STORAGE_URL_PATTERN);
    if (localMatch && this.storageService) {
      try {
        return await this.storageService.getFile(decodeURIComponent(localMatch[1]));
      } catch (err) {
        this.logger.warn(`Fallback sang SSRF fetch cho ${ref.url}: ${(err as Error).message}`);
      }
    }
    const buffer = await readUrlSafely(ref.url);
    return {
      buffer,
      contentType: ref.mimeType ?? 'application/octet-stream',
    };
  }
}
