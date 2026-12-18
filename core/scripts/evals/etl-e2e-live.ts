import * as fs from 'node:fs';
import * as path from 'node:path';
import { config as loadEnv } from 'dotenv';

loadEnv({ path: [path.resolve(__dirname, '../../.env'), path.resolve(__dirname, '../../../.env')] });

interface E2eScenario {
  readonly id: string;
  readonly label: string;
  readonly files: readonly string[];
  readonly prompt: string;
  readonly expectedToolPrefixes: readonly string[];
  readonly forbiddenToolPrefixes?: readonly string[];
  readonly expectedSkill?: string;
  readonly expectErrorRowsCsv: boolean;
  readonly expectTransformedMatrix?: boolean;
}

interface ToolCallTrace {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  status: 'pending' | 'done' | 'error';
  outputPreview?: string;
  errorText?: string;
}

interface StreamSummary {
  readonly sessionId: string;
  readonly skillsActivated: string[];
  readonly personas: string[];
  readonly statusLabels: string[];
  readonly toolCalls: ToolCallTrace[];
  readonly turnIds: string[];
  readonly approvalEvents: Array<{ kind: string; tool?: string; summary?: string }>;
  readonly errors: string[];
  readonly finishReason?: string;
  replyText: string;
  readonly durationMs: number;
}

interface ArtifactInspection {
  readonly turnId?: string;
  readonly artifactDir?: string;
  readonly errorRowsExists: boolean;
  readonly errorRowsCount: number;
  readonly errorRowsHeaders: string[];
  readonly hasSourceFileCol: boolean;
  readonly transformedMatrixExists: boolean;
  readonly transformedMatrixCount: number;
  readonly filesOnDisk: string[];
  httpListedFiles?: string[];
  httpDownloadOk?: boolean;
}

interface ScenarioOutcome {
  readonly id: string;
  readonly label: string;
  readonly passed: boolean;
  readonly reasons: string[];
  readonly stream: StreamSummary;
  readonly artifacts: ArtifactInspection;
}

interface CliOptions {
  readonly baseUrl: string;
  readonly onlyIds: Set<string> | null;
  readonly timeoutMs: number;
  readonly reportJsonPath?: string;
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.json': 'application/json',
  '.jsonl': 'application/jsonl',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
  '.pdf': 'application/pdf',
};

const E2E_SCENARIOS: readonly E2eScenario[] = [
  {
    id: '7.1',
    label: 'Multi-file merge (3 schemas) -> compute.run_python',
    files: [
      'data/files/accounting_invoices_1800_dirty.csv',
      'data/files/hr_timesheet_raw_2000.csv',
      'data/files/logistics_tsv_tracking_600.tsv',
    ],
    prompt:
      'Gộp tất cả các file đính kèm, chuẩn hóa và lọc các dòng lỗi (giá trị âm/thiếu) ra error_rows.csv kèm tên file nguồn, rồi tổng hợp tóm tắt cho tôi.',
    expectedToolPrefixes: ['compute.run_python'],
    forbiddenToolPrefixes: ['etl.'],
    expectErrorRowsCsv: true,
    expectTransformedMatrix: true,
  },
  {
    id: '7.2',
    label: 'Multi-file SQL JOIN (CSV ; + CSV + XLSX 2 sheets) -> etl',
    files: [
      'data/files/erp_semicolon_bom_accounts_800.csv',
      'data/files/accounting_invoices_1800_dirty.csv',
      'data/files/enterprise_orders_2500_dirty.xlsx',
    ],
    prompt:
      'Dùng SQL đối soát JOIN theo tên đối tác (beneficiary_name / vendor_name / customer_name) giữa các file đính kèm, xuất các dòng có số lượng/giá trị âm hoặc thiếu ra error_rows.csv kèm tên file nguồn và tổng hợp tóm tắt cho tôi.',
    expectedToolPrefixes: ['etl.'],
    forbiddenToolPrefixes: ['compute.run_python'],
    expectErrorRowsCsv: true,
  },
  {
    id: '8.1',
    label: 'Domain Playbook: bank-statement-reconcile',
    files: ['data/files/erp_semicolon_bom_accounts_800.csv'],
    prompt:
      'Hãy đối soát sao kê ngân hàng tách cột nợ và có với danh sách ủy nhiệm chi đính kèm, chuẩn hóa ngày giao dịch, giữ nguyên số tài khoản dài 16-19 chữ số không bị E+17, lọc các dòng lỗi thiếu tên hoặc tiền âm ra error_rows.csv (kèm source_file) rồi tổng hợp tóm tắt.',
    expectedToolPrefixes: ['etl.'],
    expectedSkill: 'bank-statement-reconcile',
    expectErrorRowsCsv: true,
  },
  {
    id: '8.2',
    label: 'Domain Playbook: ecommerce-payout-reconcile (2-sheet XLSX)',
    files: ['data/files/enterprise_orders_2500_dirty.xlsx'],
    prompt:
      'Đối chiếu đơn hàng nhiều SKU trên Shopee và hoàn trả Returns_Adjustment trong file enterprise_orders_2500_dirty.xlsx, chuẩn hóa kênh bán/ngày/tiền, lọc đơn số lượng <= 0 hoặc giá âm ra error_rows.csv (kèm source_file) và tổng hợp doanh thu theo kênh.',
    expectedToolPrefixes: ['etl.'],
    expectedSkill: 'ecommerce-payout-reconcile',
    expectErrorRowsCsv: true,
  },
  {
    id: '9.1',
    label: 'Mixed .zip (TT78 XML + 6p PDF + JSONL) -> DuckDB SQL',
    files: ['data/files/enterprise_reconcile_pack.zip'],
    prompt:
      'Giải nén và đối soát toàn bộ chứng từ trong gói enterprise_reconcile_pack.zip bằng SQL: 1. Nối bảng hóa đơn điện tử TT78 (__header và __items qua invoice_key) với bảng sao kê ngân hàng PDF nhiều trang và log thanh toán JSONL theo số hóa đơn (invoice_no / InvoiceRef) và mã số thuế người bán (giữ nguyên số 0 đầu). 2. Chuẩn hóa tiền và ngày bằng parse_money_smart / parse_date_smart; phát hiện các hóa đơn chênh lệch tiền giữa HĐĐT và sao kê, các giao dịch có số tiền âm/ngoặc đơn, hoặc ngày hóa đơn không tồn tại (như 31/02/2026) để xuất ra error_rows.csv kèm source_file, rồi tổng hợp báo cáo chênh lệch theo nhà cung cấp.',
    expectedToolPrefixes: ['etl.'],
    expectErrorRowsCsv: true,
  },
  {
    id: '9.2',
    label: '8p skewed scan PDF (OCR) + ERP CSV ; BOM -> DuckDB SQL',
    files: [
      'data/files/bien_ban_nghiem_thu_scan.pdf',
      'data/files/erp_semicolon_bom_accounts_800.csv',
    ],
    prompt:
      'Đọc biên bản nghiệm thu dạng ảnh scan nhiều trang trong file bien_ban_nghiem_thu_scan.pdf và đối chiếu với sổ ủy nhiệm chi erp_semicolon_bom_accounts_800.csv: 1. Kiểm tra bảng dữ liệu được OCR trích xuất từ PDF scan (bien_ban_nghiem_thu_scan__table) gồm đủ 6 cột MaCT, MST_NCC, DonViCungCap, SoTien, TrangThai và parseWarning OCR. 2. Dùng parse_money_smart(SoTien) chuẩn hóa số tiền có dấu chấm nghìn/ngoặc đơn; đối chiếu theo MST_NCC / đơn vị với erp_semicolon_bom_accounts_800, lọc toàn bộ các chứng từ ERROR / LOI AM / tiền âm từ cả 2 file ra error_rows.csv kèm source_file rồi tổng hợp báo cáo theo trạng thái.',
    expectedToolPrefixes: ['etl.'],
    expectErrorRowsCsv: true,
  },
  {
    id: 'RS-1',
    label: 'Real external PDFs (camelot_foo.pdf + tabula_eu_002.pdf)',
    files: [
      'data/real-samples/pdf-tables/camelot_foo.pdf',
      'data/real-samples/pdf-tables/tabula_eu_002.pdf',
    ],
    prompt:
      'Đọc và kiểm tra cấu trúc bảng trích xuất từ 2 file PDF đính kèm (camelot_foo__table và tabula_eu_002__table) bằng SQL: thống kê số dòng mỗi bảng, tách các dòng có ô trống/NULL hoặc giá trị bất thường ra error_rows.csv kèm cột source_file, rồi tóm tắt nội dung 2 bảng.',
    expectedToolPrefixes: ['etl.'],
    expectErrorRowsCsv: true,
  },
  {
    id: 'RS-2',
    label: 'Real external .zip + Camelot image scan PDF',
    files: [
      'data/real-samples/mixed_real_pack.zip',
      'data/real-samples/ocr-scans/camelot_real_image_scan.pdf',
    ],
    prompt:
      'Giải nén gói mixed_real_pack.zip và đọc thêm file scan camelot_real_image_scan.pdf. Dùng SQL liệt kê danh sách các bảng đã trích xuất, đếm số dòng từng bảng, xuất các dòng lỗi hoặc thiếu dữ liệu ra error_rows.csv (kèm source_file) và tóm tắt kết quả.',
    expectedToolPrefixes: ['etl.'],
    expectErrorRowsCsv: true,
  },
];

function parseCliOptions(argv: readonly string[]): CliOptions {
  const baseUrlArg = argv.find((arg) => arg.startsWith('--url='));
  const onlyArg = argv.find((arg) => arg.startsWith('--only='));
  const timeoutArg = argv.find((arg) => arg.startsWith('--timeout-ms='));
  const reportArg = argv.find((arg) => arg.startsWith('--report='));

  const baseUrl = baseUrlArg
    ? baseUrlArg.slice('--url='.length).replace(/\/+$/, '')
    : `http://127.0.0.1:${process.env.PORT || '3000'}`;
  const onlyIds = onlyArg
    ? new Set(
        onlyArg
          .slice('--only='.length)
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      )
    : null;
  const timeoutMs = timeoutArg ? Number(timeoutArg.slice('--timeout-ms='.length)) : 180_000;
  const reportJsonPath = reportArg ? reportArg.slice('--report='.length) : undefined;

  return { baseUrl, onlyIds, timeoutMs, reportJsonPath };
}

function resolveMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_BY_EXTENSION[ext];
  if (!mime) {
    throw new Error(`Unsupported test fixture extension: ${filePath}`);
  }
  return mime;
}

async function uploadAttachment(baseUrl: string, repoRoot: string, relPath: string): Promise<string> {
  const fullPath = path.resolve(repoRoot, relPath);
  const buffer = await fs.promises.readFile(fullPath);
  const filename = path.basename(fullPath);
  const contentType = resolveMimeType(filename);

  const presignRes = await fetch(`${baseUrl}/api/storage/presigned-url`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ filename, contentType }),
  });
  if (!presignRes.ok) {
    throw new Error(`Presigned URL failed (${presignRes.status}) for ${filename}: ${await presignRes.text()}`);
  }

  const presignBody = (await presignRes.json()) as {
    data?: { uploadUrl?: string; publicUrl?: string };
    uploadUrl?: string;
    publicUrl?: string;
  };
  const uploadUrl = presignBody.data?.uploadUrl ?? presignBody.uploadUrl;
  const publicUrl = presignBody.data?.publicUrl ?? presignBody.publicUrl;
  if (!uploadUrl || !publicUrl) {
    throw new Error(`Missing uploadUrl/publicUrl in presign response for ${filename}`);
  }

  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': contentType },
    body: buffer,
  });
  if (!putRes.ok) {
    throw new Error(`PUT upload failed (${putRes.status}) for ${filename}: ${await putRes.text()}`);
  }

  return publicUrl;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function extractTurnIds(input: Record<string, unknown>, collector: Set<string>): void {
  const direct = input.turnId;
  if (typeof direct === 'string' && direct.trim()) {
    collector.add(direct.trim());
  }
  const preview = input.preview;
  if (typeof preview === 'string') {
    const match = /turn-[a-zA-Z0-9-]+/.exec(preview);
    if (match) {
      collector.add(match[0]);
    }
  }
  for (const key of ['filePath', 'outputPath', 'sql']) {
    const val = input[key];
    if (typeof val === 'string') {
      const match = /\/tmp\/artifacts\/([^/\\'"\s]+)/.exec(val);
      if (match && match[1]) {
        collector.add(match[1]);
      }
    }
  }
}

function handleParsedSseEvent(
  rawJson: string,
  state: {
    skillsActivated: Set<string>;
    personas: string[];
    statusLabels: string[];
    toolCallsById: Map<string, ToolCallTrace>;
    toolCallOrder: ToolCallTrace[];
    turnIds: Set<string>;
    approvalEvents: Array<{ kind: string; tool?: string; summary?: string }>;
    errors: string[];
    textDeltas: string[];
    finalReply?: string;
    finishReason?: string;
  },
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return;
  }
  const chunk = asRecord(parsed);
  const type = typeof chunk.type === 'string' ? chunk.type : '';

  if (type === 'data-persona') {
    const data = asRecord(chunk.data);
    const name = typeof data.name === 'string' ? data.name : typeof data.id === 'string' ? data.id : JSON.stringify(data);
    if (!state.personas.includes(name)) {
      state.personas.push(name);
    }
    return;
  }

  if (type === 'data-status') {
    const data = asRecord(chunk.data);
    if (typeof data.label === 'string') {
      state.statusLabels.push(data.label);
    }
    if (Array.isArray(data.skills)) {
      for (const skill of data.skills) {
        const rec = asRecord(skill);
        let skillSlugOrName = '';
        if (typeof rec.slug === 'string' && rec.slug) {
          skillSlugOrName = rec.slug;
        } else if (typeof rec.name === 'string') {
          skillSlugOrName = rec.name;
        }
        if (skillSlugOrName) {
          state.skillsActivated.add(skillSlugOrName);
        }
      }
    }
    return;
  }

  if (type === 'tool-input-available') {
    const toolCallId = typeof chunk.toolCallId === 'string' ? chunk.toolCallId : `call-${state.toolCallOrder.length + 1}`;
    const toolName = typeof chunk.toolName === 'string' ? chunk.toolName : 'unknown';
    const input = asRecord(chunk.input);
    extractTurnIds(input, state.turnIds);
    const trace: ToolCallTrace = { toolCallId, toolName, input, status: 'pending' };
    state.toolCallsById.set(toolCallId, trace);
    state.toolCallOrder.push(trace);
    return;
  }

  if (type === 'tool-output-available') {
    const toolCallId = typeof chunk.toolCallId === 'string' ? chunk.toolCallId : '';
    const trace = state.toolCallsById.get(toolCallId);
    const preview = typeof chunk.output === 'string' ? chunk.output : JSON.stringify(chunk.output ?? '');
    if (trace) {
      trace.status = 'done';
      trace.outputPreview = preview.slice(0, 400);
    }
    const turnMatch = /\/tmp\/artifacts\/([^/\\'"\s]+)/.exec(preview);
    if (turnMatch && turnMatch[1]) {
      state.turnIds.add(turnMatch[1]);
    }
    return;
  }

  if (type === 'tool-output-error') {
    const toolCallId = typeof chunk.toolCallId === 'string' ? chunk.toolCallId : '';
    const errorText = typeof chunk.errorText === 'string' ? chunk.errorText : 'Tool execution error';
    const trace = state.toolCallsById.get(toolCallId);
    if (trace) {
      trace.status = 'error';
      trace.errorText = errorText.slice(0, 400);
    }
    return;
  }

  if (type === 'data-approval' || type === 'data-clarification') {
    const data = asRecord(chunk.data);
    let toolLabel: string | undefined;
    if (typeof data.tool === 'string') {
      toolLabel = data.tool;
    } else if (data.tool && typeof data.tool === 'object') {
      const toolObj = asRecord(data.tool);
      const name = typeof toolObj.name === 'string' ? toolObj.name : undefined;
      toolLabel = name;
    }
    state.approvalEvents.push({
      kind: typeof data.kind === 'string' ? data.kind : type,
      tool: toolLabel,
      summary: typeof data.friendlySummary === 'string' ? data.friendlySummary : undefined,
    });
    return;
  }

  if (type === 'text-delta') {
    if (typeof chunk.delta === 'string') {
      state.textDeltas.push(chunk.delta);
    }
    return;
  }

  if (type === 'data-reply') {
    const data = asRecord(chunk.data);
    if (typeof data.text === 'string' && data.text.trim()) {
      state.finalReply = data.text;
    }
    return;
  }

  if (type === 'error') {
    const errorText = typeof chunk.errorText === 'string' ? chunk.errorText : JSON.stringify(chunk);
    state.errors.push(errorText);
    return;
  }

  if (type === 'finish') {
    state.finishReason = typeof chunk.finishReason === 'string' ? chunk.finishReason : 'stop';
  }
}

async function sendChatTurn(
  baseUrl: string,
  prompt: string,
  fileUrls: readonly string[],
  timeoutMs: number,
): Promise<StreamSummary> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const state = {
    skillsActivated: new Set<string>(),
    personas: [] as string[],
    statusLabels: [] as string[],
    toolCallsById: new Map<string, ToolCallTrace>(),
    toolCallOrder: [] as ToolCallTrace[],
    turnIds: new Set<string>(),
    approvalEvents: [] as Array<{ kind: string; tool?: string; summary?: string }>,
    errors: [] as string[],
    textDeltas: [] as string[],
    finalReply: undefined as string | undefined,
    finishReason: undefined as string | undefined,
  };

  let sessionId = '';
  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, files: [...fileUrls] }),
      signal: controller.signal,
    });

    sessionId = res.headers.get('x-playground-session') ?? '';
    if (!res.ok || !res.body) {
      throw new Error(`POST /api/chat failed (${res.status}): ${await res.text()}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const payload = line.slice('data: '.length).trim();
        if (!payload || payload === '[DONE]') continue;
        handleParsedSseEvent(payload, state);
      }
    }
  } finally {
    clearTimeout(timer);
  }

  const replyText = state.finalReply ?? state.textDeltas.join('');
  return {
    sessionId,
    skillsActivated: [...state.skillsActivated],
    personas: state.personas,
    statusLabels: state.statusLabels,
    toolCalls: state.toolCallOrder,
    turnIds: [...state.turnIds],
    approvalEvents: state.approvalEvents,
    errors: state.errors,
    finishReason: state.finishReason,
    replyText,
    durationMs: Date.now() - startedAt,
  };
}

function getArtifactsRoot(): string {
  const configured = process.env.ARTIFACTS_DIR;
  if (configured && configured.trim()) {
    return path.resolve(configured.trim());
  }
  return path.resolve(__dirname, '../../../.tmp/artifacts');
}

async function resolveTurnDir(
  artifactsRoot: string,
  turnIds: readonly string[],
  knownDirsBefore: ReadonlySet<string>,
): Promise<{ turnId?: string; artifactDir?: string }> {
  for (const turnId of turnIds) {
    const candidate = path.join(artifactsRoot, turnId);
    if (fs.existsSync(candidate)) {
      return { turnId, artifactDir: candidate };
    }
  }

  if (!fs.existsSync(artifactsRoot)) {
    return {};
  }
  const entries = await fs.promises.readdir(artifactsRoot, { withFileTypes: true });
  const newlyCreated = entries
    .filter((entry) => entry.isDirectory() && !knownDirsBefore.has(entry.name))
    .map((entry) => ({
      name: entry.name,
      fullPath: path.join(artifactsRoot, entry.name),
      mtimeMs: fs.statSync(path.join(artifactsRoot, entry.name)).mtimeMs,
    }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  if (newlyCreated.length > 0) {
    return { turnId: newlyCreated[0].name, artifactDir: newlyCreated[0].fullPath };
  }
  return {};
}

async function inspectArtifacts(
  artifactsRoot: string,
  stream: StreamSummary,
  knownDirsBefore: ReadonlySet<string>,
): Promise<ArtifactInspection> {
  const { turnId, artifactDir } = await resolveTurnDir(artifactsRoot, stream.turnIds, knownDirsBefore);
  if (!artifactDir) {
    return {
      errorRowsExists: false,
      errorRowsCount: 0,
      errorRowsHeaders: [],
      hasSourceFileCol: false,
      transformedMatrixExists: false,
      transformedMatrixCount: 0,
      filesOnDisk: [],
    };
  }

  const filesOnDisk = (await fs.promises.readdir(artifactDir)).sort();
  const errorCsvPath = path.join(artifactDir, 'error_rows.csv');
  let errorRowsExists = false;
  let errorRowsCount = 0;
  let errorRowsHeaders: string[] = [];
  let hasSourceFileCol = false;

  if (fs.existsSync(errorCsvPath)) {
    errorRowsExists = true;
    const raw = (await fs.promises.readFile(errorCsvPath, 'utf8')).replace(/^\uFEFF/, '');
    const nonEmptyLines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (nonEmptyLines.length > 0) {
      errorRowsHeaders = nonEmptyLines[0].split(',').map((h) => h.replace(/^"|"$/g, '').trim());
      hasSourceFileCol = errorRowsHeaders.some((h) => h.toLowerCase() === 'source_file');
      errorRowsCount = Math.max(0, nonEmptyLines.length - 1);
    }
  }

  const matrixPath = path.join(artifactDir, 'transformed_matrix.json');
  let transformedMatrixExists = false;
  let transformedMatrixCount = 0;
  if (fs.existsSync(matrixPath)) {
    transformedMatrixExists = true;
    try {
      const parsed: unknown = JSON.parse(await fs.promises.readFile(matrixPath, 'utf8'));
      if (Array.isArray(parsed)) {
        transformedMatrixCount = parsed.length;
      } else if (parsed && typeof parsed === 'object') {
        const rec = asRecord(parsed);
        const rows = Array.isArray(rec.rows) ? rec.rows : Array.isArray(rec.data) ? rec.data : null;
        transformedMatrixCount = rows ? rows.length : Object.keys(rec).length;
      }
    } catch {
      transformedMatrixCount = 0;
    }
  }

  return {
    turnId,
    artifactDir,
    errorRowsExists,
    errorRowsCount,
    errorRowsHeaders,
    hasSourceFileCol,
    transformedMatrixExists,
    transformedMatrixCount,
    filesOnDisk,
  };
}

function evaluateOutcome(
  scenario: E2eScenario,
  stream: StreamSummary,
  artifacts: ArtifactInspection,
): { passed: boolean; reasons: string[] } {
  const reasons: string[] = [];

  if (stream.errors.length > 0) {
    reasons.push(`SSE error: ${stream.errors.join(' | ')}`);
  }
  if (stream.approvalEvents.length > 0) {
    const kinds = stream.approvalEvents.map((e) => `${e.kind}(${e.tool ?? '?'})`).join(', ');
    reasons.push(`Unexpected checkpoint/pause: ${kinds}`);
  }
  if (stream.replyText.trim().length < 20) {
    reasons.push('Final reply empty or too short');
  }

  const toolNames = stream.toolCalls.map((tc) => tc.toolName);
  const usedExpected = scenario.expectedToolPrefixes.some((prefix) =>
    toolNames.some((name) => name.startsWith(prefix)),
  );
  if (!usedExpected) {
    reasons.push(`Routing mismatch: expected [${scenario.expectedToolPrefixes.join(', ')}], got [${toolNames.join(', ')}]`);
  }

  if (scenario.forbiddenToolPrefixes && scenario.forbiddenToolPrefixes.length > 0) {
    const forbiddenHit = toolNames.filter((name) =>
      scenario.forbiddenToolPrefixes?.some((prefix) => name.startsWith(prefix)),
    );
    if (forbiddenHit.length > 0) {
      reasons.push(`Called unpinned/forbidden tools: [${forbiddenHit.join(', ')}]`);
    }
  }

  if (scenario.expectedSkill && !stream.skillsActivated.includes(scenario.expectedSkill)) {
    reasons.push(`Expected skill "${scenario.expectedSkill}" not activated (got: [${stream.skillsActivated.join(', ')}])`);
  }

  if (scenario.expectErrorRowsCsv) {
    if (!artifacts.errorRowsExists) {
      reasons.push('Missing error_rows.csv on disk');
    } else if (artifacts.errorRowsCount === 0) {
      reasons.push('error_rows.csv has 0 data rows');
    } else if (artifacts.httpDownloadOk === false) {
      reasons.push('Direct HTTP artifact download failed');
    }
  }

  if (scenario.expectTransformedMatrix && !artifacts.transformedMatrixExists) {
    reasons.push('Missing transformed_matrix.json on disk');
  }

  return { passed: reasons.length === 0, reasons };
}

function summarizeTools(toolCalls: readonly ToolCallTrace[]): string {
  const counts = new Map<string, { ok: number; err: number }>();
  for (const tc of toolCalls) {
    const current = counts.get(tc.toolName) ?? { ok: 0, err: 0 };
    if (tc.status === 'error') {
      current.err += 1;
    } else {
      current.ok += 1;
    }
    counts.set(tc.toolName, current);
  }
  return [...counts.entries()]
    .map(([name, c]) => (c.err > 0 ? `${name}×${c.ok + c.err}(err:${c.err})` : `${name}×${c.ok}`))
    .join(', ');
}

function printScenarioReport(outcome: ScenarioOutcome): void {
  const tag = outcome.passed ? 'PASS' : 'FAIL';
  const sec = (outcome.stream.durationMs / 1000).toFixed(1);
  const tools = summarizeTools(outcome.stream.toolCalls) || 'none';
  const skills = outcome.stream.skillsActivated.join(', ') || '-';
  const errInfo = outcome.artifacts.errorRowsExists
    ? `${outcome.artifacts.errorRowsCount} rows (source_file=${outcome.artifacts.hasSourceFileCol})`
    : 'missing';
  const matrixInfo = outcome.artifacts.transformedMatrixExists
    ? `${outcome.artifacts.transformedMatrixCount} items`
    : '-';
  let httpInfo = '-';
  if (outcome.artifacts.httpDownloadOk === true) {
    httpInfo = 'OK';
  } else if (outcome.artifacts.httpDownloadOk === false) {
    httpInfo = 'FAIL';
  }

  console.log(`\n[${tag}] ${outcome.id} — ${outcome.label} (${sec}s, steps=${outcome.stream.toolCalls.length})`);
  console.log(`  Skills : ${skills}`);
  console.log(`  Tools  : ${tools}`);
  console.log(`  Output : error_rows.csv=${errInfo} | transformed_matrix=${matrixInfo} | HTTP download=${httpInfo}`);
  console.log(`  Turn   : ${outcome.artifacts.turnId ?? '?'} | Reply len=${outcome.stream.replyText.length}`);
  if (outcome.reasons.length > 0) {
    for (const reason of outcome.reasons) {
      console.log(`  Issue  : ${reason}`);
    }
  }
}

async function verifyHttpArtifactDownload(
  baseUrl: string,
  artifacts: ArtifactInspection,
): Promise<void> {
  if (!artifacts.turnId || !artifacts.errorRowsExists) {
    return;
  }
  const listRes = await fetch(
    `${baseUrl}/api/storage/artifacts/${encodeURIComponent(artifacts.turnId)}`,
  );
  if (!listRes.ok) {
    artifacts.httpDownloadOk = false;
    return;
  }
  const listBody = (await listRes.json()) as {
    data?: { files?: Array<{ filename?: string; downloadUrl?: string }> };
    files?: Array<{ filename?: string; downloadUrl?: string }>;
  };
  const listed = listBody.data?.files ?? listBody.files ?? [];
  artifacts.httpListedFiles = listed
    .map((f) => f.filename ?? '')
    .filter(Boolean);
  const errorFileEntry = listed.find((f) => f.filename === 'error_rows.csv');
  if (!errorFileEntry?.downloadUrl) {
    artifacts.httpDownloadOk = false;
    return;
  }
  const dlRes = await fetch(`${baseUrl}${errorFileEntry.downloadUrl}`);
  if (!dlRes.ok) {
    artifacts.httpDownloadOk = false;
    return;
  }
  const csvBody = await dlRes.text();
  artifacts.httpDownloadOk =
    artifacts.httpListedFiles.includes('error_rows.csv') &&
    !artifacts.httpListedFiles.includes('manifest.json') &&
    csvBody.trim().length > 0;
}

async function runSingleScenario(
  scenario: E2eScenario,
  baseUrl: string,
  repoRoot: string,
  artifactsRoot: string,
  timeoutMs: number,
): Promise<ScenarioOutcome> {
  const knownDirsBefore = new Set(
    fs.existsSync(artifactsRoot) ? await fs.promises.readdir(artifactsRoot) : [],
  );

  const fileUrls: string[] = [];
  for (const relPath of scenario.files) {
    fileUrls.push(await uploadAttachment(baseUrl, repoRoot, relPath));
  }

  const stream = await sendChatTurn(baseUrl, scenario.prompt, fileUrls, timeoutMs);
  const artifacts = await inspectArtifacts(artifactsRoot, stream, knownDirsBefore);
  await verifyHttpArtifactDownload(baseUrl, artifacts);
  const evaluation = evaluateOutcome(scenario, stream, artifacts);

  return {
    id: scenario.id,
    label: scenario.label,
    passed: evaluation.passed,
    reasons: evaluation.reasons,
    stream,
    artifacts,
  };
}

async function main(): Promise<void> {
  const options = parseCliOptions(process.argv.slice(2));
  const repoRoot = path.resolve(__dirname, '../../..');
  const artifactsRoot = getArtifactsRoot();

  const healthRes = await fetch(`${options.baseUrl}/health`);
  if (!healthRes.ok) {
    throw new Error(`Core server not healthy at ${options.baseUrl}/health (HTTP ${healthRes.status})`);
  }

  const selected = options.onlyIds
    ? E2E_SCENARIOS.filter((s) => options.onlyIds?.has(s.id))
    : E2E_SCENARIOS;

  if (selected.length === 0) {
    throw new Error('No matching scenarios found for --only filter.');
  }

  console.log(`Running ${selected.length} live E2E scenario(s) against ${options.baseUrl} ...`);
  const outcomes: ScenarioOutcome[] = [];

  for (const scenario of selected) {
    try {
      const outcome = await runSingleScenario(
        scenario,
        options.baseUrl,
        repoRoot,
        artifactsRoot,
        options.timeoutMs,
      );
      outcomes.push(outcome);
      printScenarioReport(outcome);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.log(`\n[FAIL] ${scenario.id} — ${scenario.label} (Runner Exception)`);
      console.log(`  Issue  : ${message}`);
      outcomes.push({
        id: scenario.id,
        label: scenario.label,
        passed: false,
        reasons: [message],
        stream: {
          sessionId: '',
          skillsActivated: [],
          personas: [],
          statusLabels: [],
          toolCalls: [],
          turnIds: [],
          approvalEvents: [],
          errors: [message],
          replyText: '',
          durationMs: 0,
        },
        artifacts: {
          errorRowsExists: false,
          errorRowsCount: 0,
          errorRowsHeaders: [],
          hasSourceFileCol: false,
          transformedMatrixExists: false,
          transformedMatrixCount: 0,
          filesOnDisk: [],
        },
      });
    }
  }

  const passedCount = outcomes.filter((o) => o.passed).length;
  const totalSec = (outcomes.reduce((sum, o) => sum + o.stream.durationMs, 0) / 1000).toFixed(1);
  console.log(`\n=== Live E2E Summary: ${passedCount}/${outcomes.length} passed (${totalSec}s total) ===`);

  if (options.reportJsonPath) {
    const outPath = path.resolve(repoRoot, options.reportJsonPath);
    await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
    await fs.promises.writeFile(outPath, JSON.stringify(outcomes, null, 2), 'utf8');
    console.log(`Saved JSON report -> ${outPath}`);
  }

  if (passedCount < outcomes.length) {
    process.exitCode = 1;
  }
}

void main();
