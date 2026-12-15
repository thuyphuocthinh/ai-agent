import * as path from 'path';
import {
  ORCHESTRATION_CONSTANTS,
  DIRECT_TO_DISK_OFFLOAD_NOTE,
} from '../../../constants';
import {
  IArtifactTmpManager,
  OffloadPayloadOptions,
  SaveToTmpEnvelopeDto,
} from '../../../contracts/storage/artifact-tmp.interface';

async function resolveUniqueFilename(
  turnId: string,
  baseSlug: string,
  ext: string,
  tmpManager: IArtifactTmpManager,
): Promise<string> {
  const defaultName = `${baseSlug}.${ext}`;
  const existing = new Set(await tmpManager.listTurnFiles(turnId));
  if (!existing.has(defaultName)) {
    return defaultName;
  }
  let index = 2;
  while (existing.has(`${baseSlug}_${index}.${ext}`)) {
    index += 1;
  }
  return `${baseSlug}_${index}.${ext}`;
}

function buildOffloadEnvelope(
  turnId: string,
  filename: string,
  savedPath: string,
  byteSize: number,
  recordCount: number,
  sample: unknown[],
  tmpManager: IArtifactTmpManager,
): string {
  const sanitizedTurnId = path.basename(tmpManager.getTurnDir(turnId));
  const envelope: SaveToTmpEnvelopeDto = {
    status: 'saved_to_tmp',
    filename,
    containerPath: `/tmp/artifacts/${sanitizedTurnId}/${filename}`,
    path: savedPath,
    recordCount,
    byteSize,
    sample,
    note: DIRECT_TO_DISK_OFFLOAD_NOTE,
  };
  return JSON.stringify(envelope);
}

/**
 * Xử lý offload dữ liệu lớn trực tiếp ra ổ đĩa tạm an toàn (Direct-to-Disk).
 */
export async function tryOffloadPayloadToDisk(
  toolName: string,
  rawText: string,
  turnId: string,
  tmpManager?: IArtifactTmpManager,
  thresholdChars: number = ORCHESTRATION_CONSTANTS.DIRECT_TO_DISK_CHAR_THRESHOLD,
  options?: OffloadPayloadOptions,
): Promise<string | null> {
  if (!tmpManager || rawText.length <= thresholdChars) {
    return null;
  }

  const safeToolSlug = toolName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const baseSlug = `source_${safeToolSlug}`;

  try {
    const parsed = JSON.parse(rawText);
    const filename = await resolveUniqueFilename(
      turnId,
      baseSlug,
      'json',
      tmpManager,
    );
    const savedPath = await tmpManager.saveJsonToFile(turnId, filename, parsed);
    const recordCount = Array.isArray(parsed) ? parsed.length : 1;
    const sample = Array.isArray(parsed) ? parsed.slice(0, 2) : [parsed];

    return buildOffloadEnvelope(
      turnId,
      filename,
      savedPath,
      rawText.length,
      recordCount,
      sample,
      tmpManager,
    );
  } catch {
    if (!options || !options.allowRawTextOffload || !tmpManager.saveBinaryFile) {
      return null;
    }
    const filename = await resolveUniqueFilename(
      turnId,
      baseSlug,
      'txt',
      tmpManager,
    );
    const savedPath = await tmpManager.saveBinaryFile(
      turnId,
      filename,
      Buffer.from(rawText, 'utf8'),
    );
    const previewLines = rawText.split(/\r?\n/).slice(0, 5);

    return buildOffloadEnvelope(
      turnId,
      filename,
      savedPath,
      rawText.length,
      previewLines.length,
      previewLines,
      tmpManager,
    );
  }
}
