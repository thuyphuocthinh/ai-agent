import type { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { SKILL_LEARNING_CONSTANTS } from '@agent/core/constants';
import { parseBooleanEnv } from '../../../common/env.util';
import { parseTelegramAllowedChatIds } from '../../../common/text/telegram-message.util';
import type {
  DailyEtlRunInput,
  ISkillPlaybookDetail,
  TelegramNotifyTarget,
} from '../../../contracts';

function readInfraValue(
  config: ConfigService | undefined,
  key: string,
): string | undefined {
  return config?.get<string>(key) ?? process.env[key];
}

function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** Checks an infrastructure feature toggle env flag via ConfigService (default false). */
export function isCronFeatureEnabled(
  config: ConfigService | undefined,
  envKey: string,
): boolean {
  return parseBooleanEnv(readInfraValue(config, envKey), false);
}

/** Resolves the primary Telegram admin chat ID for scheduled cron delivery. */
export function resolvePrimaryTelegramChatId(
  config: ConfigService | undefined,
  logger: Logger,
  featureFlagName: string,
): number | undefined {
  const allowed = parseTelegramAllowedChatIds(
    readInfraValue(config, SKILL_LEARNING_CONSTANTS.ENV_KEYS.TELEGRAM_ALLOWED_CHAT_IDS),
  );
  const primaryChatId = allowed.values().next().value;
  if (!primaryChatId) {
    logger.warn(
      `${featureFlagName}=true nhưng chưa cấu hình ${SKILL_LEARNING_CONSTANTS.ENV_KEYS.TELEGRAM_ALLOWED_CHAT_IDS}.`,
    );
  }
  return primaryChatId;
}

/** Resolves Telegram bot token from ConfigService (or environment fallback). */
export function resolveTelegramBotToken(
  config?: ConfigService,
): string | undefined {
  const token = readInfraValue(
    config,
    SKILL_LEARNING_CONSTANTS.ENV_KEYS.TELEGRAM_BOT_TOKEN,
  )?.trim();
  return token || undefined;
}

/** Resolves both botToken and primary chatId for cron alerts, logging a warning if missing. */
export function resolveTelegramNotifyTarget(
  config: ConfigService | undefined,
  logger: Logger,
  featureFlagName: string,
): TelegramNotifyTarget | null {
  const botToken = resolveTelegramBotToken(config);
  const chatId = resolvePrimaryTelegramChatId(config, logger, featureFlagName);
  if (!botToken || !chatId) {
    if (!botToken) {
      logger.warn(
        `Thiếu ${SKILL_LEARNING_CONSTANTS.ENV_KEYS.TELEGRAM_BOT_TOKEN} để gửi thông báo Telegram.`,
      );
    }
    return null;
  }
  return { botToken, chatId };
}

/**
 * Resolves Daily ETL business prompt, allowedProviders, and optional files from DB Skill metadata
 * (editable live via `/api/skills`), falling back to domain constants — never reading business config from `.env`.
 */
export function resolveDailyEtlRunInput(
  skill?: ISkillPlaybookDetail | null,
): DailyEtlRunInput {
  const meta = skill?.metadata ?? {};
  const customPrompt =
    typeof meta.dailyEtlPrompt === 'string' ? meta.dailyEtlPrompt.trim() : '';
  const customProviders = toStringArray(meta.dailyEtlAllowedProviders);
  const customFiles = toStringArray(meta.dailyEtlFiles);

  let allowedProviders = [
    ...SKILL_LEARNING_CONSTANTS.DEFAULT_DAILY_ETL_ALLOWED_PROVIDERS,
  ];
  if (customProviders.length > 0) {
    allowedProviders = customProviders;
  }

  const result: DailyEtlRunInput = {
    prompt: customPrompt || SKILL_LEARNING_CONSTANTS.DEFAULT_DAILY_ETL_PROMPT,
    allowedProviders,
  };
  if (customFiles.length > 0) result.files = customFiles;
  return result;
}
