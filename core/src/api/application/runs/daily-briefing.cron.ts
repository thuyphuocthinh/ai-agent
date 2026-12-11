import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { parseBooleanEnv } from '../../../common/env.util';
import { parseTelegramAllowedChatIds } from '../../../common/text/telegram-message.util';
import { RunsService } from './runs.service';

const DEFAULT_EXECUTIVE_BRIEFING_PROMPT =
  'Sử dụng skill executive-assistant: tổng hợp email quan trọng 24h qua, lịch họp hôm nay trên Google Calendar, deadline Notion và tin nhắn Slack cần xử lý.';

/**
 * Tác vụ định kỳ gửi bản tin điều hành buổi sáng lúc 8:00 (GMT+7) về Telegram khi bật
 * `TELEGRAM_DAILY_BRIEFING_ENABLED=true`.
 */
@Injectable()
export class DailyBriefingCronService {
  private readonly logger = new Logger(DailyBriefingCronService.name);

  constructor(private readonly runsService: RunsService) {}

  @Cron('0 8 * * *', { timeZone: 'Asia/Ho_Chi_Minh' })
  async runMorningExecutiveBriefing(): Promise<void> {
    if (!parseBooleanEnv(process.env.TELEGRAM_DAILY_BRIEFING_ENABLED, false)) {
      return;
    }

    const allowedChatIds = parseTelegramAllowedChatIds(
      process.env.TELEGRAM_ALLOWED_CHAT_IDS,
    );
    const primaryChatId = allowedChatIds.values().next().value;
    if (!primaryChatId) {
      this.logger.warn(
        'TELEGRAM_DAILY_BRIEFING_ENABLED=true nhưng chưa cấu hình TELEGRAM_ALLOWED_CHAT_IDS.',
      );
      return;
    }

    const prompt =
      process.env.TELEGRAM_DAILY_BRIEFING_PROMPT?.trim() ||
      DEFAULT_EXECUTIVE_BRIEFING_PROMPT;

    this.logger.log(
      `Khởi chạy Executive Briefing 8:00 AM -> Telegram chat=${primaryChatId}`,
    );
    await this.runsService.enqueue({
      prompt,
      notifyTelegramChatId: primaryChatId,
    });
  }
}
