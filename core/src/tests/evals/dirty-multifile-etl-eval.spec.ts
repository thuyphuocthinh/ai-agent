import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ATTACHMENT_CONSTANTS } from '@agent/core/constants';
import { profileTabularFileAsync } from '../../common/text/tabular-schema-profiler.util';
import type { TurnBatchManifest } from '../../contracts/storage/tabular-manifest.interface';
import { ArtifactTmpManagerService } from '../../infrastructure/storage/artifact-tmp-manager.service';
import type { IStorageService } from '../../contracts/storage/storage.interface';
import { TurnArtifactStagingService } from '../../engine/orchestrator/turn/turn-artifact-staging.service';
import { tryOffloadPayloadToDisk } from '../../engine/loop/utils/tool-payload-offloader.util';
import { createMockComputeProvider } from '../../infrastructure/tools/mock/mock-compute.provider';
import { isComputeSuccessExitZero } from '../../engine/loop/utils/tool-execution.util';
import { buildCapabilityToolGuidance } from '../../engine/loop/utils/capability-prompt.util';
import type { ITabularProfiler } from '../../contracts/storage/tabular-profiler.interface';

const DATA_DIR = path.resolve(__dirname, '../../../../data/files');

describe('Real Dirty-Data Multi-File ETL Evaluation (data/)', () => {
  let tmpBaseDir: string;
  let tmpManager: ArtifactTmpManagerService;

  beforeEach(() => {
    tmpBaseDir = path.join(
      os.tmpdir(),
      `dirty-etl-eval-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    process.env.ARTIFACTS_DIR = tmpBaseDir;
    tmpManager = new ArtifactTmpManagerService();
  });

  afterEach(async () => {
    tmpManager.onModuleDestroy();
    delete process.env.ARTIFACTS_DIR;
    if (fs.existsSync(tmpBaseDir)) {
      await fs.promises.rm(tmpBaseDir, { recursive: true, force: true });
    }
  });

  it('accurately profiles all dirty ERP/Accounting/Orders/Logistics fixtures in data/', async () => {
    const erpBuf = await fs.promises.readFile(path.join(DATA_DIR, 'erp_semicolon_bom_accounts_800.csv'));
    const erp = await profileTabularFileAsync('erp_semicolon_bom_accounts_800.csv', 'text/csv', erpBuf, 3);
    expect(erp).toBeDefined();
    if (!erp) return;
    expect(erp.detectedDelimiter).toBe(';');
    expect(erp.headerRowIndex).toBe(2);
    expect(erp.columns).toContain('bank_account');
    expect(erp.sampleRows[1][2]).toBe('0011004120002');

    const invBuf = await fs.promises.readFile(path.join(DATA_DIR, 'accounting_invoices_1800_dirty.csv'));
    const inv = await profileTabularFileAsync('accounting_invoices_1800_dirty.csv', 'text/csv', invBuf, 3);
    expect(inv).toBeDefined();
    if (!inv) return;
    expect(inv.headerRowIndex).toBe(2);
    expect(inv.columns).toContain('invoice_no');
    expect(inv.columns).toContain('tax_id');

    const xlsxBuf = await fs.promises.readFile(path.join(DATA_DIR, 'enterprise_orders_2500_dirty.xlsx'));
    const xlsxMime =
      ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION.xlsx ??
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const orders = await profileTabularFileAsync(
      'enterprise_orders_2500_dirty.xlsx',
      xlsxMime,
      xlsxBuf,
      2,
    );
    expect(orders).toBeDefined();
    if (!orders) return;
    expect(orders.sheetNames).toEqual(['Orders_Raw', 'Returns_Adjustment']);
    expect(orders.headerRowIndex).toBe(2);
    expect(orders.sheetSchemas).toHaveLength(2);
    expect(orders.sheetSchemas?.[1].columns).toContain('return_type');

    const tsvBuf = await fs.promises.readFile(path.join(DATA_DIR, 'logistics_tsv_tracking_600.tsv'));
    const tsv = await profileTabularFileAsync('logistics_tsv_tracking_600.tsv', 'text/tab-separated-values', tsvBuf, 2);
    expect(tsv).toBeDefined();
    if (!tsv) return;
    expect(tsv.format).toBe('tsv');
    expect(tsv.columns).toContain('tracking_no_18d');
    expect(tsv.sampleRows[0][2]).toBe('840099123456780001');
  });

  it('stages a 4-file batch into manifest.json and builds multi-sheet [ATTACHED_FILES] prompt block', async () => {
    const xlsxMime =
      ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION.xlsx ??
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const fileMap = new Map<string, { buf: Buffer; mime: string }>([
      [
        'attachments/erp.csv',
        { buf: await fs.promises.readFile(path.join(DATA_DIR, 'erp_semicolon_bom_accounts_800.csv')), mime: 'text/csv' },
      ],
      [
        'attachments/invoices.csv',
        { buf: await fs.promises.readFile(path.join(DATA_DIR, 'accounting_invoices_1800_dirty.csv')), mime: 'text/csv' },
      ],
      [
        'attachments/orders.xlsx',
        { buf: await fs.promises.readFile(path.join(DATA_DIR, 'enterprise_orders_2500_dirty.xlsx')), mime: xlsxMime },
      ],
      [
        'attachments/logistics.tsv',
        { buf: await fs.promises.readFile(path.join(DATA_DIR, 'logistics_tsv_tracking_600.tsv')), mime: 'text/tab-separated-values' },
      ],
    ]);
    const storage: IStorageService = {
      createPresignedUploadUrl: jest.fn(),
      saveStream: jest.fn(),
      getFile: jest.fn(async (key: string) => {
        const hit = fileMap.get(key);
        if (!hit) throw new Error(`Missing test key ${key}`);
        return { buffer: hit.buf, contentType: hit.mime };
      }),
    };

    const staging = new TurnArtifactStagingService(tmpManager, storage);
    const promptBlock = await staging.stageAndBuildPromptBlock('turn-data-batch-1', [
      { url: 'http://localhost:3000/api/storage/local/attachments/erp.csv?expires=9&token=a', name: 'erp_semicolon_bom_accounts_800.csv' },
      { url: 'http://localhost:3000/api/storage/local/attachments/invoices.csv?expires=9&token=b', name: 'accounting_invoices_1800_dirty.csv' },
      { url: 'http://localhost:3000/api/storage/local/attachments/orders.xlsx?expires=9&token=c', name: 'enterprise_orders_2500_dirty.xlsx' },
      { url: 'http://localhost:3000/api/storage/local/attachments/logistics.tsv?expires=9&token=d', name: 'logistics_tsv_tracking_600.tsv' },
    ]);

    expect(promptBlock).toContain('Sheet "Orders_Raw":');
    expect(promptBlock).toContain('Sheet "Returns_Adjustment":');
    expect(promptBlock).toContain('Delimiter: ";"');

    const manifest = await tmpManager.readJsonFromFile<TurnBatchManifest>(
      'turn-data-batch-1',
      ATTACHMENT_CONSTANTS.MANIFEST_FILENAME,
    );
    expect(manifest.totalFiles).toBe(4);
    expect(manifest.files[2].schema?.sheetSchemas).toHaveLength(2);
  });

  it('offloads repeated tool CSV payloads collision-free and verifies mock compute JSON output parity', async () => {
    const rawCsv = await fs.promises.readFile(path.join(DATA_DIR, 'erp_semicolon_bom_accounts_800.csv'), 'utf8');
    const first = await tryOffloadPayloadToDisk('drive.read', rawCsv, 'turn-offload-eval', tmpManager, 1000, {
      allowRawTextOffload: true,
    });
    const second = await tryOffloadPayloadToDisk('drive.read', rawCsv, 'turn-offload-eval', tmpManager, 1000, {
      allowRawTextOffload: true,
    });
    expect(JSON.parse(first ?? '{}').filename).toBe('source_drive_read.txt');
    expect(JSON.parse(second ?? '{}').filename).toBe('source_drive_read_2.txt');

    const mockCompute = createMockComputeProvider();
    const res = await mockCompute.call('run_python', { code: 'print("eval ok")', turn_id: 'turn-offload-eval' });
    const text = res.content?.[0].text ?? '';
    expect(isComputeSuccessExitZero(text)).toBe(true);
  });

  it('delegates dirty staging to ITabularProfiler when active and falls back cleanly to TS profiler when null', async () => {
    const erpBuf = await fs.promises.readFile(path.join(DATA_DIR, 'erp_semicolon_bom_accounts_800.csv'));
    const storage: IStorageService = {
      createPresignedUploadUrl: jest.fn(),
      saveStream: jest.fn(),
      getFile: jest.fn().mockResolvedValue({ buffer: erpBuf, contentType: 'text/csv' }),
    };
    const fallbackProfiler: jest.Mocked<ITabularProfiler> = {
      profileFile: jest.fn().mockResolvedValue(null),
    };

    const staging = new TurnArtifactStagingService(tmpManager, storage, fallbackProfiler);
    const block = await staging.stageAndBuildPromptBlock('turn-eval-fallback', [
      { url: 'http://localhost:3000/api/storage/local/attachments/erp.csv', name: 'erp_semicolon_bom_accounts_800.csv' },
    ]);

    expect(fallbackProfiler.profileFile).toHaveBeenCalledWith({
      turnId: 'turn-eval-fallback',
      filename: 'erp_semicolon_bom_accounts_800.csv',
      maxSampleRows: ATTACHMENT_CONSTANTS.SCHEMA_PREVIEW_SAMPLE_ROWS,
    });
    expect(block).toContain('0011004120002');
    expect(block).toContain('SqlTables: erp_semicolon_bom_accounts_800');
  });

  it('prints exact DuckDB SqlTables for digit-prefixed UUID attachments and prioritizes ETL guidance', async () => {
    const invBuf = await fs.promises.readFile(path.join(DATA_DIR, 'accounting_invoices_1800_dirty.csv'));
    const xlsxBuf = await fs.promises.readFile(path.join(DATA_DIR, 'enterprise_orders_2500_dirty.xlsx'));
    const xlsxMime =
      ATTACHMENT_CONSTANTS.MIME_BY_EXTENSION.xlsx ??
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const fileMap = new Map<string, { buf: Buffer; mime: string }>([
      ['att/uuid-inv.csv', { buf: invBuf, mime: 'text/csv' }],
      ['att/orders.xlsx', { buf: xlsxBuf, mime: xlsxMime }],
    ]);
    const storage: IStorageService = {
      createPresignedUploadUrl: jest.fn(),
      saveStream: jest.fn(),
      getFile: jest.fn(async (key: string) => {
        const hit = fileMap.get(key);
        if (!hit) throw new Error(`Missing test key ${key}`);
        return { buffer: hit.buf, contentType: hit.mime };
      }),
    };

    const staging = new TurnArtifactStagingService(tmpManager, storage);
    const block = await staging.stageAndBuildPromptBlock('turn-eval-sqltables', [
      { url: 'http://localhost:3000/api/storage/local/att/uuid-inv.csv', name: '5a081dfe-2b25-44b6-be53-dca2ef7f09a5.csv' },
      { url: 'http://localhost:3000/api/storage/local/att/orders.xlsx', name: 'enterprise_orders_2500_dirty.xlsx' },
    ]);

    expect(block).toContain('SqlTables: t_5a081dfe_2b25_44b6_be53_dca2ef7f09a5');
    expect(block).toContain(
      'SqlTables: enterprise_orders_2500_dirty__Orders_Raw, enterprise_orders_2500_dirty__Returns_Adjustment',
    );

    const guidance = buildCapabilityToolGuidance([
      'compute__run_python',
      'etl__etl_query',
      'etl__etl_transform',
    ]);
    expect(guidance.indexOf('[ETL DUCKDB')).toBeGreaterThan(-1);
    expect(guidance.indexOf('[PYTHON SANDBOX')).toBeGreaterThan(guidance.indexOf('[ETL DUCKDB'));
  });
});
