import { Inject, Injectable, Logger } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { ORCHESTRATION_ERROR } from '../../../constants';
import {
  EXTERNAL_HTTP_CLIENT,
  type IExternalHttpClient,
} from '../../../contracts/http/external-http-client.interface';
import {
  InitiateConnectRequestDto,
  InitiateConnectResponseDto,
  ProviderStatusDto,
  SubmitCredentialsRequestDto,
} from '../../../contracts/dtos/mcp-auth.dto';
import { AGENT_REGISTRY } from '../dynamic/agents.registry';

@Injectable()
export class McpAuthClientService {
  private readonly logger = new Logger(McpAuthClientService.name);
  private readonly baseUrl = process.env.MCP_AUTH_BASE_URL;
  private readonly basicAuthHeader: string | undefined;

  constructor(
    @Inject(EXTERNAL_HTTP_CLIENT)
    private readonly httpClient: IExternalHttpClient,
  ) {
    const clientId = process.env.MCP_AUTH_CLIENT_ID;
    const clientSecret = process.env.MCP_AUTH_CLIENT_SECRET;
    this.basicAuthHeader =
      clientId && clientSecret
        ? `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`
        : undefined;
  }

  private extractData<T>(payload: { data?: unknown }, context: string): T {
    if (!payload || payload.data === undefined) {
      throw new Error(
        `mcp-auth response for ${context} is missing the "data" field`,
      );
    }
    return payload.data as T;
  }

  async getConnectionStatus(ownerId: string): Promise<ProviderStatusDto[]> {
    if (process.env.MOCK_TOOLS === 'true') {
      return Object.keys(AGENT_REGISTRY).map((id) => ({
        provider_id: id,
        is_connected: true,
        status: 'connected',
        connected_at: null,
      }));
    }
    if (!this.baseUrl?.trim()) {
      return [];
    }
    try {
      const payload = await this.httpClient.requestJson<{ data?: unknown }>({
        url: `${this.baseUrl}/connect/status`,
        method: 'GET',
        query: { owner_id: ownerId },
        headers: { Authorization: this.basicAuthHeader },
      });
      const data = this.extractData<ProviderStatusDto[]>(
        payload,
        'connect/status',
      );
      if (!Array.isArray(data)) {
        throw new Error(
          'mcp-auth response for connect/status: "data" is not an array',
        );
      }
      return data;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`getConnectionStatus failed: ${message}`);
      throw new RpcException(ORCHESTRATION_ERROR.MCP_AUTH_REQUEST_FAILED);
    }
  }

  async isConnected(ownerId: string, provider: string): Promise<boolean> {
    const statuses = await this.getConnectionStatus(ownerId);
    return statuses.some((s) => s.provider_id === provider && s.is_connected);
  }

  async initiateConnect(
    dto: InitiateConnectRequestDto,
  ): Promise<InitiateConnectResponseDto> {
    try {
      const payload = await this.httpClient.requestJson<{ data?: unknown }>({
        url: `${this.baseUrl}/connect/initiate`,
        method: 'GET',
        query: { owner_id: dto.ownerId, provider: dto.provider },
        headers: { Authorization: this.basicAuthHeader },
      });
      return this.extractData<InitiateConnectResponseDto>(
        payload,
        'connect/initiate',
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`initiateConnect failed: ${message}`);
      throw new RpcException(ORCHESTRATION_ERROR.MCP_AUTH_REQUEST_FAILED);
    }
  }

  async submitCredentials(dto: SubmitCredentialsRequestDto): Promise<void> {
    try {
      await this.httpClient.requestJson<unknown>({
        url: `${this.baseUrl}/connect/submit`,
        method: 'POST',
        body: {
          owner_id: dto.ownerId,
          provider: dto.provider,
          credentials: dto.credentials,
        },
        headers: { Authorization: this.basicAuthHeader },
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`submitCredentials failed: ${message}`);
      throw new RpcException(ORCHESTRATION_ERROR.MCP_AUTH_REQUEST_FAILED);
    }
  }

  async disconnectProvider(ownerId: string, provider: string): Promise<void> {
    try {
      await this.httpClient.requestJson<unknown>({
        url: `${this.baseUrl}/connect/${provider}`,
        method: 'DELETE',
        body: { owner_id: ownerId },
        headers: { Authorization: this.basicAuthHeader },
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`disconnectProvider failed: ${message}`);
      throw new RpcException(ORCHESTRATION_ERROR.MCP_AUTH_REQUEST_FAILED);
    }
  }
}
