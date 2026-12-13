export type TabularFileFormat = 'csv' | 'tsv' | 'xlsx' | 'xls' | 'other';

export interface TabularFileSchemaSummary {
  format: TabularFileFormat;
  sheetNames?: string[];
  columns?: string[];
  rowCount?: number;
  sampleRows?: string[][];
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
  files: TurnBatchManifestEntry[];
}
