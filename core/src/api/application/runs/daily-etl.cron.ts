import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { SKILL_LEARNING_CONSTANTS } from '@agent/core/constants';
import {
  type ISkillCatalogReader,
  SKILL_CATALOG_READER,
} from '../../../contracts';
import {
  isCronFeatureEnabled,
  resolveDailyEtlRunInput,
  resolvePrimaryTelegramChatId,
} from '../utils/cron-config.util';
import { RunsService } from './runs.service';

/**
 * Tác vụ định kỳ chạy ETL tổng hợp báo cáo mỗi ngày (18:00 GMT+7) khi bật
 * `DAILY_ETL_CRON_ENABLED=true`. Cấu hình nghiệp vụ đọc từ Skill `template-preserving-etl`.
 */
@Injectable()
export class DailyEtlCronService {
  private readonly logger = new Logger(DailyEtlCronService.name);

  constructor(
    private readonly runsService: RunsService,
    @Optional()
    @Inject(SKILL_CATALOG_READER)
    private readonly skillCatalog?: ISkillCatalogReader,
    @Optional() private readonly config?: ConfigService,
  ) {}

  @Cron(SKILL_LEARNING_CONSTANTS.DEFAULT_DAILY_ETL_CRON, {
    timeZone: SKILL_LEARNING_CONSTANTS.DEFAULT_TIMEZONE,
  })
  async runDailyEtlPipeline(): Promise<void> {
    const flag = SKILL_LEARNING_CONSTANTS.ENV_KEYS.DAILY_ETL_CRON_ENABLED;
    if (!isCronFeatureEnabled(this.config, flag)) return;

    const primaryChatId = resolvePrimaryTelegramChatId(this.config, this.logger, flag);
    if (!primaryChatId) return;

    const skill = await this.skillCatalog?.getSkillBySlug(
      SKILL_LEARNING_CONSTANTS.DAILY_ETL_SKILL_SLUG,
    );
    const input = resolveDailyEtlRunInput(skill);

    this.logger.log(`Khởi chạy Daily ETL 18:00 -> Telegram chat=${primaryChatId}`);
    await this.runsService.enqueue({
      prompt: input.prompt,
      allowedProviders: input.allowedProviders,
      files: input.files,
      notifyTelegramChatId: primaryChatId,
    });
  }
}
