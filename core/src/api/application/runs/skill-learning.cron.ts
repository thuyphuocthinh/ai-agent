import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { SKILL_LEARNING_CONSTANTS } from '@agent/core/constants';
import { buildTelegramSkillProposalView } from '../../../common/text/telegram-message.util';
import {
  type ISkillProposalReviewer,
  SKILL_PROPOSAL_REVIEWER,
} from '../../../contracts/skill/skill-learning.interface';
import { TelegramBotApiClient } from '../../../infrastructure/channels/telegram/telegram-bot-api.client';
import {
  isCronFeatureEnabled,
  resolveTelegramNotifyTarget,
} from '../utils/cron-config.util';

/**
 * Tác vụ định kỳ tổng hợp mẫu sửa tay HITL (0 LLM token) lúc 20:00 (GMT+7)
 * và gửi thẻ đề xuất kèm nút duyệt qua Telegram khi `SKILL_LEARNING_CRON_ENABLED=true`.
 */
@Injectable()
export class SkillLearningCronService {
  private readonly logger = new Logger(SkillLearningCronService.name);

  constructor(
    @Inject(SKILL_PROPOSAL_REVIEWER)
    private readonly proposalReviewer: ISkillProposalReviewer,
    private readonly telegramApi: TelegramBotApiClient,
    @Optional() private readonly config?: ConfigService,
  ) {}

  @Cron(SKILL_LEARNING_CONSTANTS.DEFAULT_LEARN_CRON, {
    timeZone: SKILL_LEARNING_CONSTANTS.DEFAULT_TIMEZONE,
  })
  async runNightlySkillProposalReview(): Promise<void> {
    const flag = SKILL_LEARNING_CONSTANTS.ENV_KEYS.SKILL_LEARNING_CRON_ENABLED;
    if (!isCronFeatureEnabled(this.config, flag)) return;

    await this.proposalReviewer.aggregatePendingProposals();
    const pending = await this.proposalReviewer.listUnnotifiedPendingProposals();
    if (pending.length === 0) return;

    const target = resolveTelegramNotifyTarget(this.config, this.logger, flag);
    if (!target) return;

    const sentIds: string[] = [];
    for (const proposal of pending) {
      const view = buildTelegramSkillProposalView(proposal);
      try {
        await this.telegramApi.sendMessage(
          target.botToken,
          target.chatId,
          view.text,
          view.keyboard,
        );
        sentIds.push(proposal.id);
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Gửi đề xuất Skill ${proposal.id} tới Telegram thất bại: ${msg}`,
        );
      }
    }

    if (sentIds.length > 0) {
      await this.proposalReviewer.markProposalsNotified(sentIds);
    }
  }
}
