import type { McpToolDto } from '../../../contracts/dtos/mcp.dto';
import {
  extractMissingElicitationSpec,
  normalizeLlmElicitationSpec,
  parseStructuredElicitationError,
} from './elicitation-schema.util';

describe('elicitation-schema.util', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('extractMissingElicitationSpec (AC-1)', () => {
    const appendRowTool: McpToolDto = {
      name: 'append_row',
      description: 'Append a row to sheet',
      inputSchema: {
        type: 'object',
        required: ['spreadsheetId', 'sheetName', 'mode', 'notify'],
        properties: {
          spreadsheetId: { type: 'string', title: 'ID Bảng tính' },
          sheetName: { type: 'string', description: 'Tên tab đích' },
          mode: { type: 'string', enum: ['append', 'overwrite'] },
          notify: { type: 'boolean', default: true },
        },
      },
    };

    it('TC-01: extracts 1-3 missing primitive/enum required fields with metadata', () => {
      const spec = extractMissingElicitationSpec(
        appendRowTool,
        { spreadsheetId: 'sheet-1', mode: '' },
        'append_row',
      );

      expect(spec).not.toBeNull();
      expect(spec?.source).toBe('schema');
      expect(spec?.fields).toEqual([
        {
          name: 'sheetName',
          label: 'sheetName',
          type: 'string',
          required: true,
          description: 'Tên tab đích',
        },
        {
          name: 'mode',
          label: 'mode',
          type: 'enum',
          required: true,
          enumValues: ['append', 'overwrite'],
        },
      ]);
    });

    it('TC-02: returns null when all required fields are already supplied', () => {
      const spec = extractMissingElicitationSpec(
        appendRowTool,
        {
          spreadsheetId: 'sheet-1',
          sheetName: 'Orders',
          mode: 'append',
          notify: false,
        },
        'append_row',
      );

      expect(spec).toBeNull();
    });

    it('TC-02: skips discovery tools even when required arguments are missing', () => {
      const listTool: McpToolDto = {
        name: 'list_spreadsheets',
        description: 'List sheets',
        inputSchema: {
          type: 'object',
          required: ['folderId'],
          properties: { folderId: { type: 'string' } },
        },
      };

      expect(extractMissingElicitationSpec(listTool, {}, 'list_spreadsheets')).toBeNull();
      expect(extractMissingElicitationSpec(listTool, {}, 'search_files')).toBeNull();
    });

    it('TC-02: returns null when more than 3 required fields without defaults are missing', () => {
      const manyRequiredTool: McpToolDto = {
        name: 'create_report',
        description: 'Create report',
        inputSchema: {
          type: 'object',
          required: ['f1', 'f2', 'f3', 'f4'],
          properties: {
            f1: { type: 'string' },
            f2: { type: 'string' },
            f3: { type: 'string' },
            f4: { type: 'string' },
          },
        },
      };

      expect(extractMissingElicitationSpec(manyRequiredTool, {}, 'create_report')).toBeNull();
    });

    it('TC-02: returns null when a missing required field has nested object or array type', () => {
      const complexTool: McpToolDto = {
        name: 'batch_update',
        description: 'Batch update',
        inputSchema: {
          type: 'object',
          required: ['rows'],
          properties: {
            rows: { type: 'array', items: { type: 'object' } },
          },
        },
      };

      expect(extractMissingElicitationSpec(complexTool, {}, 'batch_update')).toBeNull();
    });

    it('TC-02b: skips schema elicitation for LLM-synthesized sql/code/query parameters (etl_transform, run_python)', () => {
      const etlTransformTool: McpToolDto = {
        name: 'etl_transform',
        description: 'Run DuckDB SQL pipeline',
        inputSchema: {
          type: 'object',
          required: ['turnId', 'sql'],
          properties: {
            turnId: { type: 'string' },
            sql: { type: 'string', description: 'DuckDB SELECT query' },
          },
        },
      };
      const pythonTool: McpToolDto = {
        name: 'run_python',
        description: 'Run Python code',
        inputSchema: {
          type: 'object',
          required: ['code'],
          properties: {
            code: { type: 'string' },
          },
        },
      };

      expect(extractMissingElicitationSpec(etlTransformTool, {}, 'etl_transform')).toBeNull();
      expect(extractMissingElicitationSpec(pythonTool, {}, 'run_python')).toBeNull();
    });

    it('TC-02c: skips schema elicitation for any tool marked readOnlyHint=true', () => {
      const readOnlyTool: McpToolDto = {
        name: 'custom_lookup',
        description: 'Custom read-only lookup',
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: 'object',
          required: ['filter'],
          properties: { filter: { type: 'string' } },
        },
      };

      expect(extractMissingElicitationSpec(readOnlyTool, {}, 'custom_lookup')).toBeNull();
    });
  });

  describe('parseStructuredElicitationError (AC-2)', () => {
    it('TC-04: parses valid ELICITATION_REQUIRED JSON payload into ElicitationSpec', () => {
      const payload = JSON.stringify({
        code: 'ELICITATION_REQUIRED',
        message: 'Chọn bảng tính đích',
        fields: [
          {
            name: 'spreadsheetId',
            label: 'Bảng tính',
            type: 'enum',
            required: true,
            enumValues: ['sheet-a', 'sheet-b'],
          },
          {
            name: 'dryRun',
            type: 'boolean',
            defaultValue: false,
          },
        ],
      });

      const spec = parseStructuredElicitationError(payload, 'append_row');

      expect(spec).toEqual({
        message: 'Chọn bảng tính đích',
        source: 'tool_error',
        fields: [
          {
            name: 'spreadsheetId',
            label: 'Bảng tính',
            type: 'enum',
            required: true,
            enumValues: ['sheet-a', 'sheet-b'],
          },
          {
            name: 'dryRun',
            label: 'dryRun',
            type: 'boolean',
            required: true,
          },
        ],
      });
    });

    it('TC-05: returns null for malformed JSON, wrong error code, or empty fields without url', () => {
      expect(parseStructuredElicitationError('plain text error', 'append_row')).toBeNull();
      expect(
        parseStructuredElicitationError(
          JSON.stringify({ code: 'VALIDATION_ERROR', fields: [{ name: 'a' }] }),
          'append_row',
        ),
      ).toBeNull();
      expect(
        parseStructuredElicitationError(
          JSON.stringify({ code: 'ELICITATION_REQUIRED', fields: [] }),
          'append_row',
        ),
      ).toBeNull();
    });
  });

  describe('normalizeLlmElicitationSpec (AC-8, AC-9)', () => {
    it('normalizes valid 1-3 fields with source="llm_prompt" and trims enumValues', () => {
      const spec = normalizeLlmElicitationSpec({
        message: 'Cần thông tin Google Sheet',
        fields: [
          {
            name: 'spreadsheetId',
            label: 'ID/URL Bảng tính',
            type: 'string',
            required: true,
          },
          {
            name: 'mode',
            label: 'Chế độ ghi',
            type: 'enum',
            enumValues: ['append', 'overwrite'],
          },
        ],
      });

      expect(spec).toEqual({
        message: 'Cần thông tin Google Sheet',
        source: 'llm_prompt',
        fields: [
          {
            name: 'spreadsheetId',
            label: 'ID/URL Bảng tính',
            type: 'string',
            required: true,
          },
          {
            name: 'mode',
            label: 'Chế độ ghi',
            type: 'enum',
            required: true,
            enumValues: ['append', 'overwrite'],
          },
        ],
      });
    });

    it('TC-04: caps normalized fields at maximum 3 fields', () => {
      const spec = normalizeLlmElicitationSpec({
        message: 'Nhập nhiều trường',
        fields: [
          { name: 'f1', label: 'F1', type: 'string' },
          { name: 'f2', label: 'F2', type: 'string' },
          { name: 'f3', label: 'F3', type: 'string' },
          { name: 'f4', label: 'F4', type: 'string' },
          { name: 'f5', label: 'F5', type: 'string' },
        ],
      });

      expect(spec?.fields).toHaveLength(3);
      expect(spec?.fields.map((f) => f.name)).toEqual(['f1', 'f2', 'f3']);
    });

    it('TC-03: falls back to default message when message is blank and returns null for malformed or empty fields', () => {
      expect(
        normalizeLlmElicitationSpec({
          message: '',
          fields: [{ name: 'a', label: 'A', type: 'string' }],
        }),
      ).toEqual({
        message: 'Vui lòng bổ sung thông tin để tiếp tục:',
        source: 'llm_prompt',
        fields: [{ name: 'a', label: 'A', type: 'string', required: true }],
      });
      expect(normalizeLlmElicitationSpec(null)).toBeNull();
      expect(normalizeLlmElicitationSpec({ message: 'Hỏi', fields: [] })).toBeNull();
      expect(
        normalizeLlmElicitationSpec({
          message: 'Hỏi',
          fields: [{ name: '', label: 'A', type: 'string' }],
        }),
      ).toBeNull();
    });
  });
});
