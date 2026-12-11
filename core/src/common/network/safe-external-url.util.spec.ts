import * as dns from 'node:dns/promises';
import {
  assertHostnameNotLiteralPrivateIp,
  assertPublicIpAddress,
  assertSafeExternalUrl,
} from './safe-external-url.util';

jest.mock('node:dns/promises');

describe('safe-external-url.util', () => {
  afterEach(() => jest.clearAllMocks());

  it('blocks private IPv4 and IPv4-mapped IPv6 loopback addresses', () => {
    expect(() => assertPublicIpAddress('127.0.0.1', 'localhost')).toThrow(
      /SSRF blocked/,
    );
    expect(() => assertPublicIpAddress('169.254.169.254', 'metadata')).toThrow(
      /SSRF blocked/,
    );
    expect(() =>
      assertPublicIpAddress('::ffff:127.0.0.1', 'mapped-loopback'),
    ).toThrow(/SSRF blocked/);
    expect(() =>
      assertHostnameNotLiteralPrivateIp('192.168.1.10'),
    ).toThrow(/SSRF blocked/);
  });

  it('allows public IPv4 literal URLs without DNS lookup', async () => {
    const parsed = await assertSafeExternalUrl('https://93.184.216.34/hook');
    expect(parsed.hostname).toBe('93.184.216.34');
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  it('rejects hostnames that resolve to private IPs', async () => {
    (dns.lookup as unknown as jest.Mock).mockResolvedValueOnce([
      { address: '10.0.0.5', family: 4 },
    ]);

    await expect(
      assertSafeExternalUrl('https://internal.corp.example/hook'),
    ).rejects.toThrow(/SSRF blocked/);
  });

  it('allows hostnames resolving strictly to public IPs', async () => {
    (dns.lookup as unknown as jest.Mock).mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);

    const url = await assertSafeExternalUrl('https://hooks.example.com/events');
    expect(url.href).toBe('https://hooks.example.com/events');
  });

  it('rejects non-http(s) protocols', async () => {
    await expect(assertSafeExternalUrl('file:///etc/passwd')).rejects.toThrow(
      /Unsupported external URL protocol/,
    );
  });
});
