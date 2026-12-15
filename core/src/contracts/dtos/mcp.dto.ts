export class McpToolAnnotationsDto {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  requiredScopes?: string[];
  isIrreversible?: boolean;
  authType?: string;
}

export class McpToolDto {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  // Chuẩn MCP ToolAnnotations — dùng để Risk Gate (Giai đoạn 3) nhận diện tool
  // rủi ro (destructiveHint) trước khi cho ReactLoop gọi thật.
  annotations?: McpToolAnnotationsDto;
  requiredScopes?: string[];
  isIrreversible?: boolean;
  authType?: string;
}

export class CallToolRequestDto {
  name: string;
  args: Record<string, unknown>;
  provider?: string;
  // Danh tính người gọi (userId hoặc ownerId cũ) — gửi qua header X-Owner-Id
  ownerId?: string;
  userId?: string;
  // Tenant/Workspace ID (tuỳ chọn, phục vụ multi-tenant)
  workspaceId?: string;
  tenantId?: string;
  messageId?: string;
  // Định danh cuộc hội thoại — gửi qua header X-Conversation-Id cho tool giữ phiên
  conversationId?: string;
}

export class CallToolResponseDto {
  content?: Array<{ type: string; text?: string }>;
  // MCP spec: tool báo lỗi qua field này, KHÔNG throw exception lên transport
  // (xem withErrorHandling bên mcp_server) — phải đọc field này để biết tool
  // thật sự thành công hay lỗi.
  isError?: boolean;
}

export class McpResourceDto {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export class McpPromptDto {
  name: string;
  description?: string;
  arguments?: Array<{ name: string; description?: string; required?: boolean }>;
}
