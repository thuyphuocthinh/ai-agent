import { routeKey, clientCacheKey, toolsCacheKey } from './route-key.util';

describe('routeKey and clientCacheKey', () => {
  it('returns the provider name for routeKey', () => {
    expect(routeKey('github')).toBe('github');
    expect(routeKey('sql_server', 'tenant-1')).toBe('sql_server');
  });

  it('constructs clientCacheKey with provider and ownerId', () => {
    expect(clientCacheKey('github', 'user-123')).toBe('github:user-123');
    expect(clientCacheKey('github', undefined)).toBe('github:__anon__');
  });

  it('constructs shared or per-owner toolsCacheKey cleanly', () => {
    expect(toolsCacheKey('provider_a', false, 'user-1')).toBe(
      'agent:v1:tools:v1:tool_list:provider_a',
    );
    expect(toolsCacheKey('provider_a', true, 'user-1')).toBe(
      'agent:v1:tools:v1:tool_list:provider_a:user-1',
    );
    expect(toolsCacheKey('provider_a', true, undefined)).toBe(
      'agent:v1:tools:v1:tool_list:provider_a:__anon__',
    );
  });
});
