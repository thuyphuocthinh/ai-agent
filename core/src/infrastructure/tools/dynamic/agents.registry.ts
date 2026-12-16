/**
 * Khai tĩnh 1 dòng/agent — chỉ nơi agent chạy + provider tương ứng.
 * KHÔNG khai tool ở đây — tool list lấy trực tiếp qua MCP `listTools()`
 * (xem McpToolConnectorService) để luôn khớp đúng với agent thật, không phải
 * bản copy tay dễ lệch.
 */
export type ToolListCacheScope = 'shared' | 'per-owner';

export interface AgentRegistryEntry {
  label: string;
  endpoint: string | undefined;
  /** Tùy chọn ghi đè phạm vi cache `listTools()` (mặc định tự tách theo owner nếu có authHeader). */
  toolListScope?: ToolListCacheScope;
}

export const AGENT_REGISTRY: Record<string, AgentRegistryEntry> = {
  sql_server: {
    label: 'SQL Server',
    endpoint: process.env.AGENT_SQL_SERVER_URL,
  },
  github: {
    label: 'GitHub',
    endpoint: process.env.AGENT_GITHUB_URL,
  },
  google_sheets: {
    label: 'Google Sheets',
    endpoint: process.env.AGENT_GOOGLE_SHEETS_URL,
  },
  google_docs: {
    label: 'Google Docs',
    endpoint: process.env.AGENT_GOOGLE_DOCS_URL,
  },
  google_mail: {
    label: 'Gmail',
    endpoint: process.env.AGENT_GOOGLE_MAIL_URL,
  },
  google_drive: {
    label: 'Google Drive',
    endpoint: process.env.AGENT_GOOGLE_DRIVE_URL,
  },
  google_calendar: {
    label: 'Google Calendar',
    endpoint: process.env.AGENT_GOOGLE_CALENDAR_URL,
  },
  slack: {
    label: 'Slack',
    endpoint: process.env.AGENT_SLACK_URL,
  },
  notion: {
    label: 'Notion',
    endpoint: process.env.AGENT_NOTION_URL,
  },
  kintone: {
    label: 'Kintone CRM',
    endpoint: process.env.AGENT_KINTONE_URL,
  },
  // Agent HỆ THỐNG — không phải kết nối tới hệ thống ngoài, không cần user
  // connect (xem SupervisorService.getSystemAgents()).
  compute: {
    label: 'Python Compute',
    endpoint: process.env.AGENT_COMPUTE_URL,
  },
  etl: {
    label: 'Declarative ETL (DuckDB)',
    endpoint: process.env.AGENT_ETL_URL,
  },
};

if (process.env.MOCK_TOOLS === 'true') {
  for (const id of Object.keys(AGENT_REGISTRY)) {
    if (id === 'etl') continue;
    AGENT_REGISTRY[id].endpoint ??= `mock://${id}`;
  }
}

