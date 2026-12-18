import * as fs from 'node:fs';
import * as path from 'node:path';
import { profileTabularFileAsync } from '../../src/common/text/tabular-schema-profiler.util';

const TARGET_EXTENSIONS = new Set(['.csv', '.tsv', '.xlsx']);

async function collectTabularFixtures(dirs: readonly string[]): Promise<string[]> {
  const results: string[] = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      continue;
    }
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...(await collectTabularFixtures([fullPath])));
        continue;
      }
      if (entry.isFile() && TARGET_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        results.push(fullPath);
      }
    }
  }
  return results.sort();
}

async function main(): Promise<void> {
  const repoRoot = path.resolve(__dirname, '../../..');
  const dataRoots = [
    path.join(repoRoot, 'data/files'),
    path.join(repoRoot, 'data/real-samples'),
  ];
  const fixtures = await collectTabularFixtures(dataRoots);

  let failures = 0;
  for (const fullPath of fixtures) {
    const filename = path.relative(repoRoot, fullPath).replace(/\\/g, '/');
    const buffer = await fs.promises.readFile(fullPath);
    const schema = await profileTabularFileAsync(path.basename(fullPath), '', buffer, 2);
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
