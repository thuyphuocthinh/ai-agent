import {
  ATTACHMENT_CONSTANTS,
  TURN_ATTACHMENT_PROMPT_INTRO,
} from '@agent/core/constants';
import type { IStagedTurnFileInfo } from '../../../../contracts/storage/artifact-tmp.interface';

function appendSchemaDetails(lines: string[], file: IStagedTurnFileInfo): void {
  const schema = file.schema;
  if (!schema) return;
  if (schema.sheetNames && schema.sheetNames.length > 0) {
    lines.push(`  Sheets: ${schema.sheetNames.join(', ')}`);
  }
  if (schema.columns && schema.columns.length > 0) {
    lines.push(`  Columns: ${schema.columns.join(' | ')}`);
  }
  if (schema.rowCount !== undefined) {
    lines.push(`  RowCount: ${schema.rowCount}`);
  }
  if (schema.sampleRows && schema.sampleRows.length > 0) {
    lines.push('  SampleRows:');
    for (const row of schema.sampleRows) {
      lines.push(`    ${JSON.stringify(row)}`);
    }
  }
  if (schema.parseWarning) {
    lines.push(`  Note: ${schema.parseWarning}`);
  }
}

export function buildTurnAttachmentsPromptBlock(
  turnId: string,
  files: readonly IStagedTurnFileInfo[],
): string {
  if (files.length === 0) return '';

  let sanitizedTurnId = turnId;
  if (files[0]?.containerPath) {
    sanitizedTurnId = files[0].containerPath.split('/')[3] ?? turnId;
  }
  const manifestPath = `/tmp/artifacts/${sanitizedTurnId}/${ATTACHMENT_CONSTANTS.MANIFEST_FILENAME}`;

  const lines: string[] = [
    ATTACHMENT_CONSTANTS.PROMPT_SECTION_HEADER,
    `turnId=${turnId}`,
    `manifestPath=${manifestPath}`,
    TURN_ATTACHMENT_PROMPT_INTRO,
  ];

  for (const file of files) {
    lines.push(
      `- File: "${file.originalName}" | containerPath: \`${file.containerPath}\` | mimeType: ${file.mimeType} | size: ${file.byteSize} bytes`,
    );
    appendSchemaDetails(lines, file);
    if (!file.schema?.sampleRows?.length && file.previewLines && file.previewLines.length > 0) {
      lines.push('  Preview:');
      for (const row of file.previewLines) {
        lines.push(`    ${row}`);
      }
    }
  }

  return lines.join('\n');
}
