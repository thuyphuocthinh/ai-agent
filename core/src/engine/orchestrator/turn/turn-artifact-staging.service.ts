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
import type { ITurnAttachmentRef } from '../../../contracts/queue/job-data.interface';
import {
  ARTIFACT_TMP_MANAGER,
  type IArtifactTmpManager,
  type IStagedTurnFileInfo,
} from '../../../contracts/storage/artifact-tmp.interface';
import {
  type IStorageService,
  type IStoredBinaryFile,
  STORAGE_SERVICE,
} from '../../../contracts/storage/storage.interface';
import { readUrlSafely } from '../../../infrastructure/tools/openapi/ssrf-safe-http-reader.util';
import { buildTurnAttachmentsPromptBlock } from './utils/turn-attachment-prompt.util';

const LOCAL_STORAGE_URL_PATTERN = /\/api\/storage\/local\/(.+)$/;

type StagedFileWritePlan = {
  originalName: string;
  safeFilename: string;
  buffer: Buffer;
  mimeType: string;
};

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
  ) {}

  async stageAndBuildPromptBlock(
    turnId: string,
    files?: readonly ITurnAttachmentRef[],
  ): Promise<string> {
    const staged = await this.stageFilesForTurn(turnId, files);
    return buildTurnAttachmentsPromptBlock(turnId, staged);
  }

  async stageFilesForTurn(
    turnId: string,
    files?: readonly ITurnAttachmentRef[],
  ): Promise<IStagedTurnFileInfo[]> {
    if (!files || files.length === 0 || !this.tmpManager?.saveBinaryFile) {
      return [];
    }

    const bounded = files.slice(0, ATTACHMENT_CONSTANTS.MAX_FILES_PER_TURN);
    const fetched = await Promise.all(
      bounded.map((ref) => this.fetchAndValidateBuffer(ref)),
    );

    const usedNames = new Set<string>();
    const plans = bounded.map((ref, idx) =>
      this.prepareStagePlan(ref, fetched[idx]!, usedNames),
    );

    return Promise.all(
      plans.map((plan) => this.persistStagedFile(turnId, plan)),
    );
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
  ): Promise<IStagedTurnFileInfo> {
    await this.tmpManager!.saveBinaryFile!(turnId, plan.safeFilename, plan.buffer);
    const sanitizedTurnId = path.basename(this.tmpManager!.getTurnDir(turnId));

    const previewLines = isTextPreviewableMime(
      plan.mimeType,
      ATTACHMENT_CONSTANTS.TEXT_PREVIEW_MIME_PREFIXES,
    )
      ? extractTextPreviewLines(plan.buffer, ATTACHMENT_CONSTANTS.TEXT_PREVIEW_MAX_LINES)
      : undefined;

    return {
      originalName: plan.originalName,
      savedFilename: plan.safeFilename,
      containerPath: `/tmp/artifacts/${sanitizedTurnId}/${plan.safeFilename}`,
      mimeType: plan.mimeType,
      byteSize: plan.buffer.length,
      previewLines,
    };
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
