import {
  ATTACHMENT_CONSTANTS,
  TURN_ATTACHMENT_PROMPT_INTRO,
} from '@agent/core/constants';
import type { IStagedTurnFileInfo } from '../../../../contracts/storage/artifact-tmp.interface';

export function buildTurnAttachmentsPromptBlock(
  turnId: string,
  files: readonly IStagedTurnFileInfo[],
): string {
  if (files.length === 0) return '';

  const lines: string[] = [
    ATTACHMENT_CONSTANTS.PROMPT_SECTION_HEADER,
    `turnId=${turnId}`,
    TURN_ATTACHMENT_PROMPT_INTRO,
  ];

  for (const file of files) {
    lines.push(
      `- File: "${file.originalName}" | containerPath: \`${file.containerPath}\` | mimeType: ${file.mimeType} | size: ${file.byteSize} bytes`,
    );
    if (file.previewLines && file.previewLines.length > 0) {
      lines.push('  Preview:');
      for (const row of file.previewLines) {
        lines.push(`    ${row}`);
      }
    }
  }

  return lines.join('\n');
}
