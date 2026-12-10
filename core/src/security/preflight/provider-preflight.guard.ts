import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  ProviderCapabilityCheckResult,
  UserConnectionProfile,
  IUserConnectionResolver,
} from '../security.interface';
import {
  EPreflightStatus,
  EProviderAuthType,
  USER_CONNECTION_RESOLVER,
} from '../constants/security.constants';

/**
 * Capability-Driven Pre-flight Guard:
 * Kiểm tra tính sẵn sàng của công cụ dựa trên phương thức xác thực (EProviderAuthType)
 * và nguồn xác thực thật qua IUserConnectionResolver (mcp_auth).
 */
@Injectable()
export class ProviderPreflightGuard {
  private readonly logger = new Logger(ProviderPreflightGuard.name);

  constructor(
    @Inject(USER_CONNECTION_RESOLVER)
    private connectionResolver?: IUserConnectionResolver,
  ) {}

  /**
   * Thiết lập resolver tùy biến từ bên ngoài (Database Repository hoặc OAuth Service).
   */
  setConnectionResolver(resolver: IUserConnectionResolver): void {
    this.connectionResolver = resolver;
  }

  /**
   * Kiểm tra tính sẵn sàng của Provider và Scopes trước khi agent thực thi tool.
   * - SYSTEM / PUBLIC: Luôn sẵn sàng, không đòi hỏi OAuth của người dùng.
   * - OAUTH2: Kiểm tra kết nối và scopes qua IUserConnectionResolver (mcp_auth).
   * - API_KEY: Kiểm tra cấu hình key hoặc profile kết nối.
   */
  async check(
    userId: string,
    provider: string,
    requiredScopes: string[] = [],
    authType: EProviderAuthType = EProviderAuthType.OAUTH2,
  ): Promise<ProviderCapabilityCheckResult> {
    const normalizedProvider = provider.toLowerCase();

    // 1. Dịch vụ hạ tầng nội bộ (SYSTEM), tài nguyên công khai (PUBLIC), hoặc token ủy quyền động (DELEGATED)
    if (
      authType === EProviderAuthType.SYSTEM ||
      authType === EProviderAuthType.PUBLIC ||
      authType === EProviderAuthType.DELEGATED
    ) {
      return {
        ready: true,
        reason: EPreflightStatus.READY,
        provider: normalizedProvider,
      };
    }

    const profile = await this.resolveProfile(userId, normalizedProvider);

    // 2. Kiểm tra tài khoản đã kết nối chưa
    if (!profile || !profile.isConnected) {
      const connectUrl =
        profile?.connectUrl ||
        `/oauth/${normalizedProvider}/connect?userId=${encodeURIComponent(userId)}`;

      this.logger.warn(
        `Người dùng ${userId} chưa kết nối tới provider "${normalizedProvider}". Cần điều hướng: ${connectUrl}`,
      );

      return {
        ready: false,
        reason: EPreflightStatus.PROVIDER_NOT_CONNECTED,
        provider: normalizedProvider,
        connectUrl,
      };
    }

    // 3. Kiểm tra các OAuth Scopes bắt buộc (khi resolver cung cấp grantedScopes)
    if (requiredScopes.length > 0 && profile.grantedScopes !== undefined) {
      const granted = new Set(profile.grantedScopes);
      const missingScopes = requiredScopes.filter((scope) => !granted.has(scope));

      if (missingScopes.length > 0) {
        const reauthUrl = `/oauth/${normalizedProvider}/authorize?userId=${encodeURIComponent(
          userId,
        )}&scopes=${encodeURIComponent(missingScopes.join(' '))}`;

        this.logger.warn(
          `Người dùng ${userId} thiếu scopes [${missingScopes.join(', ')}] trên provider "${normalizedProvider}"`,
        );

        return {
          ready: false,
          reason: EPreflightStatus.MISSING_OAUTH_SCOPE,
          provider: normalizedProvider,
          missingScopes,
          reauthUrl,
        };
      }
    }

    return {
      ready: true,
      reason: EPreflightStatus.READY,
      provider: normalizedProvider,
    };
  }

  /**
   * Tạo thông điệp hướng dẫn người dùng kết nối hoặc cấp quyền tương tác trực tiếp.
   */
  formatActionableMessage(checkResult: ProviderCapabilityCheckResult): string {
    if (checkResult.ready) {
      return 'Kết nối dịch vụ hợp lệ.';
    }

    if (checkResult.reason === EPreflightStatus.PROVIDER_NOT_CONNECTED) {
      const providerName = checkResult.provider || 'Dịch vụ bên thứ ba';
      return `⚠️ Bạn chưa liên kết tài khoản **${providerName}** với hệ thống.\n👉 [Bấm vào đây để kết nối tài khoản ${providerName}](${checkResult.connectUrl})`;
    }

    if (checkResult.reason === EPreflightStatus.MISSING_OAUTH_SCOPE) {
      const providerName = checkResult.provider || 'Dịch vụ bên thứ ba';
      const scopes = checkResult.missingScopes?.join(', ') || '';
      return `⚠️ Tài khoản **${providerName}** của bạn chưa được cấp quyền thao tác: \`${scopes}\`.\n👉 [Bấm vào đây để nâng cấp quyền hạn](${checkResult.reauthUrl})`;
    }

    return 'Yêu cầu không thể thực hiện do thiếu quyền hạn từ nhà cung cấp.';
  }

  private async resolveProfile(
    userId: string,
    provider: string,
  ): Promise<UserConnectionProfile | null> {
    if (!this.connectionResolver) {
      return null;
    }
    return this.connectionResolver.getUserConnection(userId, provider);
  }
}
