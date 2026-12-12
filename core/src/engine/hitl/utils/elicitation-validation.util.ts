import { RpcException } from '@nestjs/microservices';
import { ORCHESTRATION_ERROR } from '@agent/core/constants';
import type {
  CheckpointResponseDto,
  PendingToolCall,
} from '../../../contracts/dtos/checkpoint.dto';
import type {
  ElicitationFieldSpec,
  ElicitationSpec,
} from '../../../contracts/engine/elicitation.types';

function coerceBoolean(rawValue: unknown): boolean {
  if (typeof rawValue === 'boolean') return rawValue;
  if (rawValue === 'true') return true;
  if (rawValue === 'false') return false;
  throw new RpcException(ORCHESTRATION_ERROR.CHECKPOINT_ACTION_MISMATCH);
}

function coerceNumeric(rawValue: unknown, integerOnly: boolean): number {
  let num = NaN;
  if (typeof rawValue === 'number') {
    num = rawValue;
  } else if (typeof rawValue === 'string' && rawValue.trim() !== '') {
    num = Number(rawValue);
  }

  if (!Number.isFinite(num)) {
    throw new RpcException(ORCHESTRATION_ERROR.CHECKPOINT_ACTION_MISMATCH);
  }
  if (integerOnly && !Number.isInteger(num)) {
    throw new RpcException(ORCHESTRATION_ERROR.CHECKPOINT_ACTION_MISMATCH);
  }
  return num;
}

function coerceFieldValue(
  field: ElicitationFieldSpec,
  rawValue: unknown,
): string | number | boolean {
  if (field.type === 'boolean') {
    return coerceBoolean(rawValue);
  }
  if (field.type === 'number' || field.type === 'integer') {
    return coerceNumeric(rawValue, field.type === 'integer');
  }

  const strValue = typeof rawValue === 'string' ? rawValue : String(rawValue);
  if (field.type === 'enum') {
    if (!field.enumValues?.includes(strValue)) {
      throw new RpcException(ORCHESTRATION_ERROR.CHECKPOINT_ACTION_MISMATCH);
    }
    return strValue;
  }

  if (field.required && strValue.trim() === '') {
    throw new RpcException(ORCHESTRATION_ERROR.CHECKPOINT_ACTION_MISMATCH);
  }
  return strValue;
}

function isMissingRequiredValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return typeof value === 'string' && value.trim() === '';
}

/**
 * Kiểm tra danh sách trường người dùng gửi qua `EApprovalAction.ELICIT` theo whitelist
 * `spec.fields` và ép kiểu an toàn (chống mass-assignment).
 */
export function validateElicitedArgs(
  spec: ElicitationSpec | null | undefined,
  rawEditedArgs: Record<string, unknown> | undefined,
  existingArgs?: Record<string, unknown>,
): Record<string, unknown> {
  if (!spec || spec.fields.length === 0) {
    throw new RpcException(ORCHESTRATION_ERROR.CHECKPOINT_ACTION_MISMATCH);
  }

  const input = rawEditedArgs ?? {};
  const fieldByName = new Map(spec.fields.map((f) => [f.name, f]));

  for (const key of Object.keys(input)) {
    if (!fieldByName.has(key)) {
      throw new RpcException(ORCHESTRATION_ERROR.CHECKPOINT_ACTION_MISMATCH);
    }
  }

  const validatedValues: Record<string, unknown> = {};
  for (const [key, rawValue] of Object.entries(input)) {
    if (rawValue === undefined || rawValue === null) continue;
    const field = fieldByName.get(key);
    if (!field) continue;
    validatedValues[key] = coerceFieldValue(field, rawValue);
  }

  const effectiveValues = { ...(existingArgs ?? {}), ...validatedValues };
  for (const field of spec.fields) {
    if (field.required && isMissingRequiredValue(effectiveValues[field.name])) {
      throw new RpcException(ORCHESTRATION_ERROR.CHECKPOINT_ACTION_MISMATCH);
    }
  }
  return validatedValues;
}

/**
 * Kiểm tra và ghép tham số bổ sung vào `checkpoint.pendingTool.args` khi checkpoint
 * gắn với một MCP/Native tool cụ thể (`source: 'schema' | 'tool_error'`).
 */
export function validateAndMergeElicitedArgs(
  checkpoint: CheckpointResponseDto,
  rawEditedArgs: Record<string, unknown> | undefined,
): PendingToolCall {
  const pendingTool = checkpoint.pendingTool;
  if (!pendingTool) {
    throw new RpcException(ORCHESTRATION_ERROR.CHECKPOINT_ACTION_MISMATCH);
  }

  const validated = validateElicitedArgs(
    checkpoint.elicitationSpec,
    rawEditedArgs,
    pendingTool.args,
  );
  return {
    ...pendingTool,
    args: { ...(pendingTool.args ?? {}), ...validated },
  };
}

/**
 * Chuẩn hóa payload cập nhật khi claim checkpoint `ELICITATION` (hỗ trợ cả
 * tool-level checkpoint lẫn `llm_prompt` khi `pendingTool === null`).
 */
export function resolveElicitClaimUpdate(
  checkpoint: CheckpointResponseDto,
  rawEditedArgs: Record<string, unknown> | undefined,
): { updatedPendingTool?: PendingToolCall; updatedElicitationSpec?: ElicitationSpec } {
  if (checkpoint.pendingTool) {
    return {
      updatedPendingTool: validateAndMergeElicitedArgs(checkpoint, rawEditedArgs),
    };
  }
  if (!checkpoint.elicitationSpec) {
    throw new RpcException(ORCHESTRATION_ERROR.CHECKPOINT_ACTION_MISMATCH);
  }
  const submittedValues = validateElicitedArgs(checkpoint.elicitationSpec, rawEditedArgs);
  return {
    updatedElicitationSpec: { ...checkpoint.elicitationSpec, submittedValues },
  };
}
