import {
  ATTACHMENT_CONSTANTS,
  TURN_ATTACHMENT_PROMPT_INTRO,
} from '@agent/core/constants';
import { deriveDuckDbTableNames } from '../../../../common/text/tabular-schema-profiler.util';
import type { IStagedTurnFileInfo } from '../../../../contracts/storage/artifact-tmp.interface';

function appendSheetDetails(
  lines: string[],
  indent: string,
  columns: readonly string[],
  rowCount: number | undefined,
  sampleRows: readonly (readonly string[])[] | undefined,
): void {
  if (columns.length > 0) {
    lines.push(`${indent}Columns: ${columns.join(' | ')}`);
  }
  if (rowCount !== undefined) {
    lines.push(`${indent}RowCount: ${rowCount}`);
  }
  if (sampleRows && sampleRows.length > 0) {
    lines.push(`${indent}SampleRows:`);
    for (const row of sampleRows) {
      lines.push(`${indent}  ${JSON.stringify(row)}`);
    }
  }
}

function appendSchemaDetails(lines: string[], file: IStagedTurnFileInfo): void {
  const schema = file.schema;
  if (!schema) {
    return;
  }
  const hasExplicitSqlTables = Boolean(
    schema.sqlTables && schema.sqlTables.length > 0,
  );
  const sqlTables = hasExplicitSqlTables
    ? schema.sqlTables!
    : deriveDuckDbTableNames(file.savedFilename, schema.sheetNames);
  if (sqlTables.length > 0 && (hasExplicitSqlTables || !schema.parseWarning)) {
    lines.push(`  SqlTables: ${sqlTables.join(', ')}`);
  }
  if (schema.detectedDelimiter) {
    lines.push(`  Delimiter: ${JSON.stringify(schema.detectedDelimiter)}`);
  }
  if (schema.headerRowIndex && schema.headerRowIndex > 0) {
    lines.push(`  HeaderRowIndex: ${schema.headerRowIndex}`);
  }
  if (schema.sheetNames && schema.sheetNames.length > 0) {
    lines.push(`  Sheets: ${schema.sheetNames.join(', ')}`);
  }
  if (schema.sheetSchemas && schema.sheetSchemas.length > 1) {
    for (const sheet of schema.sheetSchemas) {
      lines.push(`  Sheet "${sheet.sheetName}":`);
      appendSheetDetails(
        lines,
        '    ',
        sheet.columns,
        sheet.rowCount,
        sheet.sampleRows,
      );
    }
  } else {
    appendSheetDetails(
      lines,
      '  ',
      schema.columns ?? [],
      schema.rowCount,
      schema.sampleRows,
    );
  }
  if (schema.parseWarning) {
    lines.push(`  Note: ${schema.parseWarning}`);
  }
}

export function buildTurnAttachmentsPromptBlock(
  turnId: string,
  files: readonly IStagedTurnFileInfo[],
  batchWarning?: string,
): string {
  if (files.length === 0) {
    return '';
  }

  let sanitizedTurnId = turnId;
  if (files[0].containerPath) {
    sanitizedTurnId = files[0].containerPath.split('/')[3] ?? turnId;
  }
  const manifestPath = `/tmp/artifacts/${sanitizedTurnId}/${ATTACHMENT_CONSTANTS.MANIFEST_FILENAME}`;

  const lines: string[] = [
    ATTACHMENT_CONSTANTS.PROMPT_SECTION_HEADER,
    `turnId=${turnId}`,
    `manifestPath=${manifestPath}`,
    TURN_ATTACHMENT_PROMPT_INTRO,
  ];
  if (batchWarning) {
    lines.push(`Warning: ${batchWarning}`);
  }

  for (const file of files) {
    lines.push(
      `- File: "${file.originalName}" | containerPath: \`${file.containerPath}\` | mimeType: ${file.mimeType} | size: ${file.byteSize} bytes`,
    );
    appendSchemaDetails(lines, file);
    const hasSamples = Boolean(
      file.schema &&
        ((file.schema.sampleRows && file.schema.sampleRows.length > 0) ||
          (file.schema.sheetSchemas && file.schema.sheetSchemas.length > 1)),
    );
    if (!hasSamples && file.previewLines && file.previewLines.length > 0) {
      lines.push('  Preview:');
      for (const row of file.previewLines) {
        lines.push(`    ${row}`);
      }
    }
  }

  return lines.join('\n');
}
