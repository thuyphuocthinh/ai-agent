import * as dns from 'node:dns/promises';
import * as ipaddr from 'ipaddr.js';

const UNSAFE_IP_RANGES = new Set([
  'private',
  'loopback',
  'linkLocal',
  'uniqueLocal',
  'unspecified',
  'reserved',
  'carrierGradeNat',
  'multicast',
]);

function resolveIpRange(ip: string): string {
  const parsed = ipaddr.parse(ip);
  if (parsed.kind() === 'ipv6' && (parsed as ipaddr.IPv6).isIPv4MappedAddress()) {
    return (parsed as ipaddr.IPv6).toIPv4Address().range();
  }
  return parsed.range();
}

/**
 * Chặn địa chỉ IP nội bộ / loopback / link-local (metadata AWS/GCP) để ngăn SSRF.
 */
export function assertPublicIpAddress(ip: string, hostname: string): void {
  const range = resolveIpRange(ip);
  if (UNSAFE_IP_RANGES.has(range)) {
    throw new Error(
      `SSRF blocked: refusing to connect to private address ${ip} (host ${hostname})`,
    );
  }
}

/**
 * Kiểm tra ngay khi hostname là IP literal (trước lúc gọi HTTP hoặc mỗi bước redirect).
 */
export function assertHostnameNotLiteralPrivateIp(hostname: string): void {
  if (ipaddr.isValid(hostname)) {
    assertPublicIpAddress(hostname, hostname);
  }
}

/**
 * Xác thực URL external (webhook callback): chỉ cho phép http/https và mọi IP phân giải từ DNS phải là IP công cộng.
 */
export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported external URL protocol: ${parsed.protocol}`);
  }

  if (ipaddr.isValid(parsed.hostname)) {
    assertPublicIpAddress(parsed.hostname, parsed.hostname);
    return parsed;
  }

  const records = await dns.lookup(parsed.hostname, { all: true });
  for (const record of records) {
    assertPublicIpAddress(record.address, parsed.hostname);
  }
  return parsed;
}
