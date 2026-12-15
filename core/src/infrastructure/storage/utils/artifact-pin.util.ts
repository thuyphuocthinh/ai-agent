import type { HitlPinMarker } from '../../../contracts/storage/artifact-tmp.interface';

export const HITL_PIN_FILENAME = '.hitl-pin.json';

export function serializeHitlPinMarker(
  ttlMs: number,
  checkpointMessageId?: string,
  now: number = Date.now(),
): string {
  const marker: HitlPinMarker = { expiresAt: now + ttlMs };
  if (checkpointMessageId) {
    marker.checkpointMessageId = checkpointMessageId;
  }
  return JSON.stringify(marker);
}

export function parseActiveHitlPin(
  raw: string,
  now: number = Date.now(),
): HitlPinMarker | null {
  try {
    const parsed = JSON.parse(raw) as Partial<HitlPinMarker>;
    if (typeof parsed.expiresAt === 'number' && now < parsed.expiresAt) {
      return {
        expiresAt: parsed.expiresAt,
        checkpointMessageId: parsed.checkpointMessageId,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function shouldBlockUnpinnedClean(
  pin: HitlPinMarker | null,
  expectedCheckpointMessageId?: string,
): boolean {
  if (!pin) {
    return false;
  }
  if (!expectedCheckpointMessageId) {
    return true;
  }
  return pin.checkpointMessageId !== expectedCheckpointMessageId;
}
