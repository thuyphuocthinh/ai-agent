import { Injectable, Logger } from '@nestjs/common';
import { McpAuthClientService } from '../../infrastructure/tools/mcp/mcp-auth-client.service';
import type {
  IUserConnectionResolver,
  UserConnectionProfile,
} from '../security.interface';

/**
 * Adapter nối ProviderPreflightGuard với dịch vụ xác thực thật (mcp_auth)
 * qua McpAuthClientService, thay thế cho dữ liệu giả trong bộ nhớ.
 */
@Injectable()
export class McpAuthConnectionResolver implements IUserConnectionResolver {
  private readonly logger = new Logger(McpAuthConnectionResolver.name);

  constructor(private readonly mcpAuthClient: McpAuthClientService) {}

  async getUserConnection(
    userId: string,
    provider: string,
  ): Promise<UserConnectionProfile | null> {
    try {
      const isConnected = await this.mcpAuthClient.isConnected(
        userId,
        provider,
      );
      return {
        provider,
        isConnected,
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Không thể kiểm tra kết nối mcp_auth cho user=${userId} provider=${provider}: ${message}`,
      );
      return {
        provider,
        isConnected: false,
      };
    }
  }
}
