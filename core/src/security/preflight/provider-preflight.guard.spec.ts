import { ProviderPreflightGuard } from './provider-preflight.guard';
import { McpAuthConnectionResolver } from './mcp-auth-connection.resolver';
import {
  EPreflightStatus,
  EProviderAuthType,
} from '../constants/security.constants';
import type { IUserConnectionResolver } from '../security.interface';
import type { McpAuthClientService } from '../../infrastructure/tools/mcp/mcp-auth-client.service';

describe('ProviderPreflightGuard', () => {
  it('returns PROVIDER_NOT_CONNECTED when resolver is absent or provider is disconnected', async () => {
    const guardWithoutResolver = new ProviderPreflightGuard();
    const res1 = await guardWithoutResolver.check('user-1', 'shopify');
    expect(res1.ready).toBe(false);
    expect(res1.reason).toBe(EPreflightStatus.PROVIDER_NOT_CONNECTED);
    expect(res1.connectUrl).toContain('/oauth/shopify/connect?userId=user-1');

    const resolver: IUserConnectionResolver = {
      getUserConnection: jest.fn().mockResolvedValue({
        provider: 'google_sheets',
        isConnected: false,
      }),
    };
    const guard = new ProviderPreflightGuard(resolver);
    const res2 = await guard.check('user-1', 'google_sheets');
    expect(res2.ready).toBe(false);
    expect(res2.reason).toBe(EPreflightStatus.PROVIDER_NOT_CONNECTED);
    expect(res2.connectUrl).toContain(
      '/oauth/google_sheets/connect?userId=user-1',
    );
  });

  it('returns READY when resolver confirms connection without explicit grantedScopes (mcp_auth)', async () => {
    const resolver: IUserConnectionResolver = {
      getUserConnection: jest.fn().mockResolvedValue({
        provider: 'google_sheets',
        isConnected: true,
      }),
    };
    const guard = new ProviderPreflightGuard(resolver);

    const result = await guard.check('user-1', 'google_sheets', [
      'spreadsheets',
    ]);

    expect(result.ready).toBe(true);
    expect(result.reason).toBe(EPreflightStatus.READY);
    expect(resolver.getUserConnection).toHaveBeenCalledWith(
      'user-1',
      'google_sheets',
    );
  });

  it('returns MISSING_OAUTH_SCOPE when resolver provides grantedScopes lacking required scopes', async () => {
    const resolver: IUserConnectionResolver = {
      getUserConnection: jest.fn().mockResolvedValue({
        provider: 'shopify',
        isConnected: true,
        grantedScopes: ['read_products'],
      }),
    };
    const guard = new ProviderPreflightGuard(resolver);

    const result = await guard.check('user-1', 'shopify', [
      'read_products',
      'write_orders',
    ]);

    expect(result.ready).toBe(false);
    expect(result.reason).toBe(EPreflightStatus.MISSING_OAUTH_SCOPE);
    expect(result.missingScopes).toEqual(['write_orders']);
    expect(result.reauthUrl).toContain('write_orders');
  });

  it('returns READY when provider is connected with all required scopes', async () => {
    const resolver: IUserConnectionResolver = {
      getUserConnection: jest.fn().mockResolvedValue({
        provider: 'shopify',
        isConnected: true,
        grantedScopes: ['read_products', 'write_orders', 'refunds'],
      }),
    };
    const guard = new ProviderPreflightGuard(resolver);

    const result = await guard.check('user-1', 'shopify', [
      'read_products',
      'write_orders',
    ]);

    expect(result.ready).toBe(true);
    expect(result.reason).toBe(EPreflightStatus.READY);
  });

  it('returns READY when authType is SYSTEM or PUBLIC without calling resolver', async () => {
    const resolver: IUserConnectionResolver = {
      getUserConnection: jest.fn(),
    };
    const guard = new ProviderPreflightGuard(resolver);

    const sysResult = await guard.check(
      'user-1',
      'compute',
      ['run_python'],
      EProviderAuthType.SYSTEM,
    );
    expect(sysResult.ready).toBe(true);
    expect(sysResult.reason).toBe(EPreflightStatus.READY);

    const pubResult = await guard.check(
      'user-1',
      'weather_api',
      [],
      EProviderAuthType.PUBLIC,
    );
    expect(pubResult.ready).toBe(true);
    expect(pubResult.reason).toBe(EPreflightStatus.READY);

    const delegatedResult = await guard.check(
      'user-1',
      'ecom_guest',
      [],
      EProviderAuthType.DELEGATED,
    );
    expect(delegatedResult.ready).toBe(true);
    expect(delegatedResult.reason).toBe(EPreflightStatus.READY);
    expect(resolver.getUserConnection).not.toHaveBeenCalled();
  });

  it('formats actionable messages accurately for disconnected or missing scope states', () => {
    const guard = new ProviderPreflightGuard();
    const disconnectedMsg = guard.formatActionableMessage({
      ready: false,
      reason: EPreflightStatus.PROVIDER_NOT_CONNECTED,
      provider: 'shopify',
      connectUrl: '/oauth/shopify/connect?userId=u1',
    });
    expect(disconnectedMsg).toContain('Bạn chưa liên kết tài khoản');
    expect(disconnectedMsg).toContain('Bấm vào đây để kết nối tài khoản shopify');

    const missingScopesMsg = guard.formatActionableMessage({
      ready: false,
      reason: EPreflightStatus.MISSING_OAUTH_SCOPE,
      provider: 'shopify',
      missingScopes: ['write_orders'],
      reauthUrl: '/oauth/shopify/authorize?scopes=write_orders',
    });
    expect(missingScopesMsg).toContain('write_orders');
    expect(missingScopesMsg).toContain('Bấm vào đây để nâng cấp quyền hạn');

    const readyMsg = guard.formatActionableMessage({ ready: true });
    expect(readyMsg).toContain('Kết nối dịch vụ hợp lệ.');
  });
});

describe('McpAuthConnectionResolver', () => {
  it('delegates directly to McpAuthClientService.isConnected', async () => {
    const mockAuthClient = {
      isConnected: jest.fn().mockResolvedValue(true),
    } as unknown as McpAuthClientService;

    const resolver = new McpAuthConnectionResolver(mockAuthClient);
    const profile = await resolver.getUserConnection(
      '00000000-0000-7000-8000-000000000001',
      'google_sheets',
    );

    expect(mockAuthClient.isConnected).toHaveBeenCalledWith(
      '00000000-0000-7000-8000-000000000001',
      'google_sheets',
    );
    expect(profile).toEqual({ provider: 'google_sheets', isConnected: true });
  });

  it('fails closed (isConnected: false) if mcp_auth request fails', async () => {
    const mockAuthClient = {
      isConnected: jest.fn().mockRejectedValue(new Error('connect ECONNREFUSED')),
    } as unknown as McpAuthClientService;

    const resolver = new McpAuthConnectionResolver(mockAuthClient);
    const profile = await resolver.getUserConnection('user-1', 'google_drive');

    expect(profile).toEqual({ provider: 'google_drive', isConnected: false });
  });
});
