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
  ecom_guest: {
    label: 'Ecom Storefront Guest',
    endpoint: process.env.AGENT_ECOM_GUEST_URL,
  },
  ecom_customer: {
    label: 'Ecom Storefront Customer',
    endpoint: process.env.AGENT_ECOM_CUSTOMER_URL,
  },
  ecom_ops_orders: {
    label: 'Ecom Ops Orders',
    endpoint: process.env.AGENT_ECOM_OPS_ORDERS_URL,
  },
  ecom_ops_inventory: {
    label: 'Ecom Ops Inventory',
    endpoint: process.env.AGENT_ECOM_OPS_INVENTORY_URL,
  },
  ecom_ops_analytics: {
    label: 'Ecom Ops Analytics',
    endpoint: process.env.AGENT_ECOM_OPS_ANALYTICS_URL,
  },
};

if (process.env.MOCK_TOOLS === 'true') {
  for (const id of Object.keys(AGENT_REGISTRY)) {
    AGENT_REGISTRY[id].endpoint ??= `mock://${id}`;
  }
}

