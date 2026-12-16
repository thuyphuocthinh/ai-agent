import {
  ARTIFACT_CONTAINER_PATH_FORMAT_HINT,
  ARTIFACT_MISSING_INPUT_GUIDANCE,
  ARTIFACT_MISSING_INPUT_PREFIX,
} from '../../../constants/prompts';
import type { IArtifactTmpManager } from '../../../contracts/storage/artifact-tmp.interface';

const ARTIFACT_FILE_CONSUMER_REGEX =
  /^(?:upload|send|attach|export|publish)_artifact(?:_file)?$/i;

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isArtifactFileConsumerTool(rawName: string): boolean {
  return (
    rawName === 'upload_artifact_file' ||
    ARTIFACT_FILE_CONSUMER_REGEX.test(rawName)
  );
}

function parseArtifactReference(
  rawFileRef: string,
  args: Record<string, unknown>,
  fallbackTurnId: string,
): { turnId: string; filename: string } | { invalidReason: string } {
  if (rawFileRef.includes('..')) {
    return {
      invalidReason: `Đường dẫn artifact "${rawFileRef}" chứa ".." không hợp lệ.`,
    };
  }
  const slashNormalized = rawFileRef.replace(/\\/g, '/');
  if (slashNormalized.startsWith('/tmp/artifacts/')) {
    const rest = slashNormalized.slice('/tmp/artifacts/'.length);
    const sepIdx = rest.indexOf('/');
    if (sepIdx <= 0 || sepIdx === rest.length - 1) {
      return {
        invalidReason: `Path "${rawFileRef}" ${ARTIFACT_CONTAINER_PATH_FORMAT_HINT}`,
      };
    }
    return {
      turnId: rest.slice(0, sepIdx),
      filename: rest.slice(sepIdx + 1),
    };
  }

  const argTurnId =
    readNonEmptyString(args.turnId) ?? readNonEmptyString(args.turn_id);
  const resolvedTurnId =
    argTurnId && argTurnId.toLowerCase() !== 'current'
      ? argTurnId
      : fallbackTurnId;
  return {
    turnId: resolvedTurnId,
    filename: rawFileRef.replace(/^\.\/+/, ''),
  };
}

/**
 * Kiểm tra tiền điều kiện sự tồn tại của tệp artifact đầu vào (VD `error_rows.csv`,
 * `transformed_matrix.json`) trước khi đẩy lệnh lên HITL duyệt hoặc thực thi, tránh lỗi `ENOENT`
 * sau khi người dùng đã bấm Approve.
 */
export async function checkMissingRequiredArtifact(params: {
  rawName: string;
  displayName: string;
  args: Record<string, unknown>;
  fallbackTurnId: string;
  tmpManager?: IArtifactTmpManager;
}): Promise<string | null> {
  const { rawName, displayName, args, fallbackTurnId, tmpManager } = params;
  if (!tmpManager || typeof tmpManager.listTurnFiles !== 'function') {
    return null;
  }

  const payloadRef =
    readNonEmptyString(args.payloadFilePath) ??
    readNonEmptyString(args.payload_file_path);
  let fileRef = payloadRef;
  if (!fileRef && isArtifactFileConsumerTool(rawName)) {
    fileRef =
      readNonEmptyString(args.filePath) ?? readNonEmptyString(args.file_path);
  }
  if (!fileRef) {
    return null;
  }

  const parsed = parseArtifactReference(fileRef, args, fallbackTurnId);
  if ('invalidReason' in parsed) {
    return `[LỖI ĐƯỜNG DẪN ARTIFACT]: ${parsed.invalidReason}`;
  }

  if (parsed.filename.includes('/') || parsed.filename.includes('\\')) {
    if (typeof tmpManager.readRawFile === 'function') {
      try {
        await tmpManager.readRawFile(parsed.turnId, parsed.filename);
        return null;
      } catch {
        return `${ARTIFACT_MISSING_INPUT_PREFIX} Tệp "${parsed.filename}" không có cho "${displayName}" ở /tmp/artifacts/${parsed.turnId}/. ${ARTIFACT_MISSING_INPUT_GUIDANCE}`;
      }
    }
    return null;
  }

  const existingFiles = await tmpManager.listTurnFiles(parsed.turnId);
  if (existingFiles.includes(parsed.filename)) {
    return null;
  }

  let availableText = 'trống';
  if (existingFiles.length > 0) {
    availableText = existingFiles.join(', ');
  }
  return `${ARTIFACT_MISSING_INPUT_PREFIX} Tệp "${parsed.filename}" chưa có cho "${displayName}" ở /tmp/artifacts/${parsed.turnId}/ (${availableText}). ${ARTIFACT_MISSING_INPUT_GUIDANCE}`;
}
