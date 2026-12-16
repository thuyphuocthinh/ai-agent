import { CAPABILITY_PROFILE_BY_PROVIDER } from '../../../constants/capability-profile.constant';
import type { McpToolDto } from '../../../contracts/dtos/mcp.dto';
import type {
  CompletedApprovedCall,
  ParsedInsertValues,
  ToolErrorClass,
} from '../../../contracts/engine/tool-execution.types';
import type { ICapabilityProfile } from '../../../contracts/engine/tool-execution-guard.interface';
import type { RunReactLoopRequestDto } from '../../../contracts/dtos/react-loop.dto';

const PREVIEW_ARG_KEYS = ['code', 'sql', 'query'] as const;

export function isSystemComputeProvider(provider?: string): boolean {
  return Boolean(provider && CAPABILITY_PROFILE_BY_PROVIDER.has(provider));
}

export function matchesCapabilityExecutionTool(
  profile: Pick<ICapabilityProfile, 'executionToolNames' | 'executionSchemaKeys'>,
  rawName: string,
  toolDef?: Pick<McpToolDto, 'inputSchema'>,
): boolean {
  if (profile.executionToolNames.includes(rawName)) {
    return true;
  }
  const props = toolDef?.inputSchema?.properties;
  if (!props || typeof props !== 'object') {
    return false;
  }
  return profile.executionSchemaKeys.some((key) =>
    Object.prototype.hasOwnProperty.call(props, key),
  );
}

export function isSystemComputeExecutionTool(
  provider: string,
  rawName: string,
  toolDef?: Pick<McpToolDto, 'inputSchema'>,
): boolean {
  const profile = CAPABILITY_PROFILE_BY_PROVIDER.get(provider);
  if (!profile) {
    return false;
  }
  return matchesCapabilityExecutionTool(profile, rawName, toolDef);
}

/**
 * Xác định khóa nhóm quota chạy liên tiếp theo `provider:mode` (`readonly` vs `exec`).
 * Giúp tách riêng quota giữa các provider (VD `compute` vs `etl`) và giữa bước
 * đọc/khám phá (`readOnlyHint: true`, VD `etl_query`) với bước thực thi/biến đổi (`etl_transform`).
 */
export function resolveSystemComputeQuotaKey(
  provider: string,
  rawName: string,
  toolDef?: Pick<McpToolDto, 'inputSchema' | 'annotations'>,
): string | null {
  if (!isSystemComputeExecutionTool(provider, rawName, toolDef)) {
    return null;
  }
  const mode = toolDef?.annotations?.readOnlyHint === true ? 'readonly' : 'exec';
  return `${provider}:${mode}`;
}

export function isComputeCapableTurn(
  dto: Pick<RunReactLoopRequestDto, 'hasAttachedFiles' | 'provider' | 'providers'>,
): boolean {
  if (dto.hasAttachedFiles || isSystemComputeProvider(dto.provider)) {
    return true;
  }
  return Boolean(dto.providers?.some((p) => isSystemComputeProvider(p)));
}

export function parseInsertValues(query: string): ParsedInsertValues | null {
  const trimmed = query.trim();
  const match = /^INSERT\s+INTO\s+(\S+)\s*(\([^)]*\))?\s*VALUES\s*/i.exec(
    trimmed,
  );
  if (!match) return null;

  const [prefixText, table, columns] = match;
  const tuples = extractTopLevelTuples(trimmed.slice(prefixText.length));
  if (tuples.length === 0) return null;

  return {
    insertPrefix: trimmed.slice(0, prefixText.length).trim(),
    tableSignature: `${table.toLowerCase()}|${(columns ?? '').replace(/\s+/g, '').toLowerCase()}`,
    tuples,
  };
}

function extractTopLevelTuples(valuesText: string): string[] {
  const tuples: string[] = [];
  let depth = 0;
  let tupleStart = -1;
  let inString = false;

  for (let i = 0; i < valuesText.length; i++) {
    const ch = valuesText[i];
    if (inString) {
      if (ch === "'") {
        if (valuesText[i + 1] === "'") {
          i++;
          continue;
        }
        inString = false;
      }
      continue;
    }
    if (ch === "'") {
      inString = true;
    } else if (ch === '(') {
      if (depth === 0) tupleStart = i;
      depth++;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && tupleStart !== -1) {
        tuples.push(valuesText.slice(tupleStart, i + 1));
        tupleStart = -1;
      }
    } else if (ch === ';' && depth === 0) {
      break;
    }
  }

  return tuples;
}

export function classifyToolError(resultPreview: string): ToolErrorClass {
  try {
    const parsed: unknown = JSON.parse(resultPreview);
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      (parsed as { retryable?: boolean }).retryable === true
    ) {
      return 'retryable';
    }
    return 'permanent';
  } catch {
    return 'permanent';
  }
}

/**
 * Kiểm tra JSON stdout từ sandbox Python có hoàn tất sạch (exitCode === 0, không timeout) không.
 */
export function isComputeSuccessExitZero(rawText: string): boolean {
  try {
    const parsed: unknown = JSON.parse(rawText);
    if (parsed !== null && typeof parsed === 'object') {
      const obj = parsed as { exitCode?: number; timedOut?: boolean };
      return obj.exitCode === 0 && obj.timedOut !== true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Gộp kết quả về 1 dòng gọn để hiển thị/lưu trace — giữ JSON hợp lệ ở dạng compact nếu parse được */
export function formatResultPreview(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.stringify(JSON.parse(trimmed));
    } catch {
      // Không phải JSON đầy đủ — rơi về gộp khoảng trắng
    }
  }
  return text.replace(/\s+/g, ' ').trim();
}

/** Trích xuất preview tham số ưu tiên code/query cho syntax highlighting ở Frontend */
export function formatArgsPreview(args: Record<string, unknown>): string {
  for (const key of PREVIEW_ARG_KEYS) {
    const candidate = args[key];
    if (typeof candidate === 'string') {
      return candidate;
    }
  }

  const values = Object.values(args);
  if (values.length === 1 && typeof values[0] === 'string') {
    return values[0];
  }
  return JSON.stringify(args, null, 2);
}

const TARGET_IDENTITY_KEYS = [
  'spreadsheetId',
  'sheetName',
  'payloadFilePath',
  'documentId',
  'fileId',
  'channel',
  'to',
  'recipient',
  'repository',
  'repo',
  'owner',
  'issueNumber',
  'pullNumber',
  'pageId',
  'databaseId',
  'recordId',
  'app',
  'table',
  'tableName',
  'orderId',
  'order_id',
  'id',
] as const;

function extractSqlTableTarget(sql: string): string | undefined {
  const match = /^\s*(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+([^\s(]+)/i.exec(
    sql,
  );
  return match?.[1] ? `sqlTable=${match[1].toLowerCase()}` : undefined;
}

/**
 * Rút trích khóa định danh đối tượng đích từ tham số tool (không phân biệt domain)
 * để phát hiện trường hợp gọi lại cùng hành động destructive trên cùng tài nguyên sau HITL.
 */
export function extractTargetKeyFromArgs(
  rawArgs: Record<string, unknown> | string | undefined,
): string | undefined {
  if (!rawArgs) return undefined;

  let obj: Record<string, unknown> | undefined;
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          obj = parsed as Record<string, unknown>;
        }
      } catch {
        // Không phải JSON đầy đủ
      }
    }
    if (!obj) {
      return extractSqlTableTarget(trimmed);
    }
  } else {
    obj = rawArgs;
  }

  const parts: string[] = [];
  for (const key of TARGET_IDENTITY_KEYS) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      parts.push(`${key}=${val.trim()}`);
    } else if (typeof val === 'number') {
      parts.push(`${key}=${val}`);
    }
  }
  if (typeof obj.query === 'string') {
    const sqlTarget = extractSqlTableTarget(obj.query);
    if (sqlTarget) parts.push(sqlTarget);
  }
  return parts.length > 0 ? parts.join('|') : undefined;
}

/**
 * Kiểm tra xem lời gọi destructive hiện tại có trùng với hành động đã được duyệt
 * và thực thi thành công trước đó trong turn hay không (trùng tham số hoặc trùng đối tượng đích).
 */
export function matchesCompletedApprovedCall(
  displayName: string,
  argsPreview: string,
  args: Record<string, unknown>,
  completed?: readonly CompletedApprovedCall[],
): boolean {
  if (!completed || completed.length === 0) return false;
  const currentTarget = extractTargetKeyFromArgs(args);

  return completed.some((entry) => {
    if (entry.tool !== displayName) return false;
    if (entry.argsPreview === argsPreview) return true;
    const entryTarget =
      entry.targetKey ?? extractTargetKeyFromArgs(entry.argsPreview);
    if (currentTarget && entryTarget) {
      return currentTarget === entryTarget;
    }
    return !currentTarget && !entryTarget;
  });
}
