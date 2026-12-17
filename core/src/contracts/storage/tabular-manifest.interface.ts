export type TabularFileFormat =
  | 'csv'
  | 'tsv'
  | 'xlsx'
  | 'xls'
  | 'json'
  | 'jsonl'
  | 'xml'
  | 'pdf'
  | 'other';

export interface TabularSheetSchemaSummary {
  sheetName: string;
  columns: string[];
  rowCount: number;
  sampleRows: string[][];
  headerRowIndex?: number;
}

export interface TabularFileSchemaSummary {
  format: TabularFileFormat;
  sheetNames?: string[];
  sheetSchemas?: TabularSheetSchemaSummary[];
  detectedDelimiter?: string;
  headerRowIndex?: number;
  columns?: string[];
  rowCount?: number;
  sampleRows?: string[][];
  sqlTables?: string[];
  parseWarning?: string;
}

export interface TurnBatchManifestEntry {
  originalName: string;
  savedFilename: string;
  containerPath: string;
  mimeType: string;
  byteSize: number;
  schema?: TabularFileSchemaSummary;
}

export interface TurnBatchManifest {
  turnId: string;
  generatedAt: string;
  totalFiles: number;
  totalBytes: number;
  omittedFileCount?: number;
  warning?: string;
  files: TurnBatchManifestEntry[];
}

export interface ZipEntrySlice {
  entryName: string;
  method: number;
  compressedSlice: Buffer;
}

export interface StagedFileWritePlan {
  originalName: string;
  safeFilename: string;
  buffer: Buffer;
  mimeType: string;
}

export interface ExpandedZipResult {
  plans: StagedFileWritePlan[];
  skippedCount: number;
  warning?: string;
}
