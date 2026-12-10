import * as path from 'path';
import type { ITurnAttachmentRef } from '../../contracts/queue/job-data.interface';

export function buildTurnAttachmentRefs(
  urls: readonly string[] | undefined,
  mimeByExtension: Readonly<Record<string, string>>,
): ITurnAttachmentRef[] {
  if (!urls || urls.length === 0) return [];
  return urls.map((url) => {
    const cleanPath = (url.split('?')[0] ?? '').split('#')[0] ?? '';
    let decodedBase = '';
    try {
      decodedBase = path.basename(decodeURIComponent(cleanPath));
    } catch {
      decodedBase = path.basename(cleanPath);
    }
    const ext = decodedBase
      ? path.extname(decodedBase).replace('.', '').toLowerCase()
      : '';
    const mimeType = ext ? mimeByExtension[ext] : undefined;
    return {
      url,
      ...(decodedBase ? { name: decodedBase } : {}),
      ...(mimeType ? { mimeType } : {}),
    };
  });
}

export function inferAttachmentExtension(
  ref: ITurnAttachmentRef,
  mimeByExtension: Readonly<Record<string, string>>,
  contentType?: string,
): string {
  const extFromName = ref.name
    ? path.extname(ref.name).replace('.', '').toLowerCase()
    : '';
  if (extFromName && extFromName in mimeByExtension) return extFromName;

  const extFromUrl = path
    .extname(ref.url.split('?')[0] ?? '')
    .replace('.', '')
    .toLowerCase();
  if (extFromUrl && extFromUrl in mimeByExtension) return extFromUrl;

  const normalizedMime = (contentType ?? ref.mimeType ?? '')
    .toLowerCase()
    .split(';')[0]
    ?.trim();
  if (normalizedMime) {
    const matched = Object.entries(mimeByExtension).find(
      ([, mime]) => mime.toLowerCase() === normalizedMime,
    );
    if (matched) return matched[0];
  }
  return extFromName || extFromUrl || 'bin';
}

export function sanitizeAttachmentFilename(rawName: string, ext: string): string {
  const base = path.basename(rawName.split('?')[0] ?? '') || `upload.${ext}`;
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') return `upload.${ext}`;
  if (ext === 'bin' || cleaned.toLowerCase().endsWith(`.${ext}`)) return cleaned;
  return `${cleaned}.${ext}`;
}

export function deduplicateAttachmentFilename(
  used: Set<string>,
  candidate: string,
): string {
  let finalName = candidate;
  let counter = 2;
  while (used.has(finalName)) {
    finalName = `${counter}_${candidate}`;
    counter += 1;
  }
  used.add(finalName);
  return finalName;
}

export function isTextPreviewableMime(
  mimeType: string,
  textPrefixes: readonly string[],
): boolean {
  const normalized = mimeType.toLowerCase();
  return textPrefixes.some((prefix) => normalized.startsWith(prefix));
}

export function extractTextPreviewLines(buffer: Buffer, maxLines: number): string[] {
  const sample = buffer.subarray(0, 8192).toString('utf8');
  return sample
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .slice(0, maxLines)
    .map((line) => line.slice(0, 300));
}
