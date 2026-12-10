import type { LlmToolCall } from './llm-strategy.interface';

export interface ParsedInsertValues {
  insertPrefix: string; // "INSERT INTO Products (Name, Price) VALUES"
  tableSignature: string; // định danh bảng+cột, để gộp tuple giữa nhiều lần gọi
  tuples: string[]; // VD "('A', 1)"
}

export type ToolErrorClass = 'retryable' | 'permanent';

export interface PreparedToolCall {
  call: LlmToolCall;
  sourceIndexes: number[];
  insertBatch?: {
    insertPrefix: string;
    tuples: Set<string>;
  };
}

export interface CompletedApprovedCall {
  tool: string;
  argsPreview: string;
  targetKey?: string;
}
