import type { McpToolDto } from '../../../contracts/dtos/mcp.dto';
import type {
  ElicitationFieldSpec,
  ElicitationFieldType,
  ElicitationSpec,
} from '../../../contracts/engine/elicitation.types';

const MAX_ELICITATION_FIELDS = 3;
const SYSTEM_AUTO_ARGS = new Set(['turnId']);
/** Các tham số code/truy vấn do chính LLM tự sinh, không bao giờ bật Form bắt user nhập tay. */
const LLM_SYNTHESIZED_ARG_NAMES = new Set(['sql', 'code', 'query', 'script']);
const DISCOVERY_TOOL_PREFIXES = [
  'get_',
  'read_',
  'list_',
  'find_',
  'search_',
  'fetch_',
  'check_',
  'describe_',
  'inspect_',
  'query_',
  'table_schema',
];

const PRIMITIVE_FIELD_TYPES: Readonly<Record<string, ElicitationFieldType>> = {
  boolean: 'boolean',
  integer: 'integer',
  number: 'number',
  string: 'string',
};

interface JsonSchemaProperty {
  type?: string | string[];
  title?: string;
  description?: string;
  enum?: unknown[];
  default?: unknown;
  format?: string;
}

function isDiscoveryTool(toolName: string): boolean {
  const lower = toolName.toLowerCase();
  return DISCOVERY_TOOL_PREFIXES.some((prefix) => {
    if (lower === prefix || lower.startsWith(prefix)) return true;
    return lower.includes(`.${prefix}`) || lower.includes(`__${prefix}`);
  });
}

function isMissingValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return typeof value === 'string' && value.trim() === '';
}

function resolveScalarType(rawType: string | undefined): ElicitationFieldType {
  if (!rawType) return 'string';
  return PRIMITIVE_FIELD_TYPES[rawType] ?? 'string';
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function toFieldSpec(
  name: string,
  prop: JsonSchemaProperty,
  required: boolean,
): ElicitationFieldSpec | null {
  let rawType: string | undefined;
  if (Array.isArray(prop.type)) {
    rawType = prop.type.find((t) => t !== 'null');
  } else {
    rawType = prop.type;
  }
  if (rawType === 'object' || rawType === 'array') {
    return null;
  }

  const enumValues = toStringArray(prop.enum);
  let fieldType = resolveScalarType(rawType);
  if (enumValues.length > 0) {
    fieldType = 'enum';
  }

  const label = prop.title?.trim() || name;
  const spec: ElicitationFieldSpec = { name, label, type: fieldType, required };
  if (prop.description) spec.description = prop.description;
  if (enumValues.length > 0) spec.enumValues = enumValues;
  if (prop.format) spec.format = prop.format;
  return spec;
}

/**
 * Kiểm tra schema đầu vào bằng code thuần (0 token LLM) để phát hiện 1–3 tham số
 * dạng scalar còn thiếu hoặc sai enum trước khi gọi tool thật.
 * Trả về `null` nếu tool là discovery tool, thiếu > 3 trường, hoặc chứa kiểu phức tạp.
 */
export function extractMissingElicitationSpec(
  toolDef: McpToolDto | undefined,
  args: Record<string, unknown>,
  rawToolName: string,
): ElicitationSpec | null {
  if (
    !toolDef?.inputSchema ||
    toolDef.annotations?.readOnlyHint === true ||
    isDiscoveryTool(rawToolName)
  ) {
    return null;
  }

  const schema = toolDef.inputSchema as {
    properties?: Record<string, JsonSchemaProperty>;
    required?: unknown;
  };
  const properties = schema.properties;
  if (!properties || typeof properties !== 'object') return null;

  const requiredKeys = toStringArray(schema.required).filter(
    (key) => !SYSTEM_AUTO_ARGS.has(key),
  );
  const missingFields: ElicitationFieldSpec[] = [];

  for (const key of requiredKeys) {
    const prop = properties[key];
    if (!prop) continue;

    const value = args[key];
    const hasDefault = prop.default !== undefined;
    const isEnumMismatch =
      Array.isArray(prop.enum) &&
      value !== undefined &&
      !prop.enum.includes(value);

    const needsInput = (isMissingValue(value) && !hasDefault) || isEnumMismatch;
    if (!needsInput) continue;
    if (LLM_SYNTHESIZED_ARG_NAMES.has(key)) return null;

    const fieldSpec = toFieldSpec(key, prop, true);
    if (!fieldSpec) return null;
    missingFields.push(fieldSpec);
    if (missingFields.length > MAX_ELICITATION_FIELDS) return null;
  }

  if (missingFields.length === 0) return null;

  const fieldLabels = missingFields.map((f) => f.label).join(', ');
  return {
    message: `Công cụ "${rawToolName}" cần bạn bổ sung: ${fieldLabels}.`,
    fields: missingFields,
    source: 'schema',
  };
}

function parseErrorField(raw: Record<string, unknown>): ElicitationFieldSpec {
  let name = 'value';
  if (typeof raw.name === 'string' && raw.name.trim()) {
    name = raw.name;
  }
  let label = name;
  if (typeof raw.label === 'string' && raw.label.trim()) {
    label = raw.label;
  }
  const enumValues = toStringArray(raw.enumValues);

  let type: ElicitationFieldType = 'string';
  if (enumValues.length > 0) {
    type = 'enum';
  } else if (typeof raw.type === 'string' && raw.type in PRIMITIVE_FIELD_TYPES) {
    type = PRIMITIVE_FIELD_TYPES[raw.type];
  }

  const spec: ElicitationFieldSpec = {
    name,
    label,
    type,
    required: raw.required !== false,
  };
  if (typeof raw.description === 'string') spec.description = raw.description;
  if (enumValues.length > 0) spec.enumValues = enumValues;
  return spec;
}

/**
 * Parse payload lỗi có cấu trúc `ELICITATION_REQUIRED` do tool hoặc MCP server trả về.
 */
export function parseStructuredElicitationError(
  rawText: string,
  rawToolName: string,
): ElicitationSpec | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('{')) return null;

  try {
    const parsed = JSON.parse(trimmed) as {
      code?: unknown;
      message?: unknown;
      url?: unknown;
      elicitationId?: unknown;
      fields?: unknown;
    };
    if (parsed.code !== 'ELICITATION_REQUIRED') return null;

    const rawFields = Array.isArray(parsed.fields) ? parsed.fields : [];
    const fields = rawFields
      .slice(0, MAX_ELICITATION_FIELDS)
      .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
      .map(parseErrorField);

    const hasUrl = typeof parsed.url === 'string' && parsed.url.trim().length > 0;
    if (fields.length === 0 && !hasUrl) return null;

    let message = `Công cụ "${rawToolName}" yêu cầu bổ sung thông tin.`;
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      message = parsed.message;
    }

    const spec: ElicitationSpec = { message, fields, source: 'tool_error' };
    if (hasUrl) spec.url = String(parsed.url);
    if (typeof parsed.elicitationId === 'string') {
      spec.elicitationId = parsed.elicitationId;
    }
    return spec;
  } catch {
    return null;
  }
}

function normalizeLlmField(
  raw: Record<string, unknown>,
  seenNames: Set<string>,
): ElicitationFieldSpec | null {
  if (typeof raw.name !== 'string') return null;
  const name = raw.name.trim();
  if (!name || seenNames.has(name)) return null;
  seenNames.add(name);

  let label = name;
  if (typeof raw.label === 'string' && raw.label.trim()) {
    label = raw.label.trim();
  }

  const enumValues = toStringArray(raw.enumValues).slice(0, 5);
  let fieldType: ElicitationFieldType = 'string';
  if (enumValues.length > 0) {
    fieldType = 'enum';
  } else if (typeof raw.type === 'string' && raw.type in PRIMITIVE_FIELD_TYPES) {
    fieldType = PRIMITIVE_FIELD_TYPES[raw.type];
  }

  const spec: ElicitationFieldSpec = {
    name,
    label,
    type: fieldType,
    required: raw.required !== false,
  };
  if (typeof raw.description === 'string' && raw.description.trim()) {
    spec.description = raw.description.trim();
  }
  if (enumValues.length > 0) {
    spec.enumValues = enumValues;
  }
  return spec;
}

/**
 * Chuẩn hóa đặc tả Form thu thập tham số do Supervisor (`action="elicit"`)
 * hoặc ReactLoop (`request_user_input`) sinh ra. Trả `null` nếu không có field hợp lệ.
 */
export function normalizeLlmElicitationSpec(
  raw: unknown,
  fallbackMessage = 'Vui lòng bổ sung thông tin để tiếp tục:',
): ElicitationSpec | null {
  if (!raw || typeof raw !== 'object') return null;
  const payload = raw as { message?: unknown; fields?: unknown };
  if (!Array.isArray(payload.fields) || payload.fields.length === 0) return null;

  const seenNames = new Set<string>();
  const fields: ElicitationFieldSpec[] = [];
  for (const item of payload.fields) {
    if (!item || typeof item !== 'object') continue;
    const field = normalizeLlmField(item as Record<string, unknown>, seenNames);
    if (!field) continue;
    fields.push(field);
    if (fields.length >= MAX_ELICITATION_FIELDS) break;
  }
  if (fields.length === 0) return null;

  let message = fallbackMessage;
  if (typeof payload.message === 'string' && payload.message.trim()) {
    message = payload.message.trim();
  }
  return { message, fields, source: 'llm_prompt' };
}
