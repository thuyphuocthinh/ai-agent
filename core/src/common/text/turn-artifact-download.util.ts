import * as path from 'path';

const ARTIFACT_CONTENT_TYPE_BY_EXT: Readonly<Record<string, string>> = {
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const BLOCKED_INTERNAL_ARTIFACTS = new Set([
  'manifest.json',
  '.hitl-pin.json',
]);

const UUID_STAGED_SOURCE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]+$/i;

/**
 * Kiểm tra tên tệp kết quả của turn và trả về Content-Type tương ứng,
 * hoặc null nếu tên tệp không an toàn / thuộc tệp nội bộ hệ thống.
 */
export function resolveDownloadableArtifactContentType(
  filename: string,
): string | null {
  if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
    return null;
  }
  const base = path.basename(filename);
  if (base !== filename || base.startsWith('.')) {
    return null;
  }
  if (BLOCKED_INTERNAL_ARTIFACTS.has(base.toLowerCase())) {
    return null;
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(base)) {
    return null;
  }
  const ext = path.extname(base).toLowerCase();
  return ARTIFACT_CONTENT_TYPE_BY_EXT[ext] ?? null;
}

/**
 * Lọc danh sách tệp kết quả có thể tải về (loại bỏ tệp nội bộ và bản sao nguồn dạng UUID).
 */
export function filterDownloadableTurnArtifacts(
  files: readonly string[],
): string[] {
  return files.filter((file) => {
    if (UUID_STAGED_SOURCE_PATTERN.test(file)) {
      return false;
    }
    return resolveDownloadableArtifactContentType(file) !== null;
  });
}
