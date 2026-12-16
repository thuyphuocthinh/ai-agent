import * as fs from 'node:fs';
import * as path from 'node:path';
import { profileTabularFileAsync } from '../src/common/text/tabular-schema-profiler.util';

const TARGET_EXTENSIONS = new Set(['.csv', '.tsv', '.xlsx']);

async function main(): Promise<void> {
  const dataDir = path.resolve(__dirname, '../../data');
  const entries = await fs.promises.readdir(dataDir, { withFileTypes: true });
  const fixtures = entries
    .filter((entry) => entry.isFile() && TARGET_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
    .map((entry) => entry.name)
    .sort();

  let failures = 0;
  for (const filename of fixtures) {
    const buffer = await fs.promises.readFile(path.join(dataDir, filename));
    const schema = await profileTabularFileAsync(filename, '', buffer, 2);
    const cols = schema?.columns?.length ?? 0;
    const sheets = schema?.sheetSchemas?.length ?? 1;
    const rows = schema?.rowCount ?? 0;
    const ok = Boolean(schema && cols >= 2 && !schema.parseWarning);

    if (!ok) {
      failures += 1;
    }
    const status = ok ? 'PASS' : 'FAIL';
    const sepSuffix = schema?.detectedDelimiter ? ` | sep=${JSON.stringify(schema.detectedDelimiter)}` : '';
    const hdrSuffix = schema?.headerRowIndex ? ` | hdrRow=${schema.headerRowIndex}` : '';
    const fmtLabel = schema?.format ?? 'none';
    console.log(
      `[${status}] ${filename} | fmt=${fmtLabel} | sheets=${sheets} | cols=${cols} | rows=${rows}${sepSuffix}${hdrSuffix}`,
    );
  }

  console.log(`\nSummary: ${fixtures.length - failures}/${fixtures.length} datasets profiled cleanly.`);
  if (failures > 0) {
    process.exitCode = 1;
  }
}

void main();
