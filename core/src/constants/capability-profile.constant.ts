import { ORCHESTRATION_CONSTANTS } from './orchestration.constants';
import {
  COMPUTE_PYTHON_CAPABILITY_GUIDANCE,
  ETL_DUCKDB_CAPABILITY_GUIDANCE,
} from './prompts/engines.prompt';
import {
  COMPUTE_MISSING_OUTPUT_NUDGE,
  SANDBOX_SUCCESS_NEXT_STEP_TEMPLATE,
} from './prompts/react-loop.prompt';

export interface CapabilityQuotaLimits {
  readonly readonly?: number;
  readonly exec?: number;
}

export type CapabilitySuccessOutputMode = 'exit_zero_json' | 'any_success';

export interface CapabilityProfileEntry {
  readonly provider: string;
  readonly conflictGroup?: string;
  readonly isGroupFallback?: boolean;
  readonly pinOnAttachedFiles: boolean;
  readonly preferOnAttachmentExtensions?: readonly string[];
  readonly explicitIntentPattern: RegExp;
  readonly preferWhenPattern?: RegExp;
  readonly yieldWhenPattern?: RegExp;
  readonly executionToolNames: readonly string[];
  readonly executionSchemaKeys: readonly string[];
  readonly quotaLimits: CapabilityQuotaLimits;
  readonly turnCap?: number;
  readonly successOutputMode?: CapabilitySuccessOutputMode;
  readonly expectedTurnOutputs: readonly string[];
  readonly guidancePrompt: string;
  readonly consecutiveLimitTag?: string;
  readonly limitSubjectLabel?: string;
  readonly shortLimitName?: string;
  readonly missingOutputNote?: string;
  readonly successNextStepNote?: string;
}

/**
 * Bảng cấu hình dữ liệu thuần cho các Capability có điều hướng/quota riêng.
 * Mở rộng capability mới (VD: browser, chart, rag_doc...) chỉ cần thêm entry tại đây.
 */
export const CAPABILITY_PROFILES: readonly CapabilityProfileEntry[] = [
  {
    provider: 'etl',
    conflictGroup: 'attached-tabular',
    isGroupFallback: false,
    pinOnAttachedFiles: true,
    preferOnAttachmentExtensions: ['.pdf', '.xml'],
    explicitIntentPattern:
      /(?<![\p{L}\p{N}_])(duckdb|etl|etl_query|etl_transform|csv|tsv|xlsx?|json|jsonl|ndjson|xml|zip|pdf|sao\s*kê|hđđt)(?![\p{L}\p{N}_])/iu,
    preferWhenPattern:
      /(?<![\p{L}\p{N}_])(sql|join|duckdb|select|group\s*by|where|aggregate|reconcil\w*|đối\s*soát|đối\s*chiếu|truy\s*vấn|khớp\s*khóa|xlsx?|__table|__header|__items|parse_money_smart|parse_date_smart|vn_norm_name)(?![\p{L}\p{N}_])/iu,
    yieldWhenPattern:
      /(?<![\p{L}\p{N}_])(python|pandas|regex|enableIpc|biểu\s*đồ|chart)(?![\p{L}\p{N}_])/iu,
    executionToolNames: ['etl_query', 'etl_transform'],
    executionSchemaKeys: ['sql'],
    quotaLimits: {
      readonly: ORCHESTRATION_CONSTANTS.MAX_CONSECUTIVE_READONLY_ETL_RUNS,
      exec: ORCHESTRATION_CONSTANTS.MAX_CONSECUTIVE_COMPUTE_SUCCESS_RUNS,
    },
    turnCap: ORCHESTRATION_CONSTANTS.MAX_SYSTEM_COMPUTE_CALLS_PER_TURN,
    successOutputMode: 'exit_zero_json',
    expectedTurnOutputs: ['transformed_matrix.json', 'error_rows.csv'],
    guidancePrompt: ETL_DUCKDB_CAPABILITY_GUIDANCE,
    consecutiveLimitTag: '[DỪNG LẶP ETL SANDBOX]',
    missingOutputNote: COMPUTE_MISSING_OUTPUT_NUDGE,
    successNextStepNote: SANDBOX_SUCCESS_NEXT_STEP_TEMPLATE,
  },
  {
    provider: 'compute',
    conflictGroup: 'attached-tabular',
    isGroupFallback: true,
    pinOnAttachedFiles: true,
    explicitIntentPattern:
      /\b(python|pandas|run_python|enableIpc|csv|tsv|xlsx|xls|json|jsonl|ndjson|xml|zip|pdf|sao\s*kê|biểu đồ|chart|chạy script|viết script)\b/i,
    executionToolNames: ['run_python'],
    executionSchemaKeys: ['code'],
    quotaLimits: {
      exec: ORCHESTRATION_CONSTANTS.MAX_CONSECUTIVE_COMPUTE_SUCCESS_RUNS,
    },
    turnCap: ORCHESTRATION_CONSTANTS.MAX_SYSTEM_COMPUTE_CALLS_PER_TURN,
    successOutputMode: 'exit_zero_json',
    expectedTurnOutputs: ['transformed_matrix.json', 'error_rows.csv'],
    guidancePrompt: COMPUTE_PYTHON_CAPABILITY_GUIDANCE,
    consecutiveLimitTag: '[DỪNG LẶP PYTHON SANDBOX]',
    limitSubjectLabel: 'Sandbox Python',
    shortLimitName: 'run_python',
    missingOutputNote: COMPUTE_MISSING_OUTPUT_NUDGE,
    successNextStepNote: SANDBOX_SUCCESS_NEXT_STEP_TEMPLATE,
  },
];

export const CAPABILITY_PROFILE_BY_PROVIDER: ReadonlyMap<
  string,
  CapabilityProfileEntry
> = new Map(CAPABILITY_PROFILES.map((profile) => [profile.provider, profile]));
