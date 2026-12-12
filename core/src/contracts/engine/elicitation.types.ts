export type ElicitationFieldType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'enum';

export interface ElicitationFieldSpec {
  name: string;
  label: string;
  type: ElicitationFieldType;
  required: boolean;
  description?: string;
  enumValues?: readonly string[];
  defaultValue?: string | number | boolean;
  format?: string;
}

export interface ElicitationSpec {
  message: string;
  fields: readonly ElicitationFieldSpec[];
  url?: string;
  elicitationId?: string;
  source: 'schema' | 'mcp_protocol' | 'tool_error' | 'llm_prompt';
  submittedValues?: Record<string, unknown>;
}

export interface PendingElicitationRequest {
  provider?: string;
  toolName?: string;
  args: Record<string, unknown>;
  spec: ElicitationSpec;
}
