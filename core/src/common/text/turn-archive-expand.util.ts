import * as path from 'node:path';
import { ATTACHMENT_CONSTANTS } from '@agent/core/constants';
import type {
  ExpandedZipResult,
  StagedFileWritePlan,
} from '../../contracts/storage/tabular-manifest.interface';
import {
  deduplicateAttachmentFilename,
  sanitizeAttachmentFilename,
} from './attachment-file.util';
import { extractZipBufferEntriesAsync } from './tabular-xlsx-zip.util';

function isIgnoredEntry(normalized: string): boolean {
  const base = path.posix.basename(normalized);
  return (
    normalized.startsWith('__MACOSX/') ||
    normalized.includes('/__MACOSX/') ||
    base === '.DS_Store' ||
    base.startsWith('._')
  );
}

function isUnsafeEntry(normalized: string): boolean {
  if (!normalized || normalized.endsWith('/')) return true;
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return true;
  return normalized.split('/').some((seg) => seg === '..' || seg === '.');
}

export async function expandZipBufferToPlans(
  archiveName: string,
  zipBuffer: Buffer,
  usedNames: Set<string>,
): Promise<ExpandedZipResult> {
  const rawEntries = await extractZipBufferEntriesAsync(
    zipBuffer,
    (entryName) => !entryName.endsWith('/'),
    ATTACHMENT_CONSTANTS.MAX_FILE_BYTES,
  );

  const plans: StagedFileWritePlan[] = [];
  let skippedCount = 0;

  for (const [entryName, entryBuf] of rawEntries) {
    const normalized = entryName.replace(/\\/g, '/').trim();
    if (isIgnoredEntry(normalized)) continue;

    const ext = path.posix.extname(normalized).replace('.', '').toLowerCase();
    const supported = ext && ext !== 'zip' && ext in ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION;
    if (isUnsafeEntry(normalized) || !supported || entryBuf.length === 0) {
      skippedCount += 1;
      continue;
    }
    if (plans.length >= ATTACHMENT_CONSTANTS.MAX_ZIP_ENTRIES) {
      skippedCount += 1;
      continue;
    }

    const rawBase = path.posix.basename(normalized);
    const safeFilename = deduplicateAttachmentFilename(
      usedNames,
      sanitizeAttachmentFilename(rawBase, ext),
    );
    const resolvedMime = ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION[ext];
    plans.push({
      originalName: `${archiveName}:${rawBase}`,
      safeFilename,
      buffer: entryBuf,
      mimeType: resolvedMime || 'application/octet-stream',
    });
  }

  let warning: string | undefined;
  if (skippedCount > 0) {
    warning = `Gói "${archiveName}" đã bỏ qua ${skippedCount} mục không hợp lệ hoặc vượt giới hạn ${ATTACHMENT_CONSTANTS.MAX_ZIP_ENTRIES} file.`;
  }
  return { plans, skippedCount, warning };
}

type ArchiveExpanderFn = (
  archiveName: string,
  buffer: Buffer,
  usedNames: Set<string>,
) => Promise<ExpandedZipResult>;

const ARCHIVE_EXPANDERS: Readonly<Record<string, ArchiveExpanderFn>> = {
  zip: expandZipBufferToPlans,
};

export async function expandStagedPlans(
  rawPlans: readonly StagedFileWritePlan[],
  usedNames: Set<string>,
): Promise<ExpandedZipResult> {
  const expanded: StagedFileWritePlan[] = [];
  const warnings: string[] = [];
  let skippedCount = 0;

  for (const plan of rawPlans) {
    const ext = path.posix.extname(plan.safeFilename).replace('.', '').toLowerCase();
    const expander = ARCHIVE_EXPANDERS[ext];
    if (!expander) {
      expanded.push(plan);
      continue;
    }
    const result = await expander(plan.originalName, plan.buffer, usedNames);
    for (const child of result.plans) {
      expanded.push(child);
    }
    skippedCount += result.skippedCount;
    if (result.warning) {
      warnings.push(result.warning);
    }
  }

  let warning: string | undefined;
  if (warnings.length > 0) {
    warning = warnings.join(' ');
  }
  return { plans: expanded, skippedCount, warning };
}
