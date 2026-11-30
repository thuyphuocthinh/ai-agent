import type {
  RuntimeAttributeValue,
  RuntimeContextOptions,
} from '../../contracts/session/chat-session.interface';

const MAX_ATTRIBUTE_ENTRIES = 20;

function formatLocalTime(timezone: string, locale?: string): string | null {
  try {
    return new Intl.DateTimeFormat(locale || 'en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date());
  } catch {
    return null;
  }
}

function formatAttributeLines(
  attributes?: Record<string, RuntimeAttributeValue>,
): string[] {
  if (!attributes) return [];
  return Object.entries(attributes)
    .slice(0, MAX_ATTRIBUTE_ENTRIES)
    .map(([key, value]) => `- ${key.trim()}: ${String(value).trim()}`)
    .filter((line) => line.length > 4);
}

/**
 * Biến `runtimeContext` tổng quát thành khối System Instruction dùng chung
 * cho cả ReAct Loop và Supervisor (100% domain-agnostic).
 */
export function buildRuntimeContextPrompt(
  runtimeContext?: RuntimeContextOptions,
): string {
  if (!runtimeContext) return '';

  const timezone = runtimeContext.timezone?.trim();
  const locale = runtimeContext.locale?.trim();
  const systemInstructions = runtimeContext.systemInstructions?.trim();

  const lines: string[] = [];
  if (timezone) {
    const localTime = formatLocalTime(timezone, locale);
    lines.push(
      localTime
        ? `- Current local time (${timezone}): ${localTime}`
        : `- Timezone: ${timezone}`,
    );
  }
  if (locale) {
    lines.push(`- Preferred locale: ${locale}`);
  }
  lines.push(...formatAttributeLines(runtimeContext.attributes));
  if (systemInstructions) {
    lines.push(`- System instructions:\n${systemInstructions}`);
  }

  if (lines.length === 0) return '';
  return `\n\n--- RUNTIME CONTEXT ---\n${lines.join('\n')}`;
}
